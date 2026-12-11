import {createHash} from 'node:crypto';
import {openSync,closeSync,fstatSync,readFileSync,realpathSync,constants} from 'node:fs';
import {isAbsolute} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {fetchBrainAuthorityGet} from './brain-authority-get.mjs';
import {requireBusiness as need} from './native-business-task.mjs';
import {exact,uuid} from './registered-activity/business-scope.mjs';

// 映射现有宿主业务服务的资源授权名，只用于选择业务事务入口。
const scopes=new Map([
  ['douyin_video_discovery','101'],['douyin_video_processing','102'],
  ['douyin_comment_scoring','103'],['douyin_lead_outreach','104']
]);
const record=value=>value!==null && typeof value==='object' && !Array.isArray(value);
function checkPrincipal(principal) {
  exact(principal,['task_id','run_id','tenant_id','machine_id']);
  need([principal.task_id,principal.run_id,principal.tenant_id].every(id=>typeof id==='string' && uuid.test(id))
    && typeof principal.machine_id==='string' && principal.machine_id.trim().length>0,'BUSINESS_PRINCIPAL');
}
function privateResource(env,principal,key,scope) {
  const file=env.LEADGEN_HOST_CONFIG, sha=env.LEADGEN_HOST_CONFIG_SHA256;
  need(typeof file==='string' && isAbsolute(file) && realpathSync(file)===file && /^[a-f0-9]{64}$/.test(sha),'BUSINESS_RESOURCE_FILE');
  const fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    const stat=fstatSync(fd);
    need(stat.isFile() && stat.uid===process.getuid() && stat.nlink===1 && !(stat.mode&0o077) && stat.size<=4194304,'BUSINESS_RESOURCE_FILE');
    const bytes=readFileSync(fd);
    need(createHash('sha256').update(bytes).digest('hex')===sha,'BUSINESS_RESOURCE_CHANGED');
    const host=JSON.parse(bytes);
    need(host.machine_id===principal.machine_id && record(host.bindings) && Object.hasOwn(host.bindings,key),'BUSINESS_RESOURCE_HOST');
    const resource=host.bindings[key];
    need(record(resource) && Array.isArray(resource.allowed_workflows) && resource.allowed_workflows.includes(scope)
      && resource.context?.tenant_id===principal.tenant_id && uuid.test(resource.context.company_id),'BUSINESS_RESOURCE_SCOPE');
    return resource;
  } finally {closeSync(fd);}
}

export function resolveNativeBusinessScope(task,principal,env,{
  deviceCapture=false,managedRecordRead=false,managedRecordUpdate=false,managedRecordInsert=false,
  managedCompanySnapshot=false,managedDescribe=false,managedAsr=false,managedOutbox=false,managedExternalRecordRead=false,managedActionReservation=false,
}={}) {
  const managedRecord = managedRecordRead || managedRecordUpdate || managedRecordInsert || managedCompanySnapshot || managedDescribe || managedAsr || managedOutbox || managedExternalRecordRead || managedActionReservation;
  checkPrincipal(principal);
  const {task_id,run_id,tenant_id,machine_id}=principal;
  const p=task?.payload,job=task?.result?.foundation_runner,run=job?.run;
  const workflow=p?.workflow_key, scope=scopes.get(workflow) ?? ((deviceCapture || managedRecord) && typeof workflow==='string' && workflow);
  need(scope && task.id===task_id && task.status==='in_progress' && task.claimed_by==='foundation:'+machine_id
    && p.source==='notion_foundation' && p.requires_native_agent===true && p.tenant_id===tenant_id
    && p.foundation_request?.machine_id===machine_id && job?.execution_mode==='native-parent' && job.machine_id===machine_id
    && job.task_id===task_id && job.run_id===run_id && run?.task_id===task_id && run.run_id===run_id
    && run.contract?.workflow===workflow && run.input?.run_tag===run_id && isDeepStrictEqual(job.input,run.input),'BUSINESS_TASK_BINDING');
  const deliveryMode = job.completion_mode === 'skill-deliveries-v1' ? {skillOnly:true} : {};
  if (scope==='102' && !deviceCapture && !managedRecord) return {workflow,...deliveryMode};
  const input=run.input,{binding_key,business}=input;
  need(typeof binding_key==='string' && /^[\w.-]{1,160}$/.test(binding_key) && record(business) && record(p.workflow_input)
    && p.workflow_input.binding_key===binding_key && isDeepStrictEqual(p.workflow_input.business,business),'BUSINESS_ORIGINAL_INPUT');
  const deadline=job.deadline_ms, cleanup_deadline_ms=job.cleanup_deadline_ms;
  need(Number.isSafeInteger(deadline) && deadline>0 && run.deadline_ms===deadline
    && run.cleanup_deadline_ms===cleanup_deadline_ms && (managedRecord && cleanup_deadline_ms===undefined
      || Number.isSafeInteger(cleanup_deadline_ms) && cleanup_deadline_ms>=deadline),'BUSINESS_DEADLINE_BINDING');
  const activities=managedAsr ? (run.contract.activities??[]).map(activity=>activity.key) : undefined;
  return {workflow,input,binding_key,deadline,cleanup_deadline_ms:cleanup_deadline_ms??deadline,business,...deliveryMode,
    ...(managedAsr?{activities}:{}),resource:privateResource(env,principal,binding_key,scope)};
}

export async function readNativeBusinessScope(principal,env,options) {
  checkPrincipal(principal);
  const base=new URL(env.BRAIN_URL);
  need(!base.username && !base.password && (base.protocol==='https:' ||
    base.protocol==='http:' && ['localhost','127.0.0.1','[::1]'].includes(base.hostname)),'BUSINESS_BRAIN_URL');
  const headers=env.BRAIN_INTERNAL_TOKEN?{Authorization:'Bearer '+env.BRAIN_INTERNAL_TOKEN}:{};
  const url=new URL('/api/brain/tasks/'+encodeURIComponent(principal.task_id),base);
  const response=await fetchBrainAuthorityGet(url,{headers,timeoutMs:6000});
  need(response.ok,'BUSINESS_BRAIN_READ');
  return resolveNativeBusinessScope(await response.json(),principal,env,options);
}
