import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {readTaskFacts} from '../registered-activity/task-facts.mjs';

function fixture(t) {
  const taskId=randomUUID(),runId=randomUUID(),tenant=randomUUID(),machine='weather-station',workflow='forecast';
  const run={task_id:taskId,run_id:runId,deadline_ms:Date.now()+120000,runtime_revision:'b'.repeat(64),
    definition_sha256:'c'.repeat(64),contract:{workflow,activities:[{key:'cleanup',runtime:{phase:'work'}},{key:'put_away',runtime:{phase:'finalize'}}]},input:{run_tag:runId,binding_key:'station',business:{private_note:'内部说明'}}};
  const definition={workflow_id:randomUUID(),workflow_definition_version_id:randomUUID(),attempt_key:taskId+':1',
    release_id:randomUUID(),observation_id:randomUUID(),runtime_snapshot_sha256:'a'.repeat(64)};
  const {runtime_snapshot_sha256,...ids}=definition;
  const source={id:randomUUID(),source_kind:'internal',run_id:runId,...ids,payload:{runtime_snapshot_sha256}};
  const task={id:taskId,status:'in_progress',task_type:'workflow_dispatch',claimed_by:'foundation:'+machine,tenant_id:tenant,
    created_at:'2026-01-10T02:00:00Z',started_at:'2026-01-10T02:00:03Z',
    payload:{commander_protocol:'commander-foundation-v1',workflow_key:workflow,foundation_request:{machine_id:machine}},
    result:{foundation_runner:{task_id:taskId,run_id:runId,machine_id:machine,run:structuredClone(run),
      definition,release:{id:definition.release_id,target:machine+'/'+workflow,environment:'production'}}}};
  const binding={task_id:taskId,run_id:runId,machine_id:machine,workflow,binding_key:'station',kernel_run:run,
    deadline_ms:run.deadline_ms,resource:{context:{tenant_id:tenant}}};
  const calls=[];
  const read=async route=>{
    calls.push(route);
    if(route==='/tasks/'+taskId)return {task};
    if(route==='/runs/'+runId+'/definition')return {binding:source};
    assert.fail('访问了本轮以外的地址');
  };
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'dispatch-fact-')));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const cwd=path.join(dir,'bundle');fs.mkdirSync(cwd);
  binding.run_directory=dir;
  const profile={cwd,skill_runtime:{activities:{cleanup:{context_keys:[]},put_away:{context_keys:[]}}}};
  const save=()=>fs.writeFileSync(path.join(dir,'manifest.json'),JSON.stringify({run,profile}),{mode:0o600});
  save();
  const request={kind:'brain.task',args:{},binding,activityKey:'cleanup',cwd};
  return {task,run,source,binding,calls,read,request,save};
}
test('受限原始派单仅返回当前工作者所领且按冻结版本绑定的任务事实',async t=>{
  const {calls,read,request,task,run,source}=fixture(t);
  const {status,source:description,facts}=await readTaskFacts(request,read);
  assert.equal(status,'available');
  assert.match(description,/brain/);
  assert.deepEqual(calls.sort(),['/runs/'+run.run_id+'/definition','/tasks/'+task.id]);
  assert.equal(facts.task_id,task.id);
  assert.equal(facts.tenant_id,task.tenant_id);
  assert.equal(facts.run_id,run.run_id);
  assert.equal(facts.release_id,source.release_id);
  assert.equal(facts.deadline_ms,run.deadline_ms);
  assert.equal(facts.binding_key,'station');
  assert.equal(facts.started_at,task.started_at);
  assert.equal(JSON.stringify(facts).includes('private_note'),false);
});
const errors={
  research:({task})=>{task.task_type='research';},
  owner:({task})=>{task.claimed_by='interactive-research';},
  machine:({binding})=>{binding.machine_id='other';},
  tenant:({binding})=>{binding.resource.context.tenant_id=randomUUID();},
  task:({task})=>{task.id=randomUUID();},
  run:({source})=>{source.run_id=randomUUID();},
  release:({source})=>{source.release_id=randomUUID();},
  expired:({run})=>{run.deadline_ms=Date.now()-1;},
  snapshot:({source})=>{source.payload.runtime_snapshot_sha256='e'.repeat(64);},
  input:({task})=>{task.result.foundation_runner.run.input.binding_key='other';},
  submitted_resource:({task})=>{task.payload.workflow_input={binding_key:'wrong'};},
  fields:({request})=>{request.args={task_id:randomUUID(),fields:['result']};},
};
for(const [name,change] of Object.entries(errors))test('拒绝不符的派单事实 '+name,async t=>{
  const f=fixture(t);
  change(f);
  await assert.rejects(readTaskFacts(f.request,f.read));
  if(name==='fields')assert.equal(f.calls.length,0);
});

test('冻结为收尾的 Activity 可在工作期限结束后读原派单',async t=>{
  const f=fixture(t);
  f.run.deadline_ms=Date.now()-1000;
  f.run.cleanup_deadline_ms=Date.now()+60000;
  f.task.result.foundation_runner.run=structuredClone(f.run);
  f.save();
  await assert.rejects(readTaskFacts(f.request,f.read),/AUTHORITY/);
  const response=await readTaskFacts({...f.request,activityKey:'put_away'},f.read);
  assert.equal(response.facts.cleanup_deadline_ms,f.run.cleanup_deadline_ms);
});

test('旧读取名只交付原合同请求且当前 Activity 可见的字段；缺字段保留缺失',async t=>{
  const f=fixture(t),run=f.run;
  const directory=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'registered-checker-')));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const cwd=path.join(directory,'bundle'),args={resource:'task',fields:['id','created_at',
    'result.foundation_runner.run.input.business.scope.video_ids','result.foundation_runner.run.input.business.scope.source_run']};
  fs.mkdirSync(cwd);
  run.input.business.scope={video_ids:['目标'],private_sibling:'禁止多交付'};
  f.task.result.foundation_runner.run=structuredClone(run);
  f.binding.run_directory=directory;
  const profile={cwd,registered_activity:{task_field_grants:{cleanup:args.fields}},skill_runtime:{activities:{cleanup:{context_keys:['scope']}}}};
  fs.writeFileSync(path.join(directory,'manifest.json'),JSON.stringify({run,profile}),{mode:0o600});
  const request={...f.request,cwd,args,kind:'brain.get'};
  assert.deepEqual((await readTaskFacts(request,f.read)).facts,{id:f.task.id,created_at:f.task.created_at,
    result:{foundation_runner:{run:{input:{business:{scope:{video_ids:['目标']}}}}}}});
  for(const bad of [{resource:'task',fields:['result']},{resource:'device_lock',fields:['id']},
    {resource:'task',fields:['result.foundation_runner.run.input.business.scope.private_sibling']},
    {resource:'task',fields:['result.foundation_runner.run.input.business.private_note']},{...args,task_id:randomUUID()}]){
    await assert.rejects(readTaskFacts({...request,args:bad},f.read),/fact_scope/);
  }
});
