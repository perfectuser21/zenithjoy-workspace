import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createRuntime} from '../registered-activity/adapter.mjs';
import {invoke} from '../registered-activity/invoke.mjs';
import {readFact} from '../registered-activity/facts.mjs';

const digest=value=>createHash('sha256').update(value).digest('hex');
const key='inspect_forecast', adapter='registered-activity/adapter.mjs';
async function fixture(t) {
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'registered-activity-')));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const runId=randomUUID(),taskId=randomUUID(),cwd=path.join(root,runId,'bundle');
  fs.mkdirSync(cwd,{recursive:true,mode:0o700});
  const fixtureSource=`export function invokeCapability({kind,binding,args}){return {kind,args,device:binding.resource.context.device}};export function readFact({kind}){return {status:'available',source:'station',facts:{kind}}}`;
  fs.writeFileSync(path.join(cwd,'station.mjs'),fixtureSource);
  const configFile=path.join(root,'machine.json');
  const config={machine_id:'test',bindings:{station:{allowed_workflows:['weather'],context:{device:'station-a'}}}};
  fs.writeFileSync(configFile,JSON.stringify(config),{mode:0o600});
  const runtimeRoot=path.join(root,'kernel'),kernelDir=path.join(runtimeRoot,'scripts/commander-workflow');
  fs.mkdirSync(kernelDir,{recursive:true});
  fs.writeFileSync(path.join(kernelDir,'skill-adapter.mjs'),`export const registeredActivityProtocol=1;export function createRuntime({run,profile,ledger}){const result=(input)=>({runInput:run.input,input,session:Object.values(profile.skill_runtime.activities)[0].session_group,kinds:profile.skill_runtime.host_tools.kinds,ledger});return {executeActivity:(_,input)=>result(input),inspectActivity:(_,input)=>result(input),checkActivity:(_,r,{input})=>result(input),inspectActivityStop:(_,input)=>result(input)}}`);
  const activity={key,runtime:{entry:adapter,executor_kind:'agent'},acceptance:{document:{required_host_tools:['station_observe']}}};
  const sibling={key:'send_forecast',runtime:{entry:adapter,executor_kind:'agent'},acceptance:{document:{required_host_tools:['forecast_send']}}};
  const run={task_id:taskId,run_id:runId,deadline_ms:Date.now()+60000,contract:{workflow:'weather',activities:[activity,sibling]},input:{run_tag:runId,binding_key:'station',business:{city:'西安',private_note:'夜间测试'}}};
  const files=Object.fromEntries([adapter,'tools.txt','inspect/SKILL.md','send/SKILL.md','host.mjs','facts.mjs'].map(f=>[f,'a'.repeat(64)]));
  files['station.mjs']=digest(fixtureSource);
  const spec={skill:'inspect/SKILL.md',capability_kinds:['station_observe'],context_keys:['city'],handoff_keys:['local_time'],evidence_kinds:['station.read'],checker:{mode:'agent',evidence:{roots:['registered-evidence']}}};
  const profile={cwd,runtimeRoot,adapter,files,registered_activity:{binding_env_prefix:'FIXTURE',resource_scope:'weather',capabilities:{station_observe:'station.mjs',forecast_send:'station.mjs','station.read':'station.mjs'}},skill_runtime:{tools:'tools.txt',host_tools:{entry:'host.mjs',kinds:['station_observe','forecast_send']},activities:{[key]:spec,send_forecast:{...spec,skill:'send/SKILL.md',capability_kinds:['forecast_send'],evidence_kinds:[]}}}};
  const environment={FIXTURE_HOST_CONFIG:configFile,FIXTURE_HOST_CONFIG_SHA256:digest(JSON.stringify(config)),FIXTURE_MACHINE_ID:'test'};
  const options={profile,run,environment,ledger:{test:true},verifySource:async()=>{}};
  return {options,fixtureSource,activity,configFile};
}
test('任意登记流程按活动冻结授权、投影业务输入和前序交付，恢复保留同一身份',async t=>{
  const {options,activity}=await fixture(t);
  const runtime=await createRuntime(options);
  const input={...options.run.input,action_id:'clock',execution_attempt:1,local_time:'08:00',unrelated:'private'};
  const result=await runtime.executeActivity(activity,input,{});
  assert.deepEqual(result.kinds,['station_observe']);
  assert.deepEqual(result.input.business,{city:'西安'});
  assert.equal(result.input.local_time,'08:00');
  assert.equal(result.input.unrelated,undefined);
  assert.deepEqual(result.runInput.business,{city:'西安'});
  assert.equal(result.runInput.registered_binding_sha256,result.input.registered_binding_sha256);
  assert.equal(result.session,key);
  assert.equal(result.ledger,options.ledger);
  assert.deepEqual(await runtime.inspectActivity(activity,input,{}),result);
  assert.deepEqual(await runtime.checkActivity(activity,null,{input}),result);
  const identity={task_id:options.run.task_id,run_id:options.run.run_id,activity_key:key,action_id:'clock'};
  const request={activity_key:key,identity,context:result.input};
  const file=path.join(options.profile.cwd,'input.json');
  fs.writeFileSync(file,JSON.stringify(request));
  const call={cwd:options.profile.cwd,inputFile:file,actionName:'clock',args:['{}']};
  assert.equal((await invoke({...call,kind:'station_observe'})).result.device,'station-a');
  const entry=fileURLToPath(new URL('../registered-activity/invoke.mjs',import.meta.url));
  const output=execFileSync(process.execPath,[entry,'station_observe','clock','{}'],{cwd:call.cwd,
    env:{COMMANDER_ACTIVITY_INPUT_FILE:file,COMMANDER_ACTIVITY_KEY:key},encoding:'utf8'});
  assert.deepEqual(JSON.parse(output).result,{kind:'station_observe',args:['{}'],device:'station-a'});
  await assert.rejects(invoke({...call,kind:'forecast_send'}),/grant/);
  await assert.rejects(readFact({cwd:call.cwd,request:{...request,identity:{...identity,activity:key},operation:'forecast_send',args:{}}}),/grant/);
  fs.appendFileSync(path.join(call.cwd,'station.mjs'),'//drift');
  await assert.rejects(invoke({...call,kind:'station_observe'}),/drift/);
});
test('Actor 只读本轮冻结派单、期限、进度和授权设备双锁，并沿用同 Activity 事实授权',async t=>{
  const {options,activity}=await fixture(t),{profile,run}=options;
  const {cwd}=profile;
  for(const entry of ['run-facts.mjs','facts.mjs','binding.mjs']){
    const source=fs.readFileSync(new URL('../registered-activity/'+entry,import.meta.url));
    fs.writeFileSync(path.join(cwd,entry),source);
    profile.files[entry]=digest(source);
  }
  const source=`import './run-facts.mjs';
  export function readFact({binding,kind}) {
    if(kind==='brain.task')return {status:'available',source:'original dispatch',facts:{task_id:binding.task_id,run_id:binding.run_id,deadline_ms:binding.deadline_ms}};
    if(kind==='run.progress')return {status:'available',source:'run ledger',facts:{attempts:[{activity_key:'before',status:'completed'}]}};
    if(kind==='pg.rows')throw new Error('unapproved_provider_reached');
    return {status:'available',source:'device lock',facts:{serial:'assigned',profile:'assigned-profile',
      central_owner:binding.resource.context.test_central_owner??binding.task_id,
      central_version:4,expires_at:'2026-08-10T01:00:00Z',
      local_owner:'different-local-owner',expected_local_owner:'own',local:'lock=held owner=different-local-owner age=1'}};
  }`;
  fs.writeFileSync(path.join(cwd,'runtime-fact-fixture.mjs'),source);
  profile.files['runtime-fact-fixture.mjs']=digest(source);
  Object.assign(profile.registered_activity.capabilities,{
    run_read_fact:'run-facts.mjs','run.identity':'run-facts.mjs',
    'brain.task':'runtime-fact-fixture.mjs','run.progress':'runtime-fact-fixture.mjs',
    phone_lease:'runtime-fact-fixture.mjs','pg.rows':'runtime-fact-fixture.mjs'
  });
  activity.acceptance.document.required_host_tools.push('run_read_fact');
  profile.skill_runtime.host_tools.kinds.push('run_read_fact');
  const grant=profile.skill_runtime.activities[key];
  grant.capability_kinds.push('run_read_fact');
  grant.evidence_kinds.push('run.identity','brain.task','run.progress','phone_lease','pg.rows');
  profile.skill_runtime.activities.send_forecast.evidence_kinds.push('run.identity');
  fs.writeFileSync(path.join(path.dirname(cwd),'manifest.json'),JSON.stringify({profile,run}),{mode:0o600});
  const runtime=await createRuntime(options);
  const requestFor=async (target,override={})=>{
    const action_id='a'.repeat(64);
    const {input:context}=await runtime.executeActivity(target,{action_id},{});
    const identity={task_id:run.task_id,run_id:run.run_id,action_id,activity_key:target.key};
    const inputFile=path.join(cwd,target.key+'.json');
    fs.writeFileSync(inputFile,JSON.stringify({identity,context,activity_key:target.key,...override}));
    return {cwd,inputFile,expectedActivity:target.key,kind:'run_read_fact',actionName:'actor-fact'};
  };
  const request=await requestFor(activity);
  const actor=JSON.parse(fs.readFileSync(request.inputFile,'utf8'));
  const checkerIdentity={task_id:run.task_id,run_id:run.run_id,activity:activity.key};
  for(const operation of ['run.identity','brain.task','run.progress']){
    const checked=execFileSync(process.execPath,[path.join(cwd,'facts.mjs')],{cwd,encoding:'utf8',
      input:JSON.stringify({identity:checkerIdentity,context:actor.context,operation,args:{}})});
    assert.equal(JSON.parse(checked).status,'available',operation);
  }
  const call=kind=>invoke({...request,args:[kind]}).then(result=>result.result);
  const identity=await call('run.identity');
  assert.deepEqual(identity,{status:'available',source:'manifest.json',facts:{task_id:run.task_id,run_id:run.run_id,
    workflow:'weather',binding_key:'station',deadline_ms:run.deadline_ms}});
  const task=await call('brain.task');
  assert.deepEqual(task.facts,{task_id:run.task_id,run_id:run.run_id,deadline_ms:run.deadline_ms});
  assert.deepEqual((await call('run.progress')).facts.attempts,[{activity_key:'before',status:'completed'}]);
  const lock=(await call('phone_lease')).facts;
  assert.equal(lock.central_ownership,'own');
  assert.equal(lock.central_owner,run.task_id);
  assert.equal(lock.local_ownership,'foreign');
  assert.equal(lock.local_owner,undefined);
  assert.equal(lock.local,undefined);
  assert.equal(lock.serial,'assigned');
  assert.equal(lock.central_version,4);
  await assert.rejects(call('pg.rows'),/actor_fact_args/);
  await assert.rejects(invoke({...request,args:['brain.task','other-task']}),/actor_fact_args/);
  await assert.rejects(invoke({...request,args:['phone_lease','other-device']}),/actor_fact_args/);
  await assert.rejects(invoke({...await requestFor(run.contract.activities[1]),args:['run.identity']}),/capability_grant/);
  await assert.rejects(invoke({...await requestFor(activity,{identity:{task_id:randomUUID(),run_id:run.run_id,activity_key:key}}),args:['run.identity']}),/request_identity/);
  fs.appendFileSync(path.join(cwd,'runtime-fact-fixture.mjs'),'// drift');
  await assert.rejects(invoke({...await requestFor(activity),args:['brain.task']}),/capability_source_drift/);
});

