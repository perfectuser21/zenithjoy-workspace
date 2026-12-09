import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {openWorkflowResources} from '../registered-activity/workflow-resources.mjs';
import {callStandaloneSkillTool} from '../standalone-skill-ipc.mjs';
import {bindActivityAdb} from '../registered-activity/native-adb.mjs';
import {historyRows} from '../registered-activity/douyin-observation.mjs';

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
  const binding={...identity,resource:{context:{serial:'physical-device'}}};
  const history=events.map((event,index)=>({...event,...identity,serial:'physical-device',sequence:index+1,action_name:event.actionName}));
  assert.equal(historyRows({history,binding,activityKey:identity.activity_key})[0].action_name,'adb-read-1');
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

function resourceFixture(t,extraKinds=[],openLedger) {
  const cwd=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'zj-workflow-test-'));
  let channel;
  t.after(async()=>{
    try{await channel?.close();}finally{fs.rmSync(cwd,{recursive:true,force:true});}
  });
  const run={task_id:'test-task',run_id:'test-run',deadline_ms:Date.now()+60000,cleanup_deadline_ms:Date.now()+120000};
  const spec={entry:'native-adb.mjs',access:'control'};
  const profile={cwd,runtimeRoot:process.env.REGISTERED_TEST_KERNEL_ROOT,files:{},skill_runtime:{control_dir:'control',host_tools:{kinds:['record_insert','record_read','phone_tap',...extraKinds]},activities:{preflight:{},read_page:{native_adb:spec,capability_kinds:['record_insert','record_read','phone_tap',...extraKinds]},cleanup:{}}}};
  const calls=[];
  let pending=false,owned=true;
  const deps={
    openLedger:openLedger===null?undefined:openLedger??(()=>({beginObservation:()=>({observation_id:"test"}),endObservation:()=>{}})),
    freezeBinding:()=>({registered_binding_sha256:'test-proof'}),
    loadCapability:async({kind,identity,activityKey})=>{
      assert.equal(identity.task_id,run.task_id);
      assert.equal(identity.run_id,run.run_id);
      if(kind!==({preflight:'phone_preflight',cleanup:'phone_release'})[activityKey])throw Error('forbidden');
      return {binding:run};
    },
    phoneHost:()=>({}), preparePhoneEpoch:async()=>{},
    acquirePhoneLease:async()=>{calls.push('acquire');},
    releasePhoneLease:async()=>{calls.push('release');return {outcome:'released'};},
    createCapabilityCaller:async ({activityKey,kinds})=>{
      calls.push('binding');
      assert.equal(activityKey,'read_page');
      assert.deepEqual(kinds,['record_insert','record_read',...extraKinds]);
      return {call:async request=>{calls.push(request.kind);return {state:'terminal',exit_code:0,output:{result:{observed:true}}};}};
    },
  };
  const bindDevice=async ({spec:requested,identity,context})=>{
    assert.deepEqual(requested,spec);
    assert.ok(Object.hasOwn(profile.skill_runtime.activities,identity.activity_key));
    assert.equal(context.registered_binding_sha256,'test-proof');
    calls.push('bind');
    return {socketPath:'/tmp/fake.sock',serial:'registered-phone',hasUnconfirmedControl:()=>pending,close:async()=>{calls.push('close');}};
  };
  const open=async()=>channel=await openWorkflowResources({profile,run,verify:async()=>{if(!owned)throw Error('ownership_lost');},bindDevice},deps);
  return {open,calls,cwd,run,profile,spec,deps,loseOwnership:()=>{owned=false;},unknown:()=>{pending=true;}};
}

