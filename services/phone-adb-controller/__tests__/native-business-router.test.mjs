import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,realpathSync,rmSync,chmodSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {resolveNativeBusinessScope, readNativeBusinessScope} from '../native-business-router.mjs';

const workflows=['douyin_video_discovery','douyin_video_processing','douyin_comment_scoring','douyin_lead_outreach'];
function fixture(t,workflow=workflows[2]) {
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'business-router-')));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const principal={task_id:randomUUID(),run_id:randomUUID(),tenant_id:randomUUID(),machine_id:'fixture-host'};
  const original={binding_key:'fixture',business:{scope:{sample:'frozen-original'}}}, input={...structuredClone(original),run_tag:principal.run_id};
  const identity={task_id:principal.task_id,run_id:principal.run_id},deadline_ms=Date.now()+20000,cleanup_deadline_ms=deadline_ms+1000;
  const task={id:principal.task_id,status:'in_progress',claimed_by:'foundation:fixture-host',payload:{source:'notion_foundation',requires_native_agent:true,
    tenant_id:principal.tenant_id,workflow_key:workflow,workflow_input:original,foundation_request:{machine_id:'fixture-host'}},
    result:{foundation_runner:{...identity,execution_mode:'native-parent',machine_id:'fixture-host',deadline_ms,cleanup_deadline_ms,input,
      run:{...identity,input:structuredClone(input),deadline_ms,cleanup_deadline_ms,contract:{workflow}}}}};
  const resource={allowed_workflows:workflows,context:{company_id:randomUUID(),tenant_id:principal.tenant_id},producers:{sample:{version:1}}};
  const file=join(dir,'host.json'), bytes=JSON.stringify({machine_id:principal.machine_id,bindings:{fixture:resource}});
  writeFileSync(file,bytes,{mode:0o600});
  const env={LEADGEN_HOST_CONFIG:file,LEADGEN_HOST_CONFIG_SHA256:createHash('sha256').update(bytes).digest('hex')};
  return {env,task,principal,resource};
}
test('所有 Workflow 按 Brain 原单与固定宿主资源选择业务授权',t=>{
  for(const workflow of workflows){
    const {env,task,principal,resource}=fixture(t,workflow);
    const result=resolveNativeBusinessScope(task,principal,env);
    assert.equal(result.workflow,workflow);
    assert.deepEqual(result.input,task.result.foundation_runner.input);
    assert.deepEqual(result.business,task.payload.workflow_input.business);
    assert.deepEqual(result.resource,resource);
    assert.equal(result.deadline,task.result.foundation_runner.deadline_ms);
  }
});
test('非原租户、运行、任务、启动模式、租约或输入均不取得私有资源',t=>{
  const {env,principal,task}=fixture(t);
  for(const change of [
    x=>x.payload.tenant_id=randomUUID(),x=>x.status='blocked',x=>x.claimed_by='foundation:other',x=>x.payload.foundation_request.machine_id='other',
    x=>x.result.foundation_runner.run.run_id=randomUUID(),x=>x.result.foundation_runner.execution_mode='legacy',
    x=>x.id=randomUUID(),x=>x.result.foundation_runner.task_id=randomUUID(),
    x=>x.result.foundation_runner.run.task_id=randomUUID(),x=>x.result.foundation_runner.run.input.run_tag=randomUUID(),
    x=>x.result.foundation_runner.run.deadline_ms++,x=>x.payload.workflow_input.business={foreign:true},
    x=>x.result.foundation_runner.run.input.business={changed:true},x=>x.payload.workflow_key='unrelated',
  ]){
    const wrong=structuredClone(task); change(wrong);
    assert.throws(()=>resolveNativeBusinessScope(wrong,principal,env));
  }
  assert.throws(()=>resolveNativeBusinessScope(task,principal,{...env,LEADGEN_HOST_CONFIG_SHA256:'0'.repeat(64)}));
  chmodSync(env.LEADGEN_HOST_CONFIG,0o644);
  assert.throws(()=>resolveNativeBusinessScope(task,principal,env));
});
test('Brain 读取拒绝非回环明文和 URL 凭据',async t=>{
  const {env,principal}=fixture(t);
  for(const BRAIN_URL of ['http://example.invalid','http://user:pass@127.0.0.1']){
    await assert.rejects(readNativeBusinessScope(principal,{...env,BRAIN_URL}));
  }
});

