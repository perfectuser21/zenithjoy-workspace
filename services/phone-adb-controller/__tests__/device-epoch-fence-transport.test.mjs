import test from 'node:test';import assert from 'node:assert/strict';import {createServer} from 'node:net';import {mkdtempSync,realpathSync,rmSync,readFileSync,writeFileSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';
import childProcess from 'node:child_process';import {syncBuiltinESMExports} from 'node:module';
const load=()=>import('../device-epoch-fence-transport.mjs');
async function fixture(inventory='',connectResponse){const requests=[],s=createServer(c=>{let b=Buffer.alloc(0);c.on('error',()=>{});c.on('data',x=>{b=Buffer.concat([b,x]);if(b.length<4)return;const n=parseInt(b.subarray(0,4).toString(),16);if(b.length<4+n)return;const q=b.subarray(4,4+n).toString();requests.push(q);const out=q==='host:devices-l'?inventory:q.startsWith('host:disconnect:')?'disconnected 47.100.213.173:10001':(connectResponse??'connected to 47.100.213.173:10001');c.end('OKAY'+Buffer.byteLength(out).toString(16).padStart(4,'0')+out);});});await new Promise(r=>s.listen(0,'127.0.0.1',r));return {requests,endpoint:'tcp:127.0.0.1:'+s.address().port,close:()=>new Promise(r=>s.close(r))};}
for(const op of ['inventory','disconnect','connect'])test(`host ${op} 精确serial且完整wire；从不重试`,async()=>{const {hostOperation}=await load(),f=await fixture(),directory=mkdtempSync(join(realpathSync(tmpdir()),'epoch-host-')),scope={endpoint:f.endpoint,serial:'47.100.213.173:10001'};try{const r=await hostOperation({operation:op,scope,directory,readAuthority:async()=>({scope,lease_until:new Date(Date.now()+60000).toISOString(),authorized_action:op})});assert.equal(r.wire_complete,true);assert.equal(r.original_execution_stopped,false);assert.equal(f.requests.length,1);assert.equal(f.requests[0],op==='inventory'?'host:devices-l':'host:'+op+':'+scope.serial);assert.ok(readFileSync(join(directory,'host-response.raw')).length>=8);await assert.rejects(hostOperation({operation:op,scope,directory,readAuthority:async()=>({})}),/HOST_JOURNAL/);}finally{await f.close();rmSync(directory,{recursive:true,force:true});}});
test('空serial/含指令serial/无fresh授权不得触host；非法inventory不当offline',async()=>{const {hostOperation,parseDeviceInventory}=await load();for(const serial of ['',null,'x\nhost:kill',';reboot'])await assert.rejects(hostOperation({operation:'disconnect',scope:{endpoint:'tcp:127.0.0.1:5041',serial}}),/HOST_SCOPE/);assert.throws(()=>parseDeviceInventory('garbage'),/HOST_INVENTORY/);assert.deepEqual(parseDeviceInventory(''),[]);assert.equal(parseDeviceInventory('47.100.213.173:10001\tdevice product:iPad_Pro model:iPad_Pro device:iPad13,8 transport_id:35862\n')[0].serial,'47.100.213.173:10001');});

test('ADB37真实横向列空白保持属性内空格，完整wire可用于inventory',async()=>{const {hostOperation,parseDeviceInventory}=await load(),serial='192.0.2.31:10001',properties='product:iPad Pro model:iPad_Pro device:iPad13,8 transport_id:35862',raw=serial+'   device '+properties+'\n';for(const sep of ['   ','\t',' \t '])assert.deepEqual(parseDeviceInventory(serial+sep+'device '+properties+'\n'),[{serial,state:'device',properties}]);const f=await fixture(raw),directory=mkdtempSync(join(realpathSync(tmpdir()),'epoch-host-columns-')),scope={endpoint:f.endpoint,serial};try{const r=await hostOperation({operation:'inventory',scope,directory,readAuthority:async()=>({scope,authorized_action:'inventory',lease_until:new Date(Date.now()+60000).toISOString()})});assert.equal(r.wire_complete,true);assert.equal(r.original_execution_stopped,false);assert.equal(r.response,raw);assert.equal(r.peer_eof,true);assert.equal(r.socket_closed,true);assert.equal(f.requests.length,1);}finally{await f.close();rmSync(directory,{recursive:true,force:true});}});
test('列空白修复不接受非法serial/state、重复serial、控制字符或缺行结束',async()=>{const {parseDeviceInventory}=await load(),row='192.0.2.31:10001   device product:iPad Pro\n';for(const raw of [row+row,row.replace('device ','unknown '),row.replace('192.0.2.31:10001',';reboot'),row.replace('   ','\r'),row.replace('   ','\v'),row.replace('   ','\f'),row.replace('Pro','Pro\x00'),row.slice(0,-1)])assert.throws(()=>parseDeviceInventory(raw),/HOST_INVENTORY/);});

test('完整OKAY帧不把认证拒绝、连接失败、错serial或未知正文当connect成功',async()=>{
 const {hostOperation}=await load(),serial='192.0.2.31:10001';
 for(const [response,code] of [['failed to authenticate to '+serial,'HOST_AUTHENTICATION_FAILED'],['cannot connect to '+serial,'HOST_CONNECT_REJECTED'],['connected to 192.0.2.99:10001','HOST_ACTION_UNCONFIRMED'],['unexpected reply','HOST_ACTION_UNCONFIRMED']]){
  const f=await fixture('',response),directory=mkdtempSync(join(realpathSync(tmpdir()),'epoch-auth-')),scope={endpoint:f.endpoint,serial};
  try{const r=await hostOperation({operation:'connect',scope,directory,readAuthority:async()=>({scope,authorized_action:'connect',lease_until:new Date(Date.now()+60000).toISOString()})});assert.equal(r.wire_complete,true);assert.equal(r.action_confirmed,false);assert.equal(r.action_error_code,code);assert.equal(r.retry_allowed,false);assert.equal(f.requests.length,1);assert.equal(r.response,response);assert.ok(readFileSync(join(directory,'host-response.raw')).includes(Buffer.from(response)));}finally{await f.close();rmSync(directory,{recursive:true,force:true});}
 }
});
test('connect最后fresh授权await后deadline拒绝时真实socket零请求',async()=>{const {hostOperation}=await load(),f=await fixture(),directory=mkdtempSync(join(realpathSync(tmpdir()),'epoch-last-deadline-')),scope={endpoint:f.endpoint,serial:'192.0.2.31:10001'};let expired=false;try{const r=await hostOperation({operation:'connect',scope,directory,readAuthority:async()=>{await Promise.resolve();expired=true;return {scope,authorized_action:'connect',lease_until:new Date(Date.now()+60000).toISOString()};},checkOperationTime:()=>{if(expired)throw Error('HOST_DEADLINE');}});assert.equal(f.requests.length,0);assert.equal(r.write_attempted,false);assert.equal(r.wire_complete,false);assert.equal(r.retry_allowed,false);}finally{await f.close();rmSync(directory,{recursive:true,force:true});}});


test('daemon observer preserves finite rejection causes without accepting mismatched observations', async t=>{
 const {readDaemonBindingFromHelper}=await load();
 const {admissionFailure,projectEpochDiagnostic}=await import('../epoch-admission-diagnostic.mjs');
 const root=mkdtempSync(join(realpathSync(tmpdir()),'daemon-observation-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const helper=join(root,'observer.py'),endpoint='tcp:127.0.0.1:50123',kind='managed';
 const options={helper,sourceCommit:'a'.repeat(40),routeName:'next',expected:{},endpoint,kind};
 const expected={endpoint,kind,child:{pid:123}};
 writeFileSync(helper,'import json\nprint('+JSON.stringify(JSON.stringify(expected))+')\n');
 assert.deepEqual(await readDaemonBindingFromHelper(options),expected);
 const secret='fixture-private-observer-output';
 for(const [source,failure,read_phase] of [
  ['import sys\nprint('+JSON.stringify(secret)+',file=sys.stderr)\nsys.exit(1)\n','native_or_fs','response'],
  ['print('+JSON.stringify(secret)+')\n','invalid_json','json'],
  ['print('+JSON.stringify(JSON.stringify({...expected,endpoint:secret}))+')\n','coded_guard','response'],
 ]){
  writeFileSync(helper,source);
  await assert.rejects(readDaemonBindingFromHelper(options),error=>{
   assert.equal(error.code,'YUESHENG_MIGRATION_DAEMON_IDENTITY');
   const diagnostic=projectEpochDiagnostic(admissionFailure(error,'initial_daemon_pair'));
   assert.deepEqual(diagnostic,{protocol:'epoch-admission-diagnostic/v1',stage:'initial_daemon_pair',
    endpoint:'daemon_binding',read_phase,failure,http_status:null,transport_code:null});
   assert.equal(JSON.stringify(error).includes(secret),false);
   return true;
  });
 }
 writeFileSync(helper,'import time\ntime.sleep(60)\n');
 const original=childProcess.execFile;
 const deadline=t.mock.method(childProcess,'execFile',(command,args,options,callback)=>{
  assert.equal(options.timeout,15000);
  return original(command,args,{...options,timeout:80},callback);
 });
 syncBuiltinESMExports();
 try{
  await assert.rejects(readDaemonBindingFromHelper(options),error=>{
   assert.equal(error.code,'YUESHENG_MIGRATION_DAEMON_IDENTITY');
   assert.equal(projectEpochDiagnostic(error)?.failure,'timeout');
   return true;
  });
  assert.equal(deadline.mock.callCount(),1);
 }finally{
  deadline.mock.restore();
  syncBuiltinESMExports();
 }
});

test('一次只读清单沿用同轮建连前的准入，写入前和读完后仍核验', async t => {
 const {hostOperation}=await load();
 for (const revokeAt of [0, 1, 2]) {
  const serial='192.0.2.31:10001', raw=serial+' device transport_id:1\n';
  const server=await fixture(raw);
  const directory=mkdtempSync(join(realpathSync(tmpdir()),'bound-inventory-'));
  t.after(async()=>{await server.close();rmSync(directory,{recursive:true,force:true});});
  const scope={endpoint:server.endpoint,serial};
  const authority={scope,lease_until:new Date(Date.now()+60000).toISOString(),authorized_action:'inventory'};
  let freshReads=0;
  const receipt=await hostOperation({
   operation:'inventory',scope,directory,inventoryConnectAuthority:authority,
   readAuthority:async()=>{
    freshReads++;
    if(freshReads===revokeAt)throw Object.assign(Error('HOST_AUTHORITY'),{code:'HOST_AUTHORITY'});
    return authority;
   },
  });
  assert.equal(receipt.wire_complete,revokeAt===0);
  assert.equal(freshReads,revokeAt || 2);
  assert.equal(server.requests.length,revokeAt===1?0:1);
 }
});

test('清单建连依据限于当前端点和有效租约，只读凭据不能用于修改连接',async t=>{
 const {hostOperation}=await load(),server=await fixture();
 t.after(()=>server.close());
 const scope={endpoint:server.endpoint,serial:'test-device'};
 const valid={scope,lease_until:new Date(Date.now()+60000).toISOString(),authorized_action:'inventory'};
 for(const [operation,inventoryConnectAuthority] of [
  ['connect',valid],['disconnect',valid],
  ['inventory',{...valid,scope:{...scope,serial:'other'}}],
  ['inventory',{...valid,lease_until:new Date(0).toISOString()}],
 ]){
  const directory=mkdtempSync(join(realpathSync(tmpdir()),'reject-inventory-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  let reads=0;
  await assert.rejects(hostOperation({operation,scope,directory,inventoryConnectAuthority,
   readAuthority:async()=>{reads++;return valid;}}),/HOST_AUTHORITY/);
  assert.equal(reads,0);
 }
 assert.deepEqual(server.requests,[]);
});

test('完整的 OKAY0000 才允许批准的云机预检发一次连接，未知及并行调用不能重放',async t=>{
 const {hostOperation}=await load(), serial='192.0.2.31:10001';
 const {recoverRegisteredPreflightRoute}=await import('../device-epoch-fence-files.mjs');
 for(const connectResponse of ['connected to '+serial,'cannot connect to '+serial]){
  const f=await fixture('',connectResponse),runDirectory=mkdtempSync(join(realpathSync(tmpdir()),'epoch-recovery-'));
  const inventoryDir=mkdtempSync(join(runDirectory,'inventory-')),scope={endpoint:f.endpoint,serial};
  try{
   const lease_until=new Date(Date.now()+20000).toISOString();
   const emptyInventory=await hostOperation({operation:'inventory',scope,directory:inventoryDir,
    readAuthority:async()=>({scope,authorized_action:'inventory',lease_until})});
   assert.equal(readFileSync(join(inventoryDir,'host-response.raw'),'ascii'),'OKAY0000');
   const input={runDirectory,scope,deadlineMs:Date.now()+5000,emptyInventory,readAuthority:async()=>lease_until};
   for(const changed of [
    {emptyInventory:{...emptyInventory,response:serial+' device\n'}},
    {emptyInventory:{...emptyInventory,wire_complete:false}},
    {emptyInventory:{...emptyInventory,raw_sha256:'f'.repeat(64)}},
    {scope:{...scope,endpoint:'tcp:127.0.0.1:1'}},
    {deadlineMs:Date.now()-1},
    {readAuthority:async()=>new Date(Date.now()-1).toISOString()},
    {readAuthority:async()=>{throw Error('foreign lock');}},
   ])await assert.rejects(recoverRegisteredPreflightRoute({...input,...changed}));
   assert.deepEqual(f.requests,['host:devices-l']);
   const attempts=await Promise.allSettled([recoverRegisteredPreflightRoute(input),recoverRegisteredPreflightRoute(input)]);
   assert.equal(attempts.filter(result=>result.status==='fulfilled').length,connectResponse.startsWith('connected')?1:0);
   assert.deepEqual(f.requests,['host:devices-l','host:connect:'+serial]);
   assert.equal(JSON.parse(readFileSync(join(runDirectory,'registered-preflight-adb-recovery','result.json'))).retry_allowed,false);
   await assert.rejects(recoverRegisteredPreflightRoute(input));
   assert.equal(f.requests.length,2);
  }finally{await f.close();rmSync(runDirectory,{recursive:true,force:true});}
 }
});