test('原生 Workflow 交接本单租约，再由 Activity 申请原生 ADB，清理按授权释放',async t=>{
  const f=resourceFixture(t);
  const channel=await f.open();
  const call=(op,input)=>callStandaloneSkillTool(channel.resources.registered_activity.connection_file,op,input);
  await assert.rejects(call('open_adb',{activity_key:'read_page'}),/IPC_CALL_FAILED/);
  await assert.rejects(call('lease_acquire',{activity_key:'cleanup'}),/IPC_CALL_FAILED/);
  await assert.rejects(call('lease_acquire',{activity_key:'preflight',serial:'forged'}),/IPC_CALL_FAILED/);
  await call('lease_acquire',{activity_key:'preflight'});
  const {result}=await call('open_adb',{activity_key:'read_page'});
  assert.deepEqual(result,{adb_server_socket:'localfilesystem:/tmp/fake.sock',serial:'registered-phone'});
  await assert.rejects(call('lease_release',{activity_key:'read_page'}),/IPC_CALL_FAILED/);
  await call('lease_release',{activity_key:'cleanup'});
  await assert.rejects(call('open_adb',{activity_key:'read_page'}),/IPC_CALL_FAILED/);
  assert.deepEqual(f.calls,['acquire','bind','close','release']);
});

test('失去派单所有权、存在无回执控制时拒绝释放设备',async t=>{
  const f=resourceFixture(t);
  const channel=await f.open();
  const call=(op,key)=>callStandaloneSkillTool(channel.resources.registered_activity.connection_file,op,{activity_key:key});
  await call('lease_acquire','preflight');
  await call('open_adb','read_page');
  f.unknown();
  await assert.rejects(call('lease_release','cleanup'),/IPC_CALL_FAILED/);
  f.loseOwnership();
  await assert.rejects(call('lease_acquire','preflight'),/IPC_CALL_FAILED/);
  assert.deepEqual(f.calls,['acquire','bind','close']);
});

test('同一运行退出后不能重建原生设备入口重跑动作',async t=>{
  const f=resourceFixture(t);
  const channel=await f.open();
  await channel.close();
  await assert.rejects(f.open(),{code:'EEXIST'});
});


test('无头 Activity 调用已登记的读写能力，未经授权的动作不交给宿主',async t=>{
  const f=resourceFixture(t);
  const channel=await f.open();
  const call=(kind,activity_key='read_page')=>callStandaloneSkillTool(channel.resources.registered_activity.connection_file,'record',{activity_key,kind,action_name:'evidence-1',args:['{}']});
  await assert.rejects(call('record_insert','cleanup'),/IPC_CALL_FAILED/);
  await assert.rejects(call('phone_tap'),/IPC_CALL_FAILED/);
  await assert.rejects(call('record_insert'),/IPC_CALL_FAILED/);
  await callStandaloneSkillTool(channel.resources.registered_activity.connection_file,'lease_acquire',{activity_key:'preflight'});
  assert.deepEqual((await call('record_insert')).result.output.result,{observed:true});
  assert.deepEqual((await call('record_read')).result.output.result,{observed:true});
  assert.deepEqual(f.calls,['acquire','binding','record_insert','record_read']);
});


test('原生 Agent 逐次调用已登记输入与链接能力，设备动作保持租约和回执约束',async t=>{
  const f=resourceFixture(t,['phone_input_focus','link_resolve','dm_commit_once','stock_count','phone_preflight','phone_back']);
  const channel=await f.open();
  const resource=channel.resources.registered_activity;
  const call=(operation,input)=>callStandaloneSkillTool(resource.connection_file,operation,input);
  const invoke=kind=>call('invoke',{activity_key:'read_page',kind,action_name:kind,args:[]});
  assert.deepEqual(resource.allowed_tools.read_page,['record_insert','record_read','phone_input_focus','link_resolve','dm_commit_once','stock_count','phone_preflight','phone_back']);
  await assert.rejects(invoke('dm_commit_once'),/IPC_CALL_FAILED/);
  await assert.rejects(invoke('phone_tap'),/IPC_CALL_FAILED/);
  await assert.rejects(invoke('phone_input_focus'),/IPC_CALL_FAILED/);
  await call('lease_acquire',{activity_key:'preflight'});
  await invoke('phone_input_focus');
  await invoke('link_resolve');
  await invoke('stock_count');
  await invoke('phone_preflight');
  await invoke('phone_back');
  await invoke('dm_commit_once');
  assert.deepEqual(f.calls,['acquire','binding','phone_input_focus','link_resolve','stock_count','phone_preflight','phone_back','dm_commit_once']);
});

