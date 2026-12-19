import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';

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
