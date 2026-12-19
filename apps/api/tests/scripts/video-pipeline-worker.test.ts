import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const commands = vi.hoisted(() => ({
  execSync: vi.fn(),
  execFileSync: vi.fn(() => '8.5\n'),
  execFile: vi.fn((_file: string, _args: string[], callback: (error: Error) => void) =>
    callback(new Error('停止在本地音轨提取阶段'))),
}));
vi.mock('child_process', () => commands);

vi.stubGlobal(
  'fetch',
  vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve({ data: [] }) }),
);

const setIntervalSpy = vi.spyOn(global, 'setInterval').mockImplementation(
  () => 0 as unknown as ReturnType<typeof setInterval>,
);
vi.spyOn(console, 'log').mockImplementation(() => {});
vi.spyOn(console, 'warn').mockImplementation(() => {});

describe('video-pipeline-worker script', () => {
  beforeAll(async () => {
    vi.stubEnv('ZENITHJOY_LICENSE', 'fixture');
    vi.stubEnv('API_BASE', 'http://127.0.0.1:5200');
    await import('../../src/scripts/video-pipeline-worker');
  });

  it('轮询只向配置的本机 API 发送许可证，不跟随重定向', () => {
    expect(fetch).toHaveBeenCalledWith('http://127.0.0.1:5200/api/ai-video/jobs?status=pending',
      expect.objectContaining({ redirect: 'error', headers: expect.objectContaining({ Authorization: 'Bearer fixture' }) }));
  });

  it('将含空格和引号的视频路径作为 ffprobe 单个输入参数，并读回时长', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'video-worker-'));
    try {
      const src = join(dir, 'sample "A" $tag.mp4');
      vi.mocked(fetch).mockResolvedValueOnce(Response.json({ data: [{ id: 'job1', src_video: src }] }));
      const poll = setIntervalSpy.mock.calls[0][0];
      if (typeof poll !== 'function') throw new Error('没有轮询入口');
      await poll();
      expect(commands.execSync).not.toHaveBeenCalled();
      expect(commands.execFileSync).toHaveBeenCalledWith('ffprobe', [
        '-v', 'error', '-show_entries', 'format=duration', '-of',
        'default=noprint_wrappers=1:nokey=1', '-i', src,
      ], { encoding: 'utf8' });
      expect(commands.execFile.mock.calls[1][1]).toContain('8.5');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('registers a polling interval on startup', () => {
    expect(setIntervalSpy).toHaveBeenCalled();
  });

  it('uses POLL_INTERVAL_MS of 10 seconds', () => {
    const callArgs = setIntervalSpy.mock.calls[0];
    expect(callArgs[1]).toBe(10_000);
  });
});

afterAll(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it.each([['', 'http://localhost:5200'], ['fixture','http://untrusted.invalid']])(
  '无凭据或不可信目标不发请求', async (key, base) => {
    vi.resetModules();
    vi.stubEnv('ZENITHJOY_LICENSE', key);
    vi.stubEnv('API_BASE', base);
    vi.mocked(fetch).mockClear();
    await import('../../src/scripts/video-pipeline-worker');
    expect(fetch).not.toHaveBeenCalled();
  });