test('同一单的子 Agent 继承工具和原生设备入口',async t=>{
  const fixture=resourceFixture(t);
  const channel=await fixture.open();
  const resource=channel.resources.registered_activity;
  assert.deepEqual(resource.allowed_tools.cleanup,resource.allowed_tools.read_page);
  const call=(operation,activity_key)=>callStandaloneSkillTool(resource.connection_file,operation,{activity_key});
  await call('lease_acquire','preflight');
  await call('open_adb','cleanup');
  assert.ok(fixture.calls.includes('bind'));
});

test('原生工具进度记录本单调用，未确认动作保留未知且不能当作 Activity 验收',async t=>{
  const events=[];
  const f=resourceFixture(t,[],()=>({
    beginObservation(meta){events.push(meta);return {observation_id:String(events.length)};},
    endObservation(id,terminal){events[Number(id)-1]={...events[Number(id)-1],...terminal};},
  }));
  const channel=await f.open();
  const call=(op,input)=>callStandaloneSkillTool(channel.resources.registered_activity.connection_file,op,input);
  await call('lease_acquire',{activity_key:'preflight'});
  await call('open_adb',{activity_key:'read_page'});
  f.unknown();
  await assert.rejects(call('lease_release',{activity_key:'cleanup'}));
  assert.deepEqual(events.map(x=>[x.activity_key,x.kind,x.status]),[
    ['preflight','lease_acquire','completed'],['read_page','open_adb','completed'],['cleanup','lease_release','unknown']]);
  assert.ok(events.every(event=>event.phase==='tool'));
});

test('现役内核能从原生运行记录独立读回设备入口和归还', {skip:!process.env.REGISTERED_TEST_KERNEL_ROOT}, async t=>{
  const f=resourceFixture(t,[],null);
  const channel=await f.open();
  const invoke=(op,key)=>callStandaloneSkillTool(channel.resources.registered_activity.connection_file,op,{activity_key:key});
  await invoke('lease_acquire','preflight');
  await invoke('open_adb','read_page');
  await invoke('lease_release','cleanup');
  const {readRunLedger}=await import(path.join(process.env.REGISTERED_TEST_KERNEL_ROOT,'src/orchestrator/commander-usage-ledger.js'));
  const snapshot=readRunLedger({directory:path.join(f.cwd,'control',f.run.run_id,'ledger'),
    identity:{task_id:f.run.task_id,run_id:f.run.run_id}});
  assert.deepEqual(snapshot.observations.map(x=>[x.activity_key,x.kind,x.phase,x.status]).sort(),[
    ['cleanup','lease_release','tool','completed'],['preflight','lease_acquire','tool','completed'],['read_page','open_adb','tool','completed']]);
  assert.deepEqual(snapshot.attempts,[]);
});

test('整单已绑定手机时未声明 ADB 的 Activity 可按需用同一工具，普通数据写入无需先领手机',async t=>{
  const f=resourceFixture(t);
  const key='read_page',entry='services/phone-adb-controller/registered-activity/native-adb.mjs';
  delete f.profile.skill_runtime.activities[key].native_adb;
  f.profile.files[entry]='a'.repeat(64);
  f.spec.entry=entry;
  f.deps.loadCapability=async()=>({binding:{resource:{context:{adb_serial:'fixture',adb_host_config:'/test/device'}}}});
  const {resources}=await f.open();
  const call=(op,input={})=>callStandaloneSkillTool(resources.registered_activity.connection_file,op,{activity_key:key,...input});
  await call('record',{kind:'record_insert',action_name:'save',args:[]});
  await call('lease_acquire');
  assert.equal((await call('open_adb')).result.serial,'registered-phone');
  await call('lease_release');
  assert.deepEqual(f.calls,['binding','record_insert','acquire','bind','close','release']);
});
