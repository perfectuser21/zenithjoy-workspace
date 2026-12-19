import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import * as evidence from '../registered-phone-evidence.mjs';
import {inspectLease,phoneHost} from '../registered-phone-lease.mjs';

const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const json=value=>JSON.stringify(value)+'\n';
const protocol='device-epoch-fence-host-operation/v1';
function frame(id,value) {
  const bytes=Buffer.from(value),header=Buffer.alloc(5);
  header[0]=id;
  header.writeUInt32LE(bytes.length,1);
  return Buffer.concat([header,bytes]);
}

function fixture(t) {
  const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'registered-epoch-proof-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const run_id=randomUUID(),task_id=randomUUID(),epoch_id=randomUUID();
  const endpoint='tcp:127.0.0.1:5055',locator='127.0.0.1:15555',serial='TEST_HARDWARE';
  const run_directory=path.join(root,run_id);
  fs.mkdirSync(path.join(run_directory,'epoch-fence-admission'),{recursive:true,mode:0o700});
  const context={serial,adb_serial:locator,adb_epoch:{epoch_id,record_sha256:'a'.repeat(64)}};
  const binding={run_id,task_id,run_directory,deadline_ms:Date.now()+60000,resource:{context}};
  const frozen={foundation_worker:{run_id,task_id},
    discovery_phone_scope:{serial,policy:{endpoint},policy_binding:{epoch_fence:{epoch_id,sha256:context.adb_epoch.record_sha256}}}};
  function writeObservation({at=Date.now(),observedSerial=serial,observedLocator=locator,observedTask=task_id,tampered=false,substitutedStream=false}={}) {
    const observationId=randomUUID(),directory=path.join(run_directory,'epoch-fence-admission',observationId);
    const inventory=path.join(directory,'new'),hardware=path.join(directory,'hardware-serial');
    fs.mkdirSync(inventory,{recursive:true,mode:0o700});
    fs.mkdirSync(hardware,{mode:0o700});
    const put=(root,file,bytes)=>fs.writeFileSync(path.join(root,file),bytes,{mode:0o600});
    const scope={endpoint,serial},response=observedLocator+'\tdevice transport_id:3\n';
    const raw='OKAY'+Buffer.byteLength(response).toString(16).padStart(4,'0')+response;
    const time=new Date(at).toISOString();
    put(inventory,'intent.json',json({at:time,operation:'inventory',protocol,scope,service:'host:devices-l'}));
    put(inventory,'result.json',json({protocol,scope,operation:'inventory',response,raw_sha256:digest(raw),
      wire_complete:true,action_confirmed:true,error_code:null,action_error_code:null,write_acknowledged:true,
      write_attempted:true,peer_eof:true,socket_closed:true,pending:0}));
    put(inventory,'host-response.raw',tampered?raw+'x':raw);
    const stdout=observedSerial+'\n';
    const shell=Buffer.concat([Buffer.from('OKAYOKAY'),frame(1,substitutedStream?'OTHER\n':stdout),frame(3,[0])]);
    const files={'socket-0.raw':'feature wire','socket-1.raw':shell,'stdout.raw':stdout,'stderr.raw':''};
    for(const [name,bytes] of Object.entries(files))put(hardware,name,bytes);
    put(hardware,'diagnostic.json',json({protocol:'device-epoch-fence-diagnostic/v1',query:'hardware_serial',
      scope:{endpoint,serial:observedLocator,maintenance_task_id:observedTask},started_at:time,finished_at:time,
      error_code:null,wire_complete:true,exit_code:0,pending:0,open_sockets:0,
      files:Object.fromEntries(Object.entries(files).map(([name,bytes])=>[name,digest(bytes)]))}));
    return observationId;
  }
  return {binding,frozen,writeObservation,serial,locator,endpoint,epoch_id};
}

