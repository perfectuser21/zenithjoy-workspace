import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {readVerifiedWorkflowDelivery} from '../registered-activity/verified-workflow-delivery.mjs';
import {verifyUpstreamRecord} from '../registered-activity/upstream-record.mjs';

const mode='skill-deliveries-v1';
const taskId='3742d4e7-d624-4ae6-8fe7-165ef9149847';
const runId='ee9d35ba-5b31-45b9-a22b-97046be41ea3';
const tenantId='34c5f181-98a1-440a-a857-ec74d77bd8d0';
const other='21c1b071-75f7-424e-ae77-c6e3f98a6f61';
const workflow='inventory_reconciliation';
const activityKey='read_invoices';
const expected={taskId,runId,tenantId,workflow,activityKey};
const value={invoice_number:'INV-17',tenant_id:tenantId,amount:175};
const digest=value=>createHash('sha256').update(JSON.stringify(value,(_key,item)=>
  item && Object.getPrototypeOf(item)===Object.prototype
    ? Object.fromEntries(Object.keys(item).sort().map(key=>[key,item[key]])) : item)).digest('hex');

function fixture() {
  const run={schema_version:1,task_id:taskId,run_id:runId,input:{run_tag:runId},runtime_revision:'a'.repeat(40),
    contract:{workflow,activities:[activityKey,'save_summary'].map(key=>({key,runtime:{executor_kind:'agent'}}))},
    deadline_ms:1000,commander_timeout_ms:60000};
  run.definition_sha256=digest(run);
  const profile_sha256='sha256:'+'b'.repeat(64);
  const job={task_id:taskId,run_id:runId,execution_mode:'native-parent',completion_mode:mode,tenant_id:tenantId,
    run,input:run.input,profile_sha256,runtime:{profile_ref:{digest:profile_sha256}}};
  const receipt={task_id:taskId,run_id:runId,status:'completed',summary:'Invoice saved',
    evidence:[{ref:'receipt:invoice'}],deliveries:[
      {activity_key:activityKey,outputs:{Invoice:[value]}},
      {activity_key:'save_summary',outputs:{count:1}},
    ]};
  const out={task_id:taskId,run_id:runId,status:'agent_exited',
    agent_process:{exit_code:0,transcript_path:'trace.jsonl'},workflow_result:receipt};
  const rec={run_id:runId,definition_sha256:run.definition_sha256,dbos_workflow_id:'commander-foundation:'+runId,
    dbos_status:'SUCCESS',status:'completed',result_sha256:digest(out),verified_at:'2026-12-12T02:00:00+08:00',completion_mode:mode};
  const task={id:taskId,tenant_id:tenantId,status:'completed',task_type:'workflow_dispatch',
    payload:{commander_protocol:'commander-foundation-v1',workflow_key:workflow,tenant_id:tenantId},
    result:{foundation_runner:job,foundation_result:out,foundation_reconciliation:rec}};
  return {task,job,run,receipt,out,rec,seal:()=>{rec.result_sha256=digest(out);}};
}

test('reads the requested Activity from Brain-reconciled Skill deliveries',()=>{
  assert.deepEqual(readVerifiedWorkflowDelivery(fixture().task,expected),{Invoice:[value]});
});

test('accepts an Activity key allowed by the frozen Brain contract without adding a length limit',()=>{
  const f=fixture();
  const key='collect_'+ 'inventory_'.repeat(16);
  f.run.contract.activities[0].key=key;
  f.receipt.deliveries[0].activity_key=key;
  delete f.run.definition_sha256;
  f.run.definition_sha256=digest(f.run);
  f.rec.definition_sha256=f.run.definition_sha256;
  f.seal();
  assert.deepEqual(readVerifiedWorkflowDelivery(f.task,{...expected,activityKey:key}),{Invoice:[value]});
});

