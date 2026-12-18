import { describe, expect, it, vi } from 'vitest';
import { InMemoryMaterialStorage } from '../material-storage';
import { saveVideoResult, VideoResultInvalid, VideoResultUnavailable, videoResultKey, videoResultUrlHasExpired } from '../video-result-storage';

const ownerHash = 'a'.repeat(64);
const jobId = '7a2f8896-4329-4fb7-af50-8cf66b6b3cbf';
const key = videoResultKey(ownerHash, jobId);
const video = Uint8Array.from(Buffer.concat([
  Buffer.from([0,0,0,20]), Buffer.from('ftypisom'), Buffer.alloc(4), Buffer.from('isomarchived-result'),
]));

function setup() {
  const storage = new InMemoryMaterialStorage();
  const upload = vi.spyOn(storage, 'putObject');
  const upstream = vi.fn(async () => new Response(video));
  const recordSize = vi.fn<(size: number) => Promise<void>>(async () => {});
  return { storage, upload, upstream, recordSize, key };
}

describe('video result storage', () => {
  it('records the verified byte count before publishing privately to the job key', async () => {
    const fixture = setup();

    await expect(saveVideoResult(fixture)).resolves.toBe(video.byteLength);

    expect(fixture.recordSize).toHaveBeenCalledExactlyOnceWith(video.byteLength);
    expect(fixture.upload).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      key: `video-tools/${ownerHash}/results/${jobId}.mp4`,
      contentType: 'video/mp4',
      acl: 'private',
    }));
    expect(fixture.recordSize.mock.invocationCallOrder[0]).toBeLessThan(fixture.upload.mock.invocationCallOrder[0]);
    expect(fixture.storage.read(key)).toEqual(Buffer.from(video));
  });

  it.each(['536870913', '0', 'invalid'])('rejects an invalid declared result size of %s without publishing', async contentLength => {
    const fixture = setup();
    const cancel = vi.fn();
    fixture.upstream.mockResolvedValueOnce(new Response(new ReadableStream({ cancel }), {
      headers: { 'Content-Length': contentLength },
    }));

    await expect(saveVideoResult(fixture)).rejects.toBeInstanceOf(VideoResultInvalid);

    expect(cancel).toHaveBeenCalledTimes(1);
    expect(fixture.recordSize).not.toHaveBeenCalled();
    expect(fixture.upload).not.toHaveBeenCalled();
  });

  it('rejects a truncated transfer before recording or uploading the result', async () => {
    const fixture = setup();
    fixture.upstream.mockResolvedValueOnce(new Response(video, {
      headers: { 'Content-Length': String(video.byteLength + 1) },
    }));

    await expect(saveVideoResult(fixture)).rejects.toThrow('Provider result size does not match');

    expect(fixture.recordSize).not.toHaveBeenCalled();
    expect(fixture.storage.has(key)).toBe(false);
  });

  it('checks the MP4 header across chunks without trusting the response MIME type', async () => {
    const fixture = setup();
    fixture.upstream.mockResolvedValueOnce(new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(video.slice(0, 6));
        controller.enqueue(video.slice(6, 11));
        controller.enqueue(video.slice(11));
        controller.close();
      },
    }), { headers: { 'Content-Type': 'application/octet-stream' } }));

    await expect(saveVideoResult(fixture)).resolves.toBe(video.byteLength);
    expect(fixture.storage.read(key)).toEqual(Buffer.from(video));
  });

  it('rejects successful HTML responses masquerading as video', async () => {
    const fixture = setup();
    fixture.upstream.mockResolvedValueOnce(new Response('<html><body>Bad gateway</body></html>', {
      headers: { 'Content-Type': 'video/mp4' },
    }));

    await expect(saveVideoResult(fixture)).rejects.toBeInstanceOf(VideoResultInvalid);
    expect(fixture.recordSize).not.toHaveBeenCalled();
    expect(fixture.storage.has(key)).toBe(false);
  });

  it('never publishes a rejected provider response as a video', async () => {
    const fixture = setup();
    fixture.upstream.mockResolvedValueOnce(new Response('signed link expired', { status: 403 }));

    await expect(saveVideoResult(fixture)).rejects.toBeInstanceOf(VideoResultUnavailable);

    expect(fixture.recordSize).not.toHaveBeenCalled();
    expect(fixture.storage.has(key)).toBe(false);
  });

  it('only interprets explicit epoch expiration on an OSS signed result URL', () => {
    const now = Date.parse('2026-12-05T00:00:00Z');
    const signature = 'OSSAccessKeyId=fixture&Signature=fixture';
    const oss = 'https://vigen-invi.oss-cn-shanghai.aliyuncs.com/result.mp4';
    expect(videoResultUrlHasExpired(`${oss}?${signature}&Expires=${now / 1000 - 1}`, now)).toBe(true);
    expect(videoResultUrlHasExpired(`${oss}?${signature}&Expires=${now / 1000 + 1}`, now)).toBe(false);
    expect(videoResultUrlHasExpired(`${oss}?Expires=${now / 1000 - 1}`, now)).toBe(false);
    expect(videoResultUrlHasExpired(`https://media.example.com/result.mp4?${signature}&Expires=${now / 1000 - 1}`, now)).toBe(false);
  });

  it('adopts a completed upload on restart only when HEAD matches the persisted size', async () => {
    const fixture = setup();
    vi.spyOn(fixture.storage, 'headObject').mockRejectedValueOnce(new Error('HEAD response lost'));
    await expect(saveVideoResult(fixture)).rejects.toThrow('HEAD response lost');

    expect(fixture.storage.read(key)).toEqual(Buffer.from(video));
    const resumedUpstream = vi.fn(async () => new Response(null, { status: 403 }));
    const resumed = { ...fixture, upstream: resumedUpstream, expectedBytes: video.byteLength };
    await expect(saveVideoResult(resumed)).resolves.toBe(video.byteLength);
    await expect(saveVideoResult({ ...resumed, expectedBytes: video.byteLength + 1 }))
      .rejects.toThrow('Archived video does not match the expected size');

    expect(resumedUpstream).not.toHaveBeenCalled();
    expect(fixture.upload).toHaveBeenCalledTimes(1);
    expect(fixture.storage.read(key)).toEqual(Buffer.from(video));
  });
});