test('单步视觉命令获得本次视觉环境，后续控件树操作仍可执行',async t=>{
  const {binding}=fixture(t);
  const context=binding.resource.context;
  delete context.adb_epoch;
  const runtimeRoot=path.dirname(binding.run_directory);
  const controller=path.join(runtimeRoot,'controller');
  const script='#!/bin/sh\nprintf "%s" "${DOUYIN_OBSERVATION_MODE:-tree_first}"\n';
  fs.writeFileSync(controller,script,{mode:0o700});
  for(const key of ['phone_controller','phone_registry','adb_host_config','python']){
    context[key]=controller;
    context[key+'_sha256']=digest(script);
  }
  Object.assign(context,{runtime_root:runtimeRoot,transport:'local',profile:'fixture'});
  binding.business={observation_mode:'tree_first'};
  t.after(()=>fs.rmSync(evidence.runRoot(binding),{recursive:true,force:true}));
  const host=phoneHost(binding);
  assert.equal(await host.controller(['text-input-visual','keyword','proof']),'vision_only');
  assert.equal(await host.controller(['open-self-tab-visual','proof','digest','10','20']),'vision_only');
  assert.equal(await host.controller(['ui-tree-once','proof']),'tree_first');
  await assert.rejects(host.call(['text-input-visual','keyword','proof'],false),/VISUAL_MODE_SCOPE/);
  const token=path.join(runtimeRoot,'fixture-token');
  fs.writeFileSync(token,'BRAIN_INTERNAL_TOKEN=fixture',{mode:0o600});
  context.credentials={brain:token};
  fs.writeFileSync(path.join(evidence.runRoot(binding),'lease.json'),json({
    task_id:binding.task_id,run_id:binding.run_id,serial:context.serial,lease_version:1
  }),{mode:0o600});
  t.mock.method(globalThis,'fetch',async url=>{
    assert.match(url,/\/device-locks$/);
    return {ok:true,json:async()=>({success:true,locks:[{device_name:context.serial,locked_by:binding.task_id,
      lease_version:1,expires_at:new Date(Date.now()+10000).toISOString()}]})};
  });
  const outward=['tap-evidence','10','20','proof','800','--outward','dm'];
  const options={outwardDeadlineMs:Date.now()+10000,outwardForeground:'foreground=fixture'};
  await assert.rejects(host.controller(outward,{...options,outwardScreenSha256:'invalid'}),/OUTWARD_SCREEN/);
  assert.equal(await host.controller(outward,{...options,outwardScreenSha256:'a'.repeat(64)}),'vision_only');
  assert.equal(await host.controller(outward,options),'tree_first');
});

