import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { verifyWorkflowDelivery } from '../registered-activity/business-readback-verifier.mjs';

const run = { task_id: randomUUID(), run_id: randomUUID() };
const result = { ...run, status: 'completed', evidence: [{ ref: 'model-report' }] };
const evidence = [{ ref: 'business-readback:sha256:' + 'a'.repeat(64) }];
const receipt = { ...run, verified: true, evidence };
const verify = businessReadback => verifyWorkflowDelivery({ run, result, businessReadback });

test('核验只接收宿主独立读回的同单、同运行证据', async () => {
  assert.deepEqual(await verify(receipt), { verified: true, evidence });
  for (const value of [undefined, {}, { ...receipt, verified: false }, { ...receipt, run_id: randomUUID() },
    { ...receipt, task_id: randomUUID() }, { ...receipt, evidence: [] }, { ...receipt, evidence: result.evidence },
    { ...receipt, evidence: [{ ...evidence[0], raw: 'private' }] }, { ...receipt, extra: 'unknown' }]) {
    assert.deepEqual(await verify(value), { verified: false });
  }
  assert.deepEqual(await verifyWorkflowDelivery({ run, result: { ...result, businessReadback: receipt } }),
    { verified: false });
  for (const change of [{ status: 'failed' }, { run_id: randomUUID() }, { task_id: randomUUID() }]) {
    assert.deepEqual(await verifyWorkflowDelivery({ run, result: { ...result, ...change }, businessReadback: receipt }),
      { verified: false });
  }
});

test('只读命令拒绝调用者注入配置或回执，并保持标准输出为空', () => {
  const cli = fileURLToPath(new URL('../native-collection-readback-cli.mjs', import.meta.url));
  const bad = { principal: { ...run, machine_id: 'machine', tenant_id: randomUUID() }, businessReadback: receipt };
  const outcome = spawnSync(process.execPath, [cli], { input: JSON.stringify(bad), encoding: 'utf8', env: {} });
  assert.equal(outcome.status, 1);
  assert.equal(outcome.stdout, '');
  assert.equal(outcome.stderr, '');
});