for(const shared of [false,true])test('本轮设备记录与独立验收，工作流共享工具='+shared,async t=>{
  const {options}=await fixture(t),{profile,run,environment}=options;
  const {cwd}=profile;
  const slots=Object.values(profile.skill_runtime.activities);
  if(shared)profile.workflow_agent={resource_provider:'workflow-resources.mjs'};
  const keys=['preflight','collect_videos','scoring','fact_ungranted'];
  for(const entry of ['run-facts.mjs','facts.mjs','binding.mjs']){
    const original=fs.readFileSync(new URL('../registered-activity/'+entry,import.meta.url));
    fs.writeFileSync(path.join(cwd,entry),original);
    profile.files[entry]=digest(original);
  }
  const stub=`export function readFact({kind,args,binding,activityKey}) {
    if(kind!=='brain.device_lock'||Object.keys(args).length)throw Error('unexpected fact scope');
    const facts={device_name:'station-a',locked_by:activityKey==='collect_videos'?'foreign-raw-owner':binding.task_id,
      lease_version:'12',expires_at:'2026-12-06T12:00:00Z',task_id:binding.task_id,run_id:binding.run_id,expired:false};
    return {status:'available',source:'brain:device-locks',facts};
  }`;
  fs.writeFileSync(path.join(cwd,'central-fact.mjs'),stub);
  profile.files['central-fact.mjs']=digest(stub);
  Object.assign(profile.registered_activity.capabilities,{run_read_fact:'run-facts.mjs','brain.device_lock':'central-fact.mjs'});
  profile.skill_runtime.host_tools.kinds.push('run_read_fact');
  profile.skill_runtime.activities=Object.fromEntries(keys.map((key,index)=>[key,{
    ...slots[0],capability_kinds:index===2?['station_observe']:['run_read_fact'],
    evidence_kinds:index===3?[]:['brain.device_lock']
  }]));
  run.contract.activities=keys.map(key=>({key,acceptance:{document:{required_host_tools:profile.skill_runtime.activities[key].capability_kinds}},
    runtime:{entry:adapter,executor_kind:'agent'}}));
  const {freezeBinding}=await import('../registered-activity/binding.mjs');
  const context=freezeBinding({profile,run,environment});
  const {task_id,run_id}=run;
  const read=async (activity,args=['brain.device_lock'])=>{
    const inputFile=path.join(cwd,activity+'.json');
    fs.writeFileSync(inputFile,JSON.stringify({activity_key:activity,identity:{task_id,run_id,activity_key:activity},context}));
    return invoke({cwd,inputFile,kind:'run_read_fact',actionName:'central-read',args});
  };
  const preflight=(await read('preflight')).result;
  assert.equal(preflight.source,'brain:device-locks');
  assert.deepEqual(preflight.facts,{device_name:'station-a',locked_by:task_id,lease_version:'12',
    expires_at:'2026-12-06T12:00:00Z',task_id,run_id,expired:false,central_ownership:'own'});
  const collection=(await read('collect_videos')).result;
  assert.equal(collection.facts.central_ownership,'foreign');
  assert.equal(collection.facts.locked_by,undefined);
  assert.equal(collection.facts.run_id,run_id);
  assert.ok(!JSON.stringify(collection).includes('foreign-raw-owner'));
  const checker=await readFact({cwd,request:{identity:{task_id,run_id,activity:'collect_videos'},context,operation:'brain.device_lock',args:{}}});
  assert.equal(checker.facts.locked_by,'foreign-raw-owner');
  for(const key of ['scoring','fact_ungranted']){
    if(shared)assert.equal((await read(key)).result.facts.run_id,run_id);
    else await assert.rejects(read(key),/capability_grant/);
  }
  await assert.rejects(readFact({cwd,request:{identity:{task_id,run_id,activity:'fact_ungranted'},context,operation:'brain.device_lock',args:{}}}),/capability_grant/);
  await assert.rejects(read('preflight',['brain.device_lock','other-device']),/actor_fact_args/);
});