test('受管云机的观察与文本输入沿用已核验的原生批量读回',async t=>{
  const {binding,frozen}=fixture(t);
  const context=binding.resource.context;
  const root=path.dirname(binding.run_directory);
  const controller=path.join(root,'controller');
  const config=path.join(root,'host.json');
  const definition=path.join(binding.run_directory,'run-definition.json');
  fs.writeFileSync(controller,`#!/bin/sh
if [ "$5" = timeout ]; then
  printf '%s\n' 'guarded command timeout: whole command and children terminated; owner lock retained' >&2
  exit 124
fi
printf "%s:%s:%s" "\${DOUYIN_MANAGED_NATIVE_UI:-0}" "\${DOUYIN_MANAGED_PNG_CAPTURE:-0}" "\${WFR_REGISTERED_ADB_LOCATOR:-none}"
`,{mode:0o700});
  Object.assign(context,{runtime_root:root,transport:'local',profile:'fixture',phone_controller:controller,
    phone_registry:controller,python:controller,adb_host_config:config});
  for(const key of ['phone_controller','phone_registry','python'])context[key+'_sha256']=digest(fs.readFileSync(context[key]));
  t.after(()=>fs.rmSync(evidence.runRoot(binding),{recursive:true,force:true}));
  const scope=frozen.discovery_phone_scope;
  scope.profile=context.profile;
  function freezePolicy(transport){
    scope.policy={...scope.policy,schema_version:2,transport};
    const bytes=json(scope.policy);
    fs.writeFileSync(config,bytes,{mode:0o600});
    context.adb_host_config_sha256=digest(bytes);
    Object.assign(scope.policy_binding,{policy_path:config,policy_sha256:context.adb_host_config_sha256});
    fs.writeFileSync(definition,json(frozen),{mode:0o600});
  }
  freezePolicy('tcp');
  const cloud=phoneHost(binding);
  assert.equal(await cloud.controller(['ui-tree-once','proof']),'1:1:none');
  assert.equal(await cloud.controller(['snapshot-evidence','proof']),'1:1:none');
  assert.equal(await cloud.controller(['text-input','keyword']),'1:1:none');
  assert.equal(await cloud.controller(['text-input-visual','keyword','proof']),'1:1:none');
  await assert.rejects(cloud.controller(['timeout']),/REGISTERED_PHONE_CONTROLLER_GUARDED_TIMEOUT/);
  assert.equal(await cloud.controller(['tap-evidence','1','2','proof']),'0:0:none');
  assert.equal(await cloud.call(['ui-tree-once','proof'],false),'0:0:none');
  const ordinary=phoneHost(binding,{ordinaryActivity:true});
  for(const args of [['ui-tree-once','proof'],['snapshot-evidence','proof'],['tap','1','2'],['back'],['input-ime-observe']]){
    assert.match(await ordinary.controller(args),new RegExp(':'+context.adb_serial.replaceAll('.','\\.')+'$'));
  }
  for(const args of [['input-editor-observe'],['input-editor-insert'],['record-start','proof','10'],['private-message-send'],['tap-evidence','1','2','proof'],['text-input','word']]){
    assert.match(await ordinary.controller(args),/:none$/);
  }
  assert.equal(await cloud.controller(['input-ime-observe']),'0:0:none');
  binding.cleanup_deadline_ms=binding.deadline_ms;
  assert.equal(await ordinary.call(['input-ime-observe'],true,true),'0:0:none');
  assert.equal(await ordinary.call(['input-ime-observe'],false),'0:0:none');
  const expired=phoneHost({...binding,deadline_ms:Date.now()-1},{ordinaryActivity:true});
  await assert.rejects(expired.controller(['input-ime-observe']),/DEADLINE/);
  scope.policy_binding.epoch_fence.sha256='c'.repeat(64);
  fs.writeFileSync(definition,json(frozen));
  assert.equal(await phoneHost(binding,{ordinaryActivity:true}).controller(['ui-tree-once','proof']),'1:1:none');
  assert.equal(await phoneHost(binding,{ordinaryActivity:true}).controller(['input-ime-observe']),'0:0:none');
  scope.policy_binding.epoch_fence.sha256=context.adb_epoch.record_sha256;
  scope.policy_binding.policy_sha256='b'.repeat(64);
  fs.writeFileSync(definition,json(frozen));
  assert.equal(await phoneHost(binding,{ordinaryActivity:true}).controller(['ui-tree-once','proof']),'0:0:none');
  freezePolicy('usb');
  assert.equal(await phoneHost(binding,{ordinaryActivity:true}).controller(['ui-tree-once','proof']),'0:0:none');
});

test('设备预检关联当次 epoch 的 inventory 与实测硬件，不重复发 ADB',async t=>{
  const f=fixture(t);
  f.writeObservation({at:Date.now()-1000});
  let observationId, calls=0;
  const result=await evidence.withEpochPreflightObservation(f.binding,f.frozen,async()=>{
    calls++;
    observationId=f.writeObservation();
    return 'state=device';
  });
  assert.equal(calls,1);
  assert.equal(result.output,'state=device');
  assert.equal(result.route.adb_endpoint,f.endpoint);
  assert.equal(result.route.adb_serial,f.locator);
  assert.equal(result.route.hardware_serial,f.serial);
  assert.equal(result.route.epoch_id,f.epoch_id);
  assert.equal(result.route.epoch_observation.id,observationId);
  assert.match(result.route.epoch_observation.diagnostic_sha256,/^[a-f0-9]{64}$/);
});

test('不把旧 epoch、其它硬件/Task/locator、过期或篡改原件当成本次预检',async t=>{
  const f=fixture(t);
  f.writeObservation();
  await assert.rejects(evidence.withEpochPreflightObservation(f.binding,f.frozen,async()=>''),/PREFLIGHT_EPOCH/);
  for(const fields of [{observedSerial:'OTHER'},{observedLocator:'127.0.0.1:15556'},
    {observedTask:randomUUID()},{at:Date.now()-60000},{at:f.binding.deadline_ms+5000},{tampered:true},{substitutedStream:true}]){
    await assert.rejects(evidence.withEpochPreflightObservation(f.binding,f.frozen,async()=>{
      f.writeObservation(fields);
      return '';
    }),/PREFLIGHT_EPOCH/);
  }
  const foreign={...f.frozen,foundation_worker:{...f.frozen.foundation_worker,run_id:randomUUID()}};
  await assert.rejects(evidence.withEpochPreflightObservation(f.binding,foreign,async()=>{throw Error('unexpected device IO');}),/PREFLIGHT_EPOCH/);
});

