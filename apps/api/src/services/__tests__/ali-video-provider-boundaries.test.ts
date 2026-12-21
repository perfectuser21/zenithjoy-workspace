import { existsSync, type ReadStream } from 'node:fs';
import { dirname } from 'node:path';
import { text } from 'node:stream/consumers';
import { describe, expect, it, vi } from 'vitest';
import { getGlobalDispatcher, MockAgent, setGlobalDispatcher } from 'undici';
import { AliVideoProvider } from '../ali-video-provider';

const cos = 'https://media.cos.ap-shanghai.myqcloud.com/input.mp4';
const oss = 'https://media.oss-cn-shanghai.aliyuncs.com/input.mp4';
const owned = { ALIYUN_VIAPI_OSS_BUCKET: 'owned-media' };
const transferError = { code: 'MEDIA_TRANSFER_FAILED', status: 502 };

function fixture(config: NodeJS.ProcessEnv = {}) {
  const transport = vi.fn<typeof fetch>().mockRejectedValue(new Error('unexpected request'));
  const provider = new AliVideoProvider({
    env: {
      DASHSCOPE_API_KEY: 'fixture-wan', ALIYUN_ACCESS_KEY_ID: 'fixture-id',
      ALIYUN_ACCESS_KEY_SECRET: 'fixture-secret', ...config,
    },
    fetch: transport,
  });
  return { provider, transport };
}

