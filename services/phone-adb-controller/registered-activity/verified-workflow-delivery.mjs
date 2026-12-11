import {createHash} from 'node:crypto';
import {uuid, need} from './business-scope.mjs';

const hash = /^[a-f0-9]{64}$/;
const skillDeliveriesMode='skill-deliveries-v1';
const isPlain=value=>value && Object.getPrototypeOf(value)===Object.prototype;
const exactFields=(value,fields)=>isPlain(value) && Object.keys(value).length===fields.length &&
  fields.every(field=>Object.hasOwn(value,field));
const validText=(value,max)=>typeof value==='string' && value.trim().length>0 && value.length<=max;

function readSkillDeliveries(task,job,rec,out,{taskId,runId,tenantId,workflow,activityKey}) {
  const {run}=job;
  const receipt=out.workflow_result;
  need(typeof tenantId==='string' && uuid.test(tenantId) && task.tenant_id===tenantId &&
    task.payload.tenant_id===tenantId && job.tenant_id===tenantId && task.payload.workflow_key===workflow,'HANDOFF_TASK');
  need(job.completion_mode===skillDeliveriesMode && rec.completion_mode===skillDeliveriesMode &&
    !Object.hasOwn(job,'result_verifier_sha256') && !Object.hasOwn(out,'workflow_verification') &&
    typeof job.profile_sha256==='string' && /^sha256:[a-f0-9]{64}$/.test(job.profile_sha256) &&
    job.profile_sha256===job.runtime?.profile_ref?.digest &&
    out.status==='agent_exited' && out.agent_process?.exit_code===0 &&
    typeof out.agent_process.transcript_path==='string' && out.agent_process.transcript_path.trim(),'HANDOFF_RECONCILIATION');
  const {definition_sha256:definitionDigest,...definition}=run;
  need(digest(definition)===definitionDigest && digest(job.input??null)===digest(run.input) &&
    exactFields(receipt,['task_id','run_id','status','summary','evidence','deliveries']) &&
    receipt.task_id===taskId && receipt.run_id===runId && receipt.status==='completed' &&
    validText(receipt.summary,2000) &&
    Array.isArray(receipt.evidence) && receipt.evidence.length>0 && receipt.evidence.length<=24 &&
    receipt.evidence.every(item=>exactFields(item,['ref']) && validText(item.ref,500)),'HANDOFF_RECONCILIATION');
  const activities=run.contract.activities;
  need(Array.isArray(activities) && activities.length>0 && activities.every(activity=>
    typeof activity?.key==='string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(activity.key) &&
    activity.runtime?.executor_kind==='agent'),'HANDOFF_RECONCILIATION');
  const keys=new Set(activities.map(activity=>activity.key));
  need(keys.size===activities.length && Array.isArray(receipt.deliveries) && receipt.deliveries.length===keys.size &&
    receipt.deliveries.every(delivery=>exactFields(delivery,['activity_key','outputs']) &&
      keys.delete(delivery.activity_key) && isPlain(delivery.outputs) && Object.keys(delivery.outputs).length>0),
    'HANDOFF_RECONCILIATION');
  const delivery=receipt.deliveries.find(item=>item.activity_key===activityKey);
  need(delivery,'HANDOFF_COLLECT');
  return delivery.outputs;
}

// 与 Brain 的 commander-decision.digest 一致，重新计算原始 JSON 的键有序摘要。
function digest(value){
  return createHash('sha256').update(JSON.stringify(value,(_key,current)=>{
    if(!current || Object.getPrototypeOf(current)!==Object.prototype)return current;
    return Object.fromEntries(Object.keys(current).sort().map(key=>[key,current[key]]));
  })).digest('hex');
}
export function readVerifiedWorkflowDelivery(task,{taskId,runId:origin,tenantId,workflow,activityKey}){
  need(uuid.test(taskId) && uuid.test(origin) && typeof workflow==='string' && workflow.length>0 &&
    typeof activityKey==='string' && activityKey.length>0,'HANDOFF_SCOPE');
  const result=task?.result,job=result?.foundation_runner,run=job?.run,rec=result?.foundation_reconciliation,out=result?.foundation_result;
  need(task?.id===taskId && task.status==='completed' && task.task_type==='workflow_dispatch' &&
    task.payload?.commander_protocol==='commander-foundation-v1' && [job,run,out].every(x=>x?.task_id===taskId && x?.run_id===origin) &&
    run.contract?.workflow===workflow && run.input?.run_tag===origin,'HANDOFF_TASK');
  need(hash.test(run.definition_sha256) && run.definition_sha256===rec?.definition_sha256 && rec.run_id===origin &&
    rec.dbos_workflow_id==='commander-foundation:'+origin && rec.dbos_status==='SUCCESS' &&
    rec.status==='completed' && Number.isFinite(Date.parse(rec.verified_at)) && rec.result_sha256===digest(out),'HANDOFF_RECONCILIATION');
  if(Object.hasOwn(job,'completion_mode') || Object.hasOwn(rec,'completion_mode')){
    need(job.execution_mode==='native-parent','HANDOFF_RECONCILIATION');
    return readSkillDeliveries(task,job,rec,out,{taskId,runId:origin,tenantId,workflow,activityKey});
  }
  if(job.execution_mode==='native-parent'){
    const receipt=out.workflow_result, proof=out.workflow_verification;
    need(out.status==='agent_exited' && out.agent_process?.exit_code===0 && out.agent_process.transcript_path &&
      receipt?.status==='completed' && receipt.task_id===taskId && receipt.run_id===origin &&
      hash.test(job.result_verifier_sha256) && proof?.verifier_sha256===job.result_verifier_sha256 &&
      proof.definition_sha256===run.definition_sha256 && proof.result_sha256===digest(receipt) &&
      Array.isArray(proof.evidence) && proof.evidence.length>0 && proof.evidence.every(item=>typeof item?.ref==='string' && item.ref.trim()),
      'HANDOFF_RECONCILIATION');
    const deliveries=receipt.deliveries?.filter(item=>item.activity_key===activityKey);
    need(run.contract.activities?.some(item=>item.key===activityKey) && deliveries?.length===1 &&
      deliveries[0].outputs && Object.getPrototypeOf(deliveries[0].outputs)===Object.prototype,'HANDOFF_COLLECT');
    return deliveries[0].outputs;
  }
  need(out.status==='completed' && out.business_pass===true && out.cleanup_status==='completed','HANDOFF_RECONCILIATION');
  const matches=out.receipts?.filter(r=>r.activity_key===activityKey);
  need(matches?.length===1,'HANDOFF_COLLECT');
  const [receipt]=matches,a=receipt.activities?.[0],attempt=a?.attempts?.[0];
  need(receipt.scope==='activity' && (!Object.hasOwn(receipt,'status') || receipt.status==='completed') && receipt.execution_unknown!==true &&
    !receipt.reason_code && !receipt.event_failures?.length && receipt.activities?.length===1 &&
    a?.key===activityKey && a.validator_verdict?.verdict==='pass' && a.attempts?.length===1 &&
    attempt?.status==='completed' && attempt.external_effect!=='unknown' && attempt.execution_stopped!==false &&
    attempt.adapter_result?.execution_stopped!==false,'HANDOFF_COLLECT');
  return receipt.outputs;
}