test('合并成一条的预检必须恰有一份新 epoch，不能接受重复或过期观察',async t=>{
  const {binding,frozen,writeObservation}=fixture(t);
  const observe=perform=>evidence.withEpochPreflightObservation(binding,frozen,perform,{single:true});
  const accepted=await observe(async()=>{writeObservation();return 'state=device';});
  assert.equal(accepted.output,'state=device');
  await assert.rejects(observe(async()=>{writeObservation();writeObservation();return '';}),/PREFLIGHT_EPOCH/);
  binding.deadline_ms=Date.now()-100;
  await assert.rejects(observe(async()=>assert.fail('expired action ran a device command')),/PREFLIGHT_EPOCH/);
});

test('epoch 冷开工与工作期结束后可只读本机锁及中央占用，不生成授权、不调用 ADB',async t=>{
  const {binding}=fixture(t),context=binding.resource.context;
  const root=path.dirname(binding.run_directory),file=path.join(root,'calls');
  const controller=path.join(root,'phone-controller');
  const zero=path.join(root,'fixture-data');
  const credentials=path.join(root,'credentials');
  const centralOwner=randomUUID(),localOwner='registered-'+randomUUID();
  fs.writeFileSync(zero,'pinned',{mode:0o600});
  fs.writeFileSync(credentials,'BRAIN_INTERNAL_TOKEN=fixture',{mode:0o600});
  fs.writeFileSync(controller,`#!/bin/sh
[ "$#" -eq 3 ] && [ "$1" = "--profile" ] && [ "$2" = fixture ] && [ "$3" = "lock-status" ] && [ -z "$WFR_RUN_DIR" ] || exit 1
printf '%s\n' "$3" >> "${file}"
printf '%s\n' 'lock=held owner=${localOwner} age=2s stale=false'
`,{mode:0o700});
  Object.assign(context,{transport:'local',runtime_root:root,profile:'fixture',phone_controller:controller,
    phone_registry:zero,adb_host_config:zero,python:zero,credentials:{brain:credentials}});
  for(const key of ['phone_controller','phone_registry','adb_host_config','python']){
    context[key+'_sha256']=digest(fs.readFileSync(context[key]));
  }
  binding.cleanup_deadline_ms=Date.now()+60000;
  let reads=0;
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    assert.match(url,/\/device-locks$/);
    assert.equal(options.method,'GET');
    reads++;
    return {ok:true,json:async()=>({success:true,locks:[{device_name:context.serial,locked_by:centralOwner,lease_version:4,
      expires_at:new Date(Date.now()+10000).toISOString()}]})};
  });
  const definition=path.join(binding.run_directory,'run-definition.json');
  const runtimeRoot=evidence.runRoot(binding);
  t.after(()=>fs.rmSync(runtimeRoot,{recursive:true,force:true}));
  assert.throws(()=>phoneHost(binding),/run-definition/);
  const cold=await inspectLease(binding);
  assert.equal(cold.central_owner,centralOwner);
  assert.equal(cold.local_owner,localOwner);
  assert.ok(!fs.existsSync(definition));
  binding.deadline_ms=Date.now()-1000;
  fs.writeFileSync(definition,json({foundation_worker:{task_id:binding.task_id,run_id:binding.run_id}}),{mode:0o600});
  assert.equal((await inspectLease(binding)).central_owner,centralOwner);
  assert.equal(reads,2);
  assert.equal(fs.readFileSync(file,'utf8'),'lock-status\nlock-status\n');
  const readOnlyHost=phoneHost(binding,{leaseReadOnly:true});
  await assert.rejects(readOnlyHost.call(['foreground'],false,true),/LOCK_STATUS_SCOPE/);
  fs.writeFileSync(definition,json({foundation_worker:{task_id:randomUUID(),run_id:binding.run_id}}));
  await assert.rejects(inspectLease(binding),/EPOCH_IDENTITY/);
  fs.writeFileSync(definition,json({foundation_worker:{task_id:binding.task_id,run_id:binding.run_id}}));
  binding.cleanup_deadline_ms=Date.now()-1000;
  await assert.rejects(inspectLease(binding),/DEADLINE/);
});
