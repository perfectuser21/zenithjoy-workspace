import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { MaterialStorage } from './material-storage';

export type VideoResultArchive =
  | { state: 'pending'; retryAt: number; expectedBytes?: number }
  | { state: 'ready'; sizeBytes: number }
  | { state: 'unavailable' };

const MAX_RESULT_BYTES = 512 * 1024 * 1024;

export class VideoResultUnavailable extends Error {}
export class VideoResultInvalid extends Error {}

export function videoResultKey(ownerHash: string, jobId: string): string {
  return `video-tools/${ownerHash}/results/${jobId.toLowerCase()}.mp4`;
}

export async function* videoResponseChunks(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      yield value;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export async function saveVideoResult({
  storage, key, upstream, expectedBytes, recordSize,
}: {
  storage: MaterialStorage;
  key: string;
  upstream: () => Promise<Response>;
  expectedBytes?: number;
  recordSize: (size: number) => Promise<void>;
}): Promise<number> {
  if (expectedBytes !== undefined) {
    const existing = await storage.headObject(key);
    if (existing?.sizeBytes === expectedBytes && expectedBytes > 0) return expectedBytes;
    if (existing) throw new Error('Archived video does not match the expected size');
  }
  const response = await upstream();
  if (!response.ok || !response.body) {
    await response.body?.cancel().catch(() => undefined);
    if ([401, 403, 404, 410].includes(response.status)) throw new VideoResultUnavailable('Provider result is unavailable');
    throw new Error('Provider result could not be read');
  }
  const lengthHeader = response.headers.get('content-length');
  const contentLength = lengthHeader ? Number(lengthHeader) : undefined;
  if (contentLength !== undefined && (!Number.isSafeInteger(contentLength) || contentLength <= 0 || contentLength > MAX_RESULT_BYTES)) {
    await response.body.cancel().catch(() => undefined);
    throw new VideoResultInvalid('Provider result size is outside the storage limit');
  }
  const directory = await mkdtemp(join(tmpdir(), 'video-result-')).catch(async error => {
    await response.body?.cancel().catch(() => undefined);
    throw error;
  });
  try {
    const temporary = join(directory, 'result.mp4');
    let size = 0;
    async function* bounded(chunks: AsyncIterable<Uint8Array>) {
      for await (const chunk of chunks) {
        size += chunk.length;
        if (size > MAX_RESULT_BYTES) throw new VideoResultInvalid('Provider result exceeds the storage limit');
        yield chunk;
      }
    }
    await pipeline(videoResponseChunks(response.body), bounded, createWriteStream(temporary, { mode: 0o600, flags: 'wx' }));
    if (!size || (contentLength !== undefined && contentLength !== size) ||
        (expectedBytes !== undefined && expectedBytes !== size)) {
      throw new Error('Provider result size does not match');
    }
    // Record expected bytes before the put, so a process restart can confirm a completed upload.
    await recordSize(size);
    await storage.putObject({ key, filePath: temporary, contentType: 'video/mp4', acl: 'private' });
    if ((await storage.headObject(key))?.sizeBytes !== size) throw new Error('Archived video could not be confirmed');
    return size;
  } finally {
    await rm(directory, { recursive: true, force: true }).catch(() => undefined);
  }
}