test('Actor 工具授权不能替代当前 Activity 的事实授权',async t=>{
  const {options,activity}=await fixture(t),{profile,run}=options;
  const source=fs.readFileSync(new URL('../registered-activity/run-facts.mjs',import.meta.url));
  for(const entry of ['run-facts.mjs','facts.mjs','binding.mjs']){
    const bytes=fs.readFileSync(new URL('../registered-activity/'+entry,import.meta.url));
    fs.writeFileSync(path.join(profile.cwd,entry),bytes);
  }
  profile.files['run-facts.mjs']=digest(source);
  Object.assign(profile.registered_activity.capabilities,{run_read_fact:'run-facts.mjs','brain.task':'station.mjs'});
  activity.acceptance.document.required_host_tools.push('run_read_fact');
  profile.skill_runtime.host_tools.kinds.push('run_read_fact');
  profile.skill_runtime.activities[key].capability_kinds.push('run_read_fact');
  const runtime=await createRuntime(options);
  const action_id='a'.repeat(64);
  const {input:context}=await runtime.executeActivity(activity,{action_id},{});
  const inputFile=path.join(profile.cwd,'input.json');
  const identity={task_id:run.task_id,run_id:run.run_id,activity_key:key,action_id};
  fs.writeFileSync(inputFile,JSON.stringify({identity,context,activity_key:key}));
  await assert.rejects(invoke({cwd:profile.cwd,inputFile,kind:'run_read_fact',actionName:'task',args:['brain.task']}),/capability_grant/);
});