test('宿主文件固定摘要正确仍须核对本机、业务授权和租户',t=>{
  const {env,task,principal,resource}=fixture(t);
  for(const host of [
    {machine_id:'other',bindings:{fixture:resource}},
    {machine_id:principal.machine_id,bindings:{other:resource}},
    {machine_id:principal.machine_id,bindings:{fixture:{...resource,allowed_workflows:[workflows[0]]}}},
    {machine_id:principal.machine_id,bindings:{fixture:{...resource,context:{...resource.context,tenant_id:randomUUID()}}}}
  ]){
    const bytes=JSON.stringify(host);
    writeFileSync(env.LEADGEN_HOST_CONFIG,bytes);
    assert.throws(()=>resolveNativeBusinessScope(task,principal,{...env,
      LEADGEN_HOST_CONFIG_SHA256:createHash('sha256').update(bytes).digest('hex')}),/BUSINESS_RESOURCE_/);
  }
});
test('通用观测按原单受管设备绑定工作，可用于其他登记的 Skill',t=>{
  const workflow='inventory_check';
  const {env,task,principal,resource}=fixture(t,workflow);
  assert.throws(()=>resolveNativeBusinessScope(task,principal,env,{deviceCapture:true}));
  resource.allowed_workflows=[workflow];
  const bytes=JSON.stringify({machine_id:principal.machine_id,bindings:{fixture:resource}});
  writeFileSync(env.LEADGEN_HOST_CONFIG,bytes);
  const pinned={...env,LEADGEN_HOST_CONFIG_SHA256:createHash('sha256').update(bytes).digest('hex')};
  assert.equal(resolveNativeBusinessScope(task,principal,pinned,{deviceCapture:true}).workflow,workflow);
  assert.equal(resolveNativeBusinessScope(task,principal,pinned).workflow,workflow);
});

test('102 通用只读仍核冻结原单和机器的租户资源',t=>{
  const workflow=workflows[1];
  const {env,task,principal,resource}=fixture(t,workflow);
  resource.allowed_workflows=[workflow];
  const bytes=JSON.stringify({machine_id:principal.machine_id,bindings:{fixture:resource}});
  writeFileSync(env.LEADGEN_HOST_CONFIG,bytes);
  const pinned={...env,LEADGEN_HOST_CONFIG_SHA256:createHash('sha256').update(bytes).digest('hex')};
  assert.deepEqual(resolveNativeBusinessScope(task,principal,pinned).resource,resource);
  const mode={managedRecordRead:true};
  assert.deepEqual(resolveNativeBusinessScope(task,principal,pinned,mode).resource,resource);
  assert.throws(()=>resolveNativeBusinessScope(task,principal,env,mode),/BUSINESS_RESOURCE_CHANGED/);
  assert.throws(()=>resolveNativeBusinessScope(task,{...principal,tenant_id:randomUUID()},pinned,mode),/BUSINESS_TASK_BINDING/);
  const changed=structuredClone(task);
  changed.result.foundation_runner.run.input.business={wrong:true};
  assert.throws(()=>resolveNativeBusinessScope(changed,principal,pinned,mode),/BUSINESS_TASK_BINDING/);
});