test('upstream records still compare the real row and consumer tenant against the original delivery',async()=>{
  const {task}=fixture();
  const binding={task_id:other,run_id:other,business:{source_task:taskId,invoice_ids:[value.invoice_number],runs:{[value.invoice_number]:runId}},
    resource:{context:{tenant_id:tenantId}}};
  const declaration={task_input:['source_task'],ids_input:['invoice_ids'],runs_input:['runs'],
    workflow,activity:activityKey,collection:'Invoice',key:'invoice_number',
    output_scope:{tenant_id:'tenant_id'},row_bindings:{tenant_id:'tenant_id'},matching_fields:['amount']};
  const request={binding,row:value,recordKey:{invoice_number:value.invoice_number},declaration,readTask:async()=>task};
  assert.deepEqual(await verifyUpstreamRecord(request),{task_id:taskId,run_id:runId});
  await assert.rejects(verifyUpstreamRecord({...request,row:{...value,amount:99}}),/upstream_record/);
  await assert.rejects(verifyUpstreamRecord({...request,binding:{...binding,resource:{context:{tenant_id:other}}},
    row:{...value,tenant_id:other}}),/HANDOFF_TASK/);
});

test('rejects a different tenant, workflow, run or Activity, even for a real receipt',()=>{
  for(const [scope,error] of [[{tenantId:other},'TASK'],[{tenantId:undefined},'TASK'],[{runId:other},'TASK'],
    [{workflow:'different_workflow'},'TASK'],[{activityKey:'unknown'},'COLLECT']]){
    assert.throws(()=>readVerifiedWorkflowDelivery(fixture().task,{...expected,...scope}),new RegExp('HANDOFF_'+error));
  }
});

test('rejects a forged, partial or downgraded Skill receipt despite a matching result hash',()=>{
  const forgeries=[
    f=>delete f.rec.completion_mode,
    f=>delete f.job.completion_mode,
    f=>{f.job.result_verifier_sha256='c'.repeat(64);},
    f=>{f.out.workflow_verification=null;},
    f=>{f.job.profile_sha256='sha256:'+'0'.repeat(64);},
    f=>{f.run.contract.activities[0].runtime.executor_kind='code';},
    f=>{f.job.tenant_id=other;},
    f=>{f.receipt.deliveries.pop();},
    f=>{f.receipt.deliveries[1]=f.receipt.deliveries[0];},
    f=>{f.receipt.deliveries[0].activity_key='other_activity';},
    f=>{f.receipt.deliveries[0].outputs={};},
    f=>{f.receipt.evidence=[];},
    f=>{f.receipt.run_id=other;},
    f=>{f.out.agent_process.exit_code=1;},
    f=>{f.rec.dbos_status='ERROR';},
    f=>{f.task.status='in_progress';},
  ];
  const task=fixture();
  task.out.workflow_result.summary='tampered after reconciliation';
  assert.throws(()=>readVerifiedWorkflowDelivery(task.task,expected),/HANDOFF_RECONCILIATION/);
  for(const forge of forgeries){
    const f=fixture();
    forge(f);
    f.seal();
    assert.throws(()=>readVerifiedWorkflowDelivery(f.task,expected),/HANDOFF_(TASK|RECONCILIATION|COLLECT)/);
  }
});

test('keeps the existing receipt-verifier lane and requires its bound proof',()=>{
  const f=fixture();
  delete f.job.completion_mode;
  delete f.rec.completion_mode;
  f.job.result_verifier_sha256='c'.repeat(64);
  f.out.workflow_verification={verifier_sha256:f.job.result_verifier_sha256,definition_sha256:f.run.definition_sha256,
    result_sha256:digest(f.receipt),evidence:[{ref:'business-readback:confirmation'}]};
  f.seal();
  assert.deepEqual(readVerifiedWorkflowDelivery(f.task,expected),{Invoice:[value]});
  delete f.out.workflow_verification;
  f.seal();
  assert.throws(()=>readVerifiedWorkflowDelivery(f.task,expected),/HANDOFF_RECONCILIATION/);
});
