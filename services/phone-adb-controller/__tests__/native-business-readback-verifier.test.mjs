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

test('业务执行期间守卫空闲可恢复检查，真正超时或撤权会拒绝', async t => {
  const {createServer,connect}=await import('node:net');
  const {once}=await import('node:events');
  const {setTimeout:wait}=await import('node:timers/promises');
  const {verifyOwnerConnection}=await import('../native-business-task.mjs');
  let answer='yes\n';
  const server=createServer(peer=>peer.on('data',()=>{if(answer)peer.write(answer);}));
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const peer=connect(server.address().port,'127.0.0.1');
  t.after(()=>{peer.destroy();server.close();});
  await once(peer,'connect');
  await verifyOwnerConnection(peer,100);
  await wait(220);
  await verifyOwnerConnection(peer,100);
  answer='no\n';
  await assert.rejects(verifyOwnerConnection(peer,100),/OWNER_REVOKED/);
  answer='';
  await assert.rejects(verifyOwnerConnection(peer,100),/OWNER_CHECK_TIMEOUT/);
});

test('隐藏时码时按受管原片的进度轨迹核完整循环，错误时长、暂停和换片拒收',async()=>{
  const {verifyContinuousRail}=await import('../native-playback-rail.mjs');
  const duration=8,pts=[0,1,4,7.75,8.25];
  const track=Array.from({length:35},(_,i)=>(i/4 % duration)/duration);
  assert.equal(verifyContinuousRail(track,pts,duration),duration);
  for(const change of [t=>t.fill(.4,8,21),t=>t.fill(.92,10,20),t=>t.fill(null,3,5),t=>t.fill(.02),t=>t.splice(20)]){
    const bad=[...track];change(bad);assert.throws(()=>verifyContinuousRail(bad,pts,duration));
  }
  assert.throws(()=>verifyContinuousRail(track,pts,15));
});