describe('阿里视频服务的配置及响应边界', () => {
  it('默认下载使用与代理同版的 undici，保留流内容且拒绝重定向', async () => {
    const original = getGlobalDispatcher();
    const agent = new MockAgent();
    agent.disableNetConnect();
    const pool = agent.get(new URL(cos).origin);
    pool.intercept({ path: '/input.mp4' }).reply(200, Buffer.from([0, 255, 17]));
    pool.intercept({ path: '/input.mp4' }).reply(302, '', { headers: { location: '/other' } });
    try {
      setGlobalDispatcher(agent);
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('unexpected global fetch')));
      const provider = new AliVideoProvider({ env: {} });
      const response = await provider.downloadResult(cos);
      expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([0, 255, 17]);
      await expect(provider.downloadResult(cos)).rejects.toThrow();
      agent.assertNoPendingInterceptors();
    } finally {
      vi.unstubAllGlobals();
      setGlobalDispatcher(original);
      await agent.close();
    }
  });

  it('代理 URL 无法解析时，连下载也不能静默改用直连', async () => {
    const { provider, transport } = fixture({ ALI_VIDEO_HTTPS_PROXY: 'not a URL' });
    await expect(provider.downloadResult(oss)).rejects.toMatchObject({ code: 'PROVIDER_NOT_CONFIGURED', status: 503 });
    expect(transport).not.toHaveBeenCalled();
  });

  it('不允许在合法域名下向非 API 路径发送凭据', async () => {
    const { provider, transport } = fixture({ DASHSCOPE_BASE_URL: 'https://dashscope.aliyuncs.com/debug' });
    expect(provider.getConfiguration().wan.missing).toEqual(['DASHSCOPE_BASE_URL']);
    await expect(provider.fetchTask('wan', 'job')).rejects.toMatchObject({ code: 'PROVIDER_NOT_CONFIGURED' });
    expect(transport).not.toHaveBeenCalled();
  });

  it('缺少超分凭据时，在读取素材之前拒绝提交', async () => {
    const { provider, transport } = fixture({ ALIYUN_ACCESS_KEY_SECRET: ' ' });
    await expect(provider.submitUpscale({ videoUrl: cos })).rejects.toMatchObject({ status: 503, message: expect.stringContaining('视频超分') });
    expect(transport).not.toHaveBeenCalled();
  });

  it('HTTP 成功也必须识别 VIAPI 大写 Code，过滤夹带签名的内容', async () => {
    const { provider, transport } = fixture();
    transport.mockResolvedValueOnce(Response.json({ Code: 'Error?Signature=private', Message: 'private' }));
    await expect(provider.fetchTask('upscale', 'job')).rejects.toMatchObject({
      code: 'UPSTREAM_ERROR', message: '阿里服务处理失败，请稍后重试',
    });
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('上游 JSON 数组不是任务回执，不能取首项当作成功', async () => {
    const { provider, transport } = fixture();
    transport.mockResolvedValueOnce(Response.json([{ output: { task_id: 'wrong-job' } }]));
    await expect(provider.submitWan({ prompt: 'test' })).rejects.toMatchObject({ code: 'INVALID_PROVIDER_RESPONSE' });
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('超分回执缺少请求编号时不能返回任务或重复提交', async () => {
    const { provider, transport } = fixture();
    transport.mockResolvedValueOnce(Response.json({ RequestId: 12 }));
    await expect(provider.submitUpscale({ videoUrl: oss })).rejects.toMatchObject({ code: 'INVALID_PROVIDER_RESPONSE' });
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('不能根据未知状态里的结果地址判定成功，已完成时兼容对象型结果', async () => {
    const { provider, transport } = fixture();
    const Result = { VideoUrl: oss };
    transport.mockResolvedValueOnce(Response.json({ Data: { Status: 'DELAYED', Result } }))
      .mockResolvedValueOnce(Response.json({ Data: { Status: 'PROCESS_SUCCESS', Result } }));
    const pending = await provider.fetchTask('upscale', 'job');
    expect(pending.status).toBe('unknown');
    expect(pending).not.toHaveProperty('videoUrl');
    await expect(provider.fetchTask('upscale', 'job')).resolves.toEqual({ status: 'succeeded', videoUrl: oss });
  });
});

describe('素材转存失败时不得继续提交超分任务', () => {
  it.each(['http://media.oss-cn-shanghai.aliyuncs.com/x', 'https://media.oss-cn-shanghai.aliyuncs.com:8443/x'])(
    '即使是上海 OSS 也拒绝非 HTTPS 或非标准端口 %s', async videoUrl => {
      const { provider, transport } = fixture();
      await expect(provider.submitUpscale({ videoUrl })).rejects.toMatchObject({ code: 'INVALID_INPUT', status: 400 });
      expect(transport).not.toHaveBeenCalled();
    },
  );

  it.each([new Response(null, { status: 204 }), new Response('expired', { status: 403 })])(
    '拒绝无正文或已失效的素材', async response => {
      const { provider, transport } = fixture();
      transport.mockResolvedValueOnce(response);
      await expect(provider.submitUpscale({ videoUrl: cos })).rejects.toMatchObject(transferError);
      expect(transport).toHaveBeenCalledTimes(1);
    },
  );

  it('声明超过 100 MiB 时立即取消源流，避免继续下载', async () => {
    const { provider, transport } = fixture();
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({ cancel });
    transport.mockResolvedValueOnce(new Response(body, { headers: { 'Content-Length': '104857601' } }));
    await expect(provider.submitUpscale({ videoUrl: cos })).rejects.toMatchObject({ code: 'INVALID_INPUT', status: 413 });
    expect(cancel).toHaveBeenCalledOnce();
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('没有 Content-Length 时仍按实际字节限流，在写入超限块前终止', async () => {
    const { provider, transport } = fixture();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(1));
        controller.enqueue(new Uint8Array(100 * 1024 * 1024));
        controller.close();
      },
    });
    transport.mockResolvedValueOnce(new Response(body));
    await expect(provider.submitUpscale({ videoUrl: cos })).rejects.toMatchObject({ code: 'INVALID_INPUT', status: 413 });
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('读到空流时不申请临时凭据', async () => {
    const { provider, transport } = fixture();
    transport.mockResolvedValueOnce(new Response(''));
    await expect(provider.submitUpscale({ videoUrl: cos })).rejects.toMatchObject({ code: 'INVALID_INPUT', status: 400 });
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('自有桶名非法时不得退回公共临时桶', async () => {
    const { provider, transport } = fixture({ ALIYUN_VIAPI_OSS_BUCKET: 'bad/bucket' });
    transport.mockResolvedValueOnce(new Response('video'));
    await expect(provider.submitUpscale({ videoUrl: cos })).rejects.toMatchObject({ code: 'PROVIDER_NOT_CONFIGURED', status: 503 });
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('临时令牌缺失时不得用长期凭据向公共桶上传', async () => {
    const { provider, transport } = fixture();
    transport.mockResolvedValueOnce(new Response('video'))
      .mockResolvedValueOnce(Response.json({ Data: { AccessKeyId: 'temporary', AccessKeySecret: 'fixture' } }));
    await expect(provider.submitUpscale({ videoUrl: cos })).rejects.toMatchObject({ code: 'INVALID_PROVIDER_RESPONSE' });
    expect(transport).toHaveBeenCalledTimes(2);
    expect(new URLSearchParams(String(transport.mock.calls[1][1]?.body)).get('Action')).toBe('GetOssStsToken');
  });

  it.each(['http', 'timeout'])('自有桶上传失败 %s 后清理磁盘副本，不重试、不传递底层详情', async failure => {
    const { provider, transport } = fixture(owned);
    let path = '';
    let payload = '';
    transport.mockResolvedValueOnce(new Response('fixture video')).mockImplementationOnce(async (_, init) => {
      const file = init?.body as unknown as ReadStream;
      path = String(file.path);
      payload = await text(file);
      if (failure === 'timeout') throw new Error('private signature');
      return new Response('private signature', { status: 403 });
    });
    await expect(provider.submitUpscale({ videoUrl: cos })).rejects.toMatchObject({
      ...transferError, message: '视频转存到上海 OSS 失败，请稍后重试',
    });
    expect(transport).toHaveBeenCalledTimes(2);
    const [target, init] = transport.mock.calls[1];
    expect(new URL(String(target)).hostname).toBe('owned-media.oss-cn-shanghai.aliyuncs.com');
    expect(init?.method).toBe('PUT');
    expect(payload).toBe('fixture video');
    expect(existsSync(dirname(path))).toBe(false);
  });
});