test('资源授权、方法类型与机器配置漂移均在调用工具前拒绝',async t=>{
  const {options,configFile}=await fixture(t);
  const original=options.profile.registered_activity.resource_scope;
  options.profile.registered_activity.resource_scope='other';
  await assert.rejects(createRuntime(options),/scope/);
  options.profile.registered_activity.resource_scope=original;
  options.run.contract.activities[0].runtime.executor_kind='code';
  await assert.rejects(createRuntime(options),/agent/);
  options.run.contract.activities[0].runtime.executor_kind='agent';
  await createRuntime(options);
  fs.appendFileSync(configFile,' ');
  await assert.rejects(createRuntime(options),/drift/);
});
test('同一会话只共享同样的工具权限、可见输入和交付，隔离模式要求内核明示支持',async t=>{
  const {options}=await fixture(t);
  const [first,second]=Object.values(options.profile.skill_runtime.activities);
  first.session_group='shared';
  second.session_group='shared';
  await assert.rejects(createRuntime(options),/session_scope/);
  second.session_group='different';
  const root=path.join(options.profile.runtimeRoot,'older');
  fs.mkdirSync(path.join(root,'scripts/commander-workflow'),{recursive:true});
  fs.writeFileSync(path.join(root,'scripts/commander-workflow/skill-adapter.mjs'),'export function createRuntime(){throw Error("unexpected_dispatch")}');
  options.profile.runtimeRoot=root;
  await assert.rejects(createRuntime(options),/kernel_protocol_required/);
  assert.equal(fs.existsSync(path.join(path.dirname(options.profile.cwd),'registered-activity-binding.json')),false);
});
test('读验进程无机器环境也能复查已冻结的资源，换任务或改配置立即拒绝',async t=>{
  const {options,activity,configFile}=await fixture(t);
  const runtime=await createRuntime(options);
  const result=await runtime.executeActivity(activity,{},{}),identity={task_id:options.run.task_id,run_id:options.run.run_id,activity:key};
  const request={identity,context:result.input,activity_contract:activity,operation:'station.read',args:{}};
  assert.deepEqual(await readFact({cwd:options.profile.cwd,request}),{status:'available',source:'station',facts:{kind:'station.read'}});
  await assert.rejects(readFact({cwd:options.profile.cwd,request:{...request,identity:{...identity,run_id:randomUUID()}}}),/request_identity/);
  await assert.rejects(readFact({cwd:options.profile.cwd,request:{...request,context:{...result.input,registered_binding_sha256:'0'.repeat(64)}}}),/run_binding_drift/);
  fs.appendFileSync(configFile,' ');
  await assert.rejects(readFact({cwd:options.profile.cwd,request}),/resource_drift/);
});
test('拒绝执行与冻结验收合同不一致的额外授权，核验动作自身的 Activity 身份',async t=>{
  const {options,activity}=await fixture(t);
  const spec=options.profile.skill_runtime.activities[key];
  spec.capability_kinds.push('forecast_send');
  await assert.rejects(createRuntime(options),/capability_grant/);
  spec.capability_kinds.pop();
  const runtime=await createRuntime(options);
  const {input}=await runtime.executeActivity(activity,{},{}),cwd=options.profile.cwd;
  const request={context:input,identity:{task_id:options.run.task_id,run_id:options.run.run_id,activity:'send_forecast'},
    activity_contract:activity,operation:'station.read',args:{}};
  await assert.rejects(readFact({cwd,request}),/activity_identity/);
});
test('已装 Commander 内核按已注册的工具约束接纳 Activity', {skip:!process.env.REGISTERED_TEST_KERNEL_ROOT},async t=>{
  const {options,activity}=await fixture(t),{profile}=options;
  profile.runtimeRoot=fs.realpathSync(process.env.REGISTERED_TEST_KERNEL_ROOT);
  const scripts=path.join(profile.runtimeRoot,'scripts/commander-workflow');
  const {contractCriterionValues}=await import(path.join(scripts,'checker-agent-protocol.mjs'));
  const {digest:contractDigest}=await import(path.join(profile.runtimeRoot,'src/orchestrator/commander-decision.js'));
  const codex=fs.realpathSync(process.env.REGISTERED_TEST_CODEX_BIN);
  profile.skill_runtime.control_dir='control';
  profile.codex_auth={mode:'chatgpt-only',home:profile.cwd};
  profile.skill_runtime.codex={command:codex,command_sha256:digest(fs.readFileSync(codex))};
  const document={required_host_tools:['station_observe'],inputs:['已登记的站点'],outputs:['本轮观测结果']};
  activity.acceptance={document,source:{repo:'site/ops',path:'workflow.yaml',activity_ref:'weather.'+key,contract_digest:contractDigest(document)},
    criteria:contractCriterionValues(document).map((criterion,i)=>({id:'check'+i,...criterion}))};
  profile.skill_runtime.activities[key].checker.phase_policy='completion_with_inputs';
  const runtime=await createRuntime(options);
  assert.deepEqual(await runtime.checkActivity(activity,null,{phase:'start',input:options.run.input}),
    {verdict:'pass',reason:'input_criteria_checked_at_completion'});
});
test('冻结资源选择的公开身份字段并直接指明当前受管回执相对路径',async t=>{
  const {options,activity}=await fixture(t);
  options.profile.registered_activity.resource_identity_fields={selected_device:['unbound','device']};
  options.profile.skill_runtime.control_dir='control';
  const runtime=await createRuntime(options);
  const {input}=await runtime.executeActivity(activity,{action_id:'clock'},{});
  assert.equal(input.host_receipt_dir,'control/'+options.run.run_id+'/actions/clock/host-tools');
  const file=path.join(options.profile.cwd,input.resource_identity_ref);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)),{selected_device:'station-a'});
  const {loadCapability,readResourceAssignment}=await import('../registered-activity/binding.mjs');
  const request={cwd:options.profile.cwd,identity:{task_id:options.run.task_id,run_id:options.run.run_id,activity:key},
    activityKey:key,kind:'station.read',context:input,role:'facts'};
  const {binding}=await loadCapability(request);
  const fields=options.profile.registered_activity.resource_identity_fields;
  const proof=readResourceAssignment(request.cwd,binding,fields);
  assert.equal(proof.machine_id,'test');
  assert.equal(proof.binding_key,'station');
  assert.equal(proof.registered_binding_sha256,input.registered_binding_sha256);
  assert.equal(proof.resource_sha256,digest(fs.readFileSync(file)));
  assert.equal(proof.resource_identity_ref,input.resource_identity_ref);
  assert.deepEqual(proof.resource,{selected_device:'station-a'});
  fs.writeFileSync(file,'{}');
  assert.throws(()=>readResourceAssignment(request.cwd,binding,fields),/resource_identity_drift/);
  await assert.rejects(createRuntime(options),/binding_conflict/);
});
test('本轮身份事实只来自原 manifest，按当前 Activity 字段范围交付',async t=>{
  const {options,activity}=await fixture(t);
  const {readFact:readRun}=await import('../registered-activity/run-facts.mjs');
  const binding={run_directory:path.dirname(options.profile.cwd),run_id:options.run.run_id,task_id:options.run.task_id,kernel_run:options.run};
  const manifest=path.join(binding.run_directory,'manifest.json');
  fs.writeFileSync(manifest,JSON.stringify({profile:options.profile,run:options.run}),{mode:0o600});
  const call={cwd:options.profile.cwd,kind:'run.identity',args:{},activityKey:activity.key,binding};
  const response=await readRun(call);
  assert.deepEqual(response.facts.business,{city:'西安'});
  assert.equal(response.facts.workflow,'weather');
  assert.equal(response.facts.deadline_ms,options.run.deadline_ms);
  assert.equal(response.facts.binding_key,'station');
  await assert.rejects(readRun({...call,args:{task_id:'elsewhere'}}),/fact_scope/);
});
test('宿主回执索引核对本轮动作绑定和终态原始输出，不接收跨 Activity 指定路径',async t=>{
  const {options,activity}=await fixture(t),{profile,run}=options;
  const {readFact:readRun,readOwnedToolOutput}=await import('../registered-activity/run-facts.mjs');
  profile.skill_runtime.control_dir='control';
  const binding={run_directory:path.dirname(profile.cwd),kernel_run:run,task_id:run.task_id,run_id:run.run_id};
  fs.writeFileSync(path.join(binding.run_directory,'manifest.json'),JSON.stringify({profile,run}),{mode:0o600});
  const actionId='b'.repeat(64),action=path.join(profile.cwd,'control',run.run_id,'actions',actionId);
  const root=path.join(action,'host-tools');fs.mkdirSync(root,{recursive:true,mode:0o700});
  const inputFile=path.join(action,'activity-input.json'),identity={task_id:run.task_id,run_id:run.run_id,action_id:actionId,activity_key:key};
  const input=JSON.stringify({identity,activity_key:key});fs.writeFileSync(inputFile,input,{mode:0o600});
  const cfg={activity_key:key,input_file:inputFile,input_sha256:digest(input),identity,directory:root,cwd:profile.cwd,kinds:['station_observe']};
  fs.writeFileSync(path.join(action,'host-tools-binding.json'),JSON.stringify(cfg),{mode:0o600});
  const raw=JSON.stringify({result:{sample:'result'},registered_tool:{kind:'station_observe',action_name:'sample',activity_key:key}});
  const receipt=path.join(root,'sample.json');
  fs.writeFileSync(receipt+'.stdout',raw,{mode:0o600});
  fs.writeFileSync(receipt,JSON.stringify({state:'terminal',binding_sha256:digest(JSON.stringify(cfg)),response:{evidence_ref:receipt,stdout_sha256:digest(raw),exit_code:0}}),{mode:0o600});
  const call={cwd:profile.cwd,kind:'host.receipts',args:{},activityKey:activity.key,binding};
  const {facts}=await readRun(call);
  assert.deepEqual(facts.receipts.map(row=>[row.kind,row.action_name,row.exit_code,row.path]),[['station_observe','sample',0,path.relative(profile.cwd,receipt)]]);
  assert.deepEqual((await readRun({...call,activityKey:'send_forecast'})).facts.receipts,[]);
  assert.equal(typeof readOwnedToolOutput,'function');
  const source={...call,identity,actionName:'sample',kind:'station_observe'};
  assert.deepEqual(readOwnedToolOutput(source).result,{sample:'result'});
  assert.throws(()=>readOwnedToolOutput({...source,kind:'other'}),/fact_receipt_kind/);
  assert.throws(()=>readOwnedToolOutput({...source,activityKey:'send_forecast'}),/fact_scope|fact_receipt_scope/);
  assert.throws(()=>readOwnedToolOutput({...source,actionName:'../sample'}),/fact_receipt_scope/);
  fs.appendFileSync(receipt+'.stdout',' ');
  assert.throws(()=>readOwnedToolOutput(source),/fact_receipt_drift/);
  await assert.rejects(readRun(call),/fact_receipt_drift/);
});