test('其他冻结 Workflow 无须声明收尾时限即可使用通用只读，但不得伪造收尾时限',t=>{
  const workflow='inventory_check';
  const {env,task,principal,resource}=fixture(t,workflow);
  const job=task.result.foundation_runner;
  delete job.cleanup_deadline_ms;
  delete job.run.cleanup_deadline_ms;
  resource.allowed_workflows=[workflow];
  const bytes=JSON.stringify({machine_id:principal.machine_id,bindings:{fixture:resource}});
  writeFileSync(env.LEADGEN_HOST_CONFIG,bytes);
  const pinned={...env,LEADGEN_HOST_CONFIG_SHA256:createHash('sha256').update(bytes).digest('hex')};
  const mode={managedRecordRead:true};
  const bound=resolveNativeBusinessScope(task,principal,pinned,mode);
  assert.equal(bound.deadline,job.deadline_ms);
  assert.equal(bound.cleanup_deadline_ms,job.deadline_ms);
  job.run.cleanup_deadline_ms=job.deadline_ms+1000;
  assert.throws(()=>resolveNativeBusinessScope(task,principal,pinned,mode),/BUSINESS_DEADLINE_BINDING/);
});

test('公司快照使用独立、固定的通用 Workflow 范围', t => {
  for (const workflow of ['inventory_review','translation_review']) {
    const {env,task,principal,resource}=fixture(t,workflow);
    resource.allowed_workflows=[workflow];
    resource.native_company_snapshots={[workflow]:{fields:['wiki.products']}};
    const bytes=JSON.stringify({machine_id:principal.machine_id,bindings:{fixture:resource}});
    writeFileSync(env.LEADGEN_HOST_CONFIG,bytes);
    const pinned={...env,LEADGEN_HOST_CONFIG_SHA256:createHash('sha256').update(bytes).digest('hex')};
    const mode={managedCompanySnapshot:true};
    assert.deepEqual(resolveNativeBusinessScope(task,principal,pinned,mode).resource,resource);
    assert.throws(()=>resolveNativeBusinessScope(task,{...principal,tenant_id:randomUUID()},pinned,mode),/BUSINESS_TASK_BINDING/);
  }
});

test('纯 Skill 判定只从 Brain 已准备运行读取，不能从模型输入声明', t => {
  const {env,task,principal} = fixture(t);
  task.payload.completion_mode='skill-deliveries-v1';
  assert.equal(resolveNativeBusinessScope(task,principal,env).skillOnly, undefined);
  task.result.foundation_runner.completion_mode='skill-deliveries-v1';
  assert.equal(resolveNativeBusinessScope(task,principal,env).skillOnly, true);
  assert.equal(resolveNativeBusinessScope(task,principal,env,{managedDescribe:true}).skillOnly, true);
  const collection=fixture(t,workflows[1]);
  collection.task.result.foundation_runner.completion_mode='skill-deliveries-v1';
  assert.equal(resolveNativeBusinessScope(collection.task,collection.principal,collection.env).skillOnly,true);
});

test('任意 Workflow 使用声明的原名选择受管资源，不为 101–104 特判',t=>{
  for(const workflow of [...workflows,'inventory_review','translation_review']) {
    const {env,task,principal,resource}=fixture(t,workflow);
    resource.allowed_workflows=[workflow];
    const bytes=JSON.stringify({machine_id:principal.machine_id,bindings:{fixture:resource}});
    writeFileSync(env.LEADGEN_HOST_CONFIG,bytes);
    const pinned={...env,LEADGEN_HOST_CONFIG_SHA256:createHash('sha256').update(bytes).digest('hex')};
    const result=resolveNativeBusinessScope(task,principal,pinned,{managedRecordRead:true});
    assert.equal(result.workflow,workflow);
    assert.deepEqual(result.resource,resource);
  }
});

test('数字别名不能替代声明的 Workflow 标识',t=>{
  for(const [workflow,oldAlias] of workflows.map((name,index)=>[name,String(101+index)])) {
    const {env,task,principal,resource}=fixture(t,workflow);
    resource.allowed_workflows=[oldAlias];
    const bytes=JSON.stringify({machine_id:principal.machine_id,bindings:{fixture:resource}});
    writeFileSync(env.LEADGEN_HOST_CONFIG,bytes);
    const pinned={...env,LEADGEN_HOST_CONFIG_SHA256:createHash('sha256').update(bytes).digest('hex')};
    assert.throws(()=>resolveNativeBusinessScope(task,principal,pinned,{managedRecordRead:true}),/BUSINESS_RESOURCE_SCOPE/);
  }
});
