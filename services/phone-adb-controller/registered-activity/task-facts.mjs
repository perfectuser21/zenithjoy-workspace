import {verifyFoundationRunBinding} from '../device-epoch-fence-reference.mjs';
import {isRecord,requireBinding} from './binding.mjs';
import {readBrainAuthority} from './brain-read.mjs';

export async function readTaskFacts({args,binding,kind,activityKey},read=route=>readBrainAuthority(binding,route)) {
  requireBinding(kind==='brain.task' && isRecord(args) && Object.keys(args).length===0,'fact_scope');
  const run=binding.kernel_run;
  const tenant=binding.resource.context.tenant_id;
  requireBinding(run.task_id===binding.task_id && run.run_id===binding.run_id && run.contract.workflow===binding.workflow &&
    run.input.binding_key===binding.binding_key && typeof tenant==='string' && tenant.length>0,'fact_scope');
  const activity=run.contract.activities.find(item=>item.key===activityKey);
  requireBinding(activity,'fact_activity');
  const [taskReply,definitionReply]=await Promise.all([read('/tasks/'+run.task_id),read('/runs/'+run.run_id+'/definition')]);
  const task=taskReply.task??taskReply;
  requireBinding(task.task_type==='workflow_dispatch' && task.result?.foundation_runner?.machine_id===binding.machine_id,'fact_dispatch');
  const definition=verifyFoundationRunBinding({run,task,binding:definitionReply.binding,tenantId:tenant,
    cleanup:activity.runtime?.phase==='finalize'});
  return {status:'available',source:'brain:tasks/'+task.id+' + runs/'+run.run_id+'/definition',
    facts:{task_id:task.id,run_id:run.run_id,workflow:binding.workflow,binding_key:run.input.binding_key,
      status:task.status,claimed_by:task.claimed_by,machine_id:binding.machine_id,tenant_id:tenant,
      release_id:definition.release_id,workflow_definition_version_id:definition.workflow_definition_version_id,
      created_at:task.created_at,started_at:task.started_at,deadline_ms:run.deadline_ms,
      ...(run.cleanup_deadline_ms===undefined?{}:{cleanup_deadline_ms:run.cleanup_deadline_ms})}};
}

export const readFact=request=>readTaskFacts(request);
