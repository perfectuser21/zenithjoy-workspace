import { EventEmitter } from 'node:events';
import type { Response } from 'express';
import { expect, it, vi } from 'vitest';
import { pipelineEvents } from './ai-video-pipeline-events';

it('同任务号按许可分流，撤权后不再发送任何后续片段', async () => {
  const res = Object.assign(new EventEmitter(), { setHeader: vi.fn(), write: vi.fn(), end: vi.fn() });
  const active = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  const own = pipelineEvents('A', 'same-job');
  own.subscribe(res as unknown as Response, { n: 0 }, active);
  try {
    pipelineEvents('B', 'same-job').publish({ n: 9 }, false);
    own.publish({ n: 1 }, false);
    own.publish({ n: 2 }, true);
    await vi.waitFor(() => expect(res.end).toHaveBeenCalledTimes(1));
    expect(res.write.mock.calls.map(([line]) => JSON.parse(line.slice(6)))).toEqual([{ n: 0 }, { n: 1 }]);
    expect(active).toHaveBeenCalledTimes(2);
  } finally { res.emit('close'); }
});
