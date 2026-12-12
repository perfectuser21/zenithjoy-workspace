import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {bindActivityAdb} from '../registered-activity/native-adb.mjs';

const identity={task_id:'task',run_id:'run',activity_key:'catalogue'};
const context={registered_binding_sha256:'registered'};
function fixture(endpoint='tcp:127.0.0.1:5045'){
  let owner='task', local='lock=held owner=registered-run ttl=1800s';
  let renewed=0;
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
    renewLocalLease:async () => {renewed++;},
    inspectLease:async()=>({central_owner:owner,central_version:'5',expires_at:new Date(Date.now()+30000).toISOString(),local,local_owner:'registered-run',expected_local_owner:'registered-run',serial:c.serial}),
  };
  return {deps,grants,revoke:()=>{owner='another';},expireLocal:()=>{local='lock=stale owner=registered-run';},renewed:()=>renewed};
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

test('本机租约已过期时拒绝原生 ADB，即使两边的归属仍匹配',async()=>{
  const f=fixture();
  const source=await bindActivityAdb({cwd:'/fixture/bundle',identity,context,access:'observe'},f.deps);
  assert.equal(await source.authorize(),true);
  f.expireLocal();
  assert.equal(await source.authorize(),false);
  assert.equal(f.renewed(),1);
});

test('冻结配置指向远端 ADB 时拒绝',async()=>{
  const f=fixture('tcp:192.0.2.1:5045');
  await assert.rejects(bindActivityAdb({cwd:'/fixture/bundle',identity,context,access:'observe'},f.deps),/NATIVE_ADB_ENDPOINT/);
});

test('真实原生观察和控制回执仍交给已注册的检查事实',async()=>{
  const f=fixture(), events=[], captured=[];
  Object.assign(f.deps,{
    privateDirectory:p=>p,
    durableFile:(p,bytes)=>captured.push([p,bytes]),
    capturePhoneArtifact:e=>({format:e.format,action_name:e.actionName,sha256:'fixture'}),
    recordPhoneEvent:e=>events.push(e),
    serializePhone:async (_binding,callback)=>callback(),
  });
  const source=await bindActivityAdb({cwd:'/fixture/bundle',identity,context,access:'control'},f.deps);
  assert.deepEqual(f.grants,['phone_tree','phone_screenshot','phone_tap','phone_swipe','phone_back','phone_paste']);
  assert.equal(source.allowPaste,true);
  const bytes=Buffer.from('<hierarchy><node/></hierarchy>');
  assert.equal((await source.captureObservation({format:'xml',bytes,actionName:'adb-read-1'})).action_name,'adb-read-1');
  source.recordControl({state:'attempted',operation:'input tap 10 20',actionName:'adb-control-1'});
  source.recordControl({state:'terminal',exit_code:1,operation:'input tap 10 20',actionName:'adb-control-1'});
  source.recordControl({state:'terminal',exit_code:0,operation:'input keyevent 279',actionName:'adb-paste-1'});
  assert.equal(captured[0][1],bytes);
  assert.deepEqual(events.map(({kind,stage})=>[kind,stage]),[['phone_tree','started'],['phone_tree','completed'],['phone_tap','started'],['phone_tap','failed'],['phone_paste','completed']]);
});


test('缺少手机粘贴授权时原生通道保留原控件操作范围',async()=>{
  const f=fixture(),load=f.deps.loadCapability;
  f.deps.loadCapability=request=>request.kind==='phone_paste'
    ? Promise.reject(Error('registered_activity_capability_grant')) : load(request);
  const source=await bindActivityAdb({cwd:'/fixture/bundle',identity,context,access:'control'},f.deps);
  assert.equal(source.allowPaste,false);
  assert.throws(()=>source.recordControl({operation:'input keyevent KEYCODE_PASTE'}),/NATIVE_ADB_ACTION/);
});
