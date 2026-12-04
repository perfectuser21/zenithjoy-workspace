import test from 'node:test';
import assert from 'node:assert/strict';
import { readEpochBusinessInputs } from '../device-epoch-fence-admission.mjs';
test('通用 Worker 逐批读完八个授权事实，低容量连接不会重置', async () => {
  const paths = ['task', 'definition', 'reconciliation', 'locks', undefined, undefined,
    'workflow-gate', 'route-gate', 'verifier-gate', 'verifier-release'];
  const calls = [];
  let inFlight = 0, peak = 0;
  const read = async path => {
    calls.push(path);
    inFlight++;
    peak = Math.max(peak, inFlight);
    try {
      if (inFlight > 4) throw Object.assign(Error('fixture connection reset'), { code:'ECONNRESET' });
      await new Promise(resolve => setImmediate(resolve));
      return { path };
    } finally {
      inFlight--;
    }
  };
  const result = await readEpochBusinessInputs(paths, { foundation:true, read });
  assert.equal(peak, 4);
  assert.equal(inFlight, 0);
  assert.deepEqual(calls, paths.filter(Boolean));
  assert.deepEqual(result, paths.map(path => path === undefined ? undefined : { path }));
});

test('通用 Worker 等失败批次读完，保留原异常且不会读取下一批', async () => {
  let finishPeer, finished = false;
  const peer = new Promise(resolve => { finishPeer = resolve; });
  const failure = Object.assign(Error('fixture read failure'), { code:'ECONNRESET' });
  const calls = [];
  const outcome = readEpochBusinessInputs(['task', 'definition', 'reconciliation', 'locks', 'release'], {
    foundation:true,
    read:async path => {
      calls.push(path);
      if (path === 'task') throw failure;
      if (path === 'locks') await peer;
      return path;
    },
  }).finally(() => { finished = true; });
  const rejected = assert.rejects(outcome, error => error === failure);
  await new Promise(resolve => setImmediate(resolve));
  try {
    assert.equal(finished, false);
    assert.deepEqual(calls, ['task', 'definition', 'reconciliation', 'locks']);
  } finally {
    finishPeer();
    await rejected;
  }
});
