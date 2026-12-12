import test from 'node:test';
import assert from 'node:assert/strict';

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