test('交接仅用同动作归档的业务原件，原 Checker 实例仍用于结束验收和恢复',async t=>{
  const {options,activity}=await fixture(t),{profile,run}=options;
  const {cwd,runtimeRoot}=profile;
  profile.skill_runtime.control_dir='control';
  run.definition_sha256='1'.repeat(64);
  const delivery={schema:{type:'object'}};
  activity.acceptance.document.delivery=delivery;
  // 该替身刻意执行生产 consumeCheck 的对象身份与结果摘要约束。
  fs.writeFileSync(path.join(runtimeRoot,'scripts/commander-workflow/skill-adapter.mjs'),`
import fs from 'node:fs';
import path from 'node:path';
export const registeredActivityProtocol=1;
export function createRuntime({profile}){
 let raw, snapshot;
 const native=()=>{raw=JSON.parse(fs.readFileSync(path.join(profile.cwd,'kernel-result.json'),'utf8'));snapshot=JSON.stringify(raw);return raw;};
 return {
  executeActivity:async()=>native(),
  inspectActivity:async(_a,_input,{identity})=>({state:'completed',identity,execution_stopped:true,result:native()}),
  checkActivity:async(_a,result,{phase})=>{
   if(phase==='end'&&(result!==raw||JSON.stringify(result)!==snapshot))throw Error('checker_admission_unbound');
   return {verdict:'pass'};
  }
 };
}`);
  const packageSrc=path.join(runtimeRoot,'src/orchestrator');
  fs.mkdirSync(packageSrc,{recursive:true});
  fs.writeFileSync(path.join(packageSrc,'commander-decision.js'),`
import {createHash} from 'node:crypto';
const canonical=(_key,value)=>value!==null&&typeof value==='object'&&!Array.isArray(value)?
  Object.fromEntries(Object.keys(value).sort().map(key=>[key,value[key]])):value;
export const digest=value=>createHash('sha256').update(JSON.stringify(value,canonical)).digest('hex');
`);
  const {digest:canonicalDigest}=await import(path.join(packageSrc,'commander-decision.js'));
  const actionId='a'.repeat(64);
  const identity={task_id:run.task_id,run_id:run.run_id,activity_key:key,definition_sha256:run.definition_sha256,
    action_id:actionId,input_sha256:'2'.repeat(64)};
  const dir=path.join(cwd,'control',run.run_id,'actions',actionId);
  fs.mkdirSync(path.join(dir,'handoff'),{recursive:true,mode:0o700});
  const sourceEvidence={run:{identity:'registered-evidence/run/identity.json'}};
  const write=(file,value)=>fs.writeFileSync(file,JSON.stringify(value),{mode:0o600});
  function deliver(outputs,verified,{manifestIdentity=identity,archiveDigest,proposalEvidence=sourceEvidence}={}){
    write(path.join(dir,'proposal.json'),{outputs,evidence:proposalEvidence});
    fs.chmodSync(path.join(dir,'proposal.json'),0o644);
    write(path.join(dir,'handoff/manifest.json'),{
      format:'activity-handoff/v1',identity:manifestIdentity,
      binding_sha256:archiveDigest??canonicalDigest({identity,delivery,payload:{outputs,evidence:proposalEvidence}}),
      outputs,evidence:{run:{identity:{source:sourceEvidence.run.identity}}}
    });
    write(path.join(cwd,'kernel-result.json'),{schema_version:1,status:'completed',run_tag:run.run_id,outputs:verified,
      evidence:[],metrics:{},execution_stopped:true});
  }
  const runtime=await createRuntime(options);
  const input={action_id:actionId,run_tag:run.run_id};
  const runNative=()=>runtime.executeActivity(activity,input,{identity});
  const verify=result=>runtime.checkActivity(activity,result,{phase:'end',input});
  const business={Account:{logged_in:true},Device:{online:true},Run:{status:'ready'}};
  deliver(business,{outputs:business,evidence:sourceEvidence});
  const result=await runNative();
  assert.deepEqual(result.outputs,business);
  assert.equal((await verify(result)).verdict,'pass');
  assert.equal((await runtime.checkActivity(activity,null,{phase:'start',input})).verdict,'pass');
  const recovered=await runtime.inspectActivity(activity,input,{identity});
  assert.deepEqual(recovered.result.outputs,business);
  assert.equal((await verify(recovered.result)).verdict,'pass');
  const named={outputs:{state:'business field'},evidence:{number:2}};
  for(const value of [business,named]){
    deliver(value,value);
    const flat=await runNative();
    assert.deepEqual(flat.outputs,value);
    assert.equal((await verify(flat)).verdict,'pass');
  }
  for(const forged of [{...business,Device:{online:false}},
    {outputs:business,evidence:{}},{outputs:business,evidence:sourceEvidence,extra:true},
    {outputs:{outputs:business,evidence:sourceEvidence},evidence:sourceEvidence}]){
    deliver(business,forged);
    await assert.rejects(runNative,/handoff_.*mismatch/);
  }
  for(const manifestIdentity of [{...identity,task_id:randomUUID()},
    {...identity,run_id:randomUUID()},{...identity,action_id:'b'.repeat(64)}]){
    deliver(business,business,{manifestIdentity});
    await assert.rejects(runNative,/handoff_identity/);
  }
  deliver(business,business,{archiveDigest:'0'.repeat(64)});
  await assert.rejects(runNative,/handoff_archive/);
  deliver(business,business);
  const changed=await runNative();
  changed.outputs.Device.online=false;
  await assert.rejects(verify(changed),/handoff_.*drift/);
  deliver(business,business);
  const detached=structuredClone(await runNative());
  await assert.rejects(verify(detached),/handoff_.*unbound/);
});

test('视觉和原单工具读取与通用工具连接一致的有效工具清单',async()=>{
  const {activityToolKinds}=await import('../registered-activity/binding.mjs');
  const slot={capability_kinds:['record_read']};
  const profile={skill_runtime:{activities:{collect:slot},host_tools:{kinds:['record_read','visual_observe']}}};
  assert.deepEqual(activityToolKinds(profile,'collect'),['record_read']);
  profile.workflow_agent={resource_provider:'provider'};
  assert.deepEqual(activityToolKinds(profile,'collect'),['record_read','visual_observe']);
  assert.deepEqual(activityToolKinds(profile,'missing'),[]);
});
