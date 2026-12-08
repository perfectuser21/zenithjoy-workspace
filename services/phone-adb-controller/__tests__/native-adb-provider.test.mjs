import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {bindActivityAdb} from '../registered-activity/native-adb.mjs';

const identity={task_id:'task',run_id:'run',activity_key:'catalogue'};
const context={registered_binding_sha256:'registered'};
function fixture(endpoint='tcp:127.0.0.1:5045'){
  let owner='task';
  const bytes=Buffer.from(JSON.stringify({transport:'tcp',endpoint}));
  const digest=createHash('sha256').update(bytes).digest('hex');
  const c={transport:'local',host:'mmv',serial:'physical-device',adb_serial:'127.0.0.1:15555',
    adb_host_config:'/fixture/adb.json',adb_host_config_sha256:digest};
  const binding={task_id:'task',run_id:'run',resource:{context:c}};
  const grants=[];
  const deps={
    loadCapability:async request=>{grants.push(request.kind);return {binding};},
    readLocalFile:filename=>filename===c.adb_host_config?bytes:Buffer.from(JSON.stringify({...identity,serial:c.serial,lease_version:'5'})),
    runRoot:()=>'/fixture/leases',
    inspectLease:async()=>({central_owner:owner,central_version:'5',expires_at:new Date(Date.now()+30000).toISOString(),local_owner:'registered-run',expected_local_owner:'registered-run',serial:c.serial}),
  };
  return {deps,grants,revoke:()=>{owner='another';}};
}

test('复用该 Activity 原生观察权限和两把设备锁，租约变化立即拒绝',async()=>{
  const f=fixture();
  const source=await bindActivityAdb({cwd:'/fixture/bundle',identity,context,access:'observe'},f.deps);
  assert.deepEqual(f.grants,['phone_tree','phone_screenshot']);
  assert.deepEqual({serial:source.serial,port:source.port},{serial:'127.0.0.1:15555',port:5045});
  assert.equal(await source.authorize(),true);
  f.revoke();
  assert.equal(await source.authorize(),false);
});

test('冻结配置指向远端 ADB 时拒绝',async()=>{
  const f=fixture('tcp:192.0.2.1:5045');
  await assert.rejects(bindActivityAdb({cwd:'/fixture/bundle',identity,context,access:'observe'},f.deps),/NATIVE_ADB_ENDPOINT/);
});
