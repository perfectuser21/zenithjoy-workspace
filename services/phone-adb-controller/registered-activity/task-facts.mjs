import {verifyFoundationRunBinding} from '../device-epoch-fence-reference.mjs';
import {projectFields} from './field-projection.mjs';
import {readFactManifest} from './run-facts.mjs';
import {isRecord,readResourceAssignment,requireBinding} from './binding.mjs';
import {readBrainAuthority} from './brain-read.mjs';

const taskFields=new Set(['id','created_at','started_at','result.foundation_runner.run.run_id',
  'result.foundation_runner.run.deadline_ms','result.foundation_runner.run.input.run_tag','result.foundation_runner.run.input.binding_key']);
const businessPrefix='result.foundation_runner.run.input.business.';
function requestedTaskFields(args,granted,contextKeys) {
  requireBinding(args.resource==='task' && Object.keys(args).length===2 && Array.isArray(args.fields) &&
    args.fields.length>0 && args.fields.length<=32,'fact_scope');
  return args.fields.map(field=>{
    requireBinding(typeof field==='string' && field.length<=256 && granted.includes(field),'fact_scope');
    const parts=field.split('.');
    requireBinding(parts.every(part=>/^[A-Za-z_][A-Za-z0-9_]*$/.test(part) &&
      !['__proto__','constructor','prototype'].includes(part)),'fact_scope');
    requireBinding(taskFields.has(field) || (field.startsWith(businessPrefix) &&
      contextKeys.includes(field.slice(businessPrefix.length).split('.')[0])),'fact_scope');
    return parts;
  });
}

export async function readTaskFacts(request,read=route=>readBrainAuthority(request.binding,route)) {
  const {args,binding,kind,activityKey}=request;
  requireBinding(isRecord(args) && (kind==='brain.get' || (kind==='brain.task' && Object.keys(args).length===0)),'fact_scope');
  let projection;
  if(kind==='brain.get'){
    const {profile}=readFactManifest(request);
    const granted=profile.registered_activity.task_field_grants?.[activityKey] ?? [];
    projection=requestedTaskFields(args,granted,profile.skill_runtime.activities[activityKey].context_keys);
  }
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
  const source='brain:tasks/'+task.id+' + runs/'+run.run_id+'/definition';
  if(projection)return {status:'available',source,facts:projectFields(task,projection)};
  const {profile}=readFactManifest(request);
  const fields=profile.registered_activity?.resource_identity_fields;
  const assignment=fields?readResourceAssignment(request.cwd,binding,fields):undefined;
  const submitted=task.payload.workflow_input;
  if(submitted!==undefined)requireBinding(submitted?.binding_key===run.input.binding_key,'fact_dispatch_resource');
  return {status:'available',source,
    facts:{task_id:task.id,run_id:run.run_id,workflow:binding.workflow,binding_key:run.input.binding_key,
      status:task.status,claimed_by:task.claimed_by,machine_id:binding.machine_id,tenant_id:tenant,
      run_binding_id:definitionReply.binding.id,attempt_key:definition.attempt_key,
      ...(submitted===undefined?{}:{submitted_binding_key:submitted.binding_key}),
      ...(assignment?{resource_assignment:assignment}:{}),release_id:definition.release_id,workflow_definition_version_id:definition.workflow_definition_version_id,
      created_at:task.created_at,started_at:task.started_at,deadline_ms:run.deadline_ms,
      ...(run.cleanup_deadline_ms===undefined?{}:{cleanup_deadline_ms:run.cleanup_deadline_ms})}};
}

export const readFact=request=>readTaskFacts(request);
