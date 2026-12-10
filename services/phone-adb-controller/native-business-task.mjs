import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';
import { openSync, closeSync, readFileSync, fstatSync, constants, realpathSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { fetchBrainAuthorityGet } from './brain-authority-get.mjs';

export function requireBusiness(condition, code='BUSINESS_SCOPE_INVALID') {
  if (!condition) throw Error(code);
}
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
export async function verifyOwnerConnection(guard,timeoutMs=7000) {
  requireBusiness(!guard.destroyed,'OWNER_REVOKED');
  await new Promise((resolve,reject)=>{
    const finish=(error)=>{
      clearTimeout(timer);
      guard.off('close',closed);
      guard.off('error',finish);
      guard.off('data',data);
      if(error)reject(error); else resolve();
    };
    const closed=()=>finish(Error('OWNER_REVOKED'));
    const data=chunk=>finish(String(chunk)==='yes\n'?null:Error('OWNER_REVOKED'));
    const timer=setTimeout(()=>{guard.destroy();finish(Error('OWNER_CHECK_TIMEOUT'));},timeoutMs);
    guard.once('close',closed);
    guard.once('error',finish);
    guard.once('data',data);
    guard.write('check\n');
  });
}

export function frozenCollection(task, owner) {
  const {task_id,run_id,machine_id,tenant_id} = owner;
  const p=task?.payload, job=task?.result?.foundation_runner, run=job?.run;
  requireBusiness([task_id,run_id,tenant_id].every(s=>typeof s==='string' && uuid.test(s)) &&
    typeof machine_id==='string' && machine_id.length && task.id===task_id && task.status==='in_progress' &&
    task.claimed_by==='foundation:'+machine_id && p?.source==='notion_foundation' && p.requires_native_agent===true &&
    p.tenant_id===tenant_id && p.workflow_key==='douyin_video_processing' && p.foundation_request?.machine_id===machine_id &&
    job?.execution_mode==='native-parent' && job.machine_id===machine_id && job.task_id===task_id && job.run_id===run_id &&
    run?.task_id===task_id && run.run_id===run_id && run.contract?.workflow===p.workflow_key &&
    run.input?.run_tag===run_id && isDeepStrictEqual(job.input,run.input));
  const {binding_key,business}=run.input, scope=business?.scope, ids=scope?.video_ids;
  requireBusiness(typeof binding_key==='string' && /^[\w.-]{1,160}$/.test(binding_key) && Array.isArray(ids) && ids.length &&
    new Set(ids).size===ids.length && scope.upstream && Object.keys(scope.upstream).length===ids.length &&
    ids.every(id=>typeof id==='string' && /^\d{16,24}$/.test(id) && uuid.test(scope.upstream[id]?.run) && scope.upstream[id].run!==run_id) &&
    Number.isSafeInteger(business.comment_limit) && business.comment_limit>0);
  return {binding_key,scope,commentLimit:business.comment_limit,deadline:job.deadline_ms};
}

export async function activeCollection(owner,env) {
  const base=new URL(env.BRAIN_URL);
  requireBusiness(!base.username && !base.password && (base.protocol==='https:' ||
    base.protocol==='http:' && ['localhost','127.0.0.1','[::1]'].includes(base.hostname)));
  const headers=env.BRAIN_INTERNAL_TOKEN ? {Authorization:'Bearer '+env.BRAIN_INTERNAL_TOKEN} : {};
  const response=await fetchBrainAuthorityGet(new URL('/api/brain/tasks/'+encodeURIComponent(owner.task_id),base),{headers,timeoutMs:6000});
  requireBusiness(response.ok);
  return frozenCollection(await response.json(),owner);
}

export function boundCompany(configPath,sha,principal,key) {
  requireBusiness(isAbsolute(configPath) && realpathSync(configPath)===configPath && /^[a-f0-9]{64}$/.test(sha));
  const fd=openSync(configPath,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    const stat=fstatSync(fd);
    requireBusiness(stat.isFile() && stat.uid===process.getuid() && stat.nlink===1 && !(stat.mode&0o077) && stat.size<4*1024*1024);
    const raw=readFileSync(fd);
    requireBusiness(createHash('sha256').update(raw).digest('hex')===sha);
    const config=JSON.parse(raw), binding=Object.hasOwn(config.bindings,key) && config.bindings[key];
    requireBusiness(config.machine_id===principal.machine_id && binding && binding.allowed_workflows?.includes('102') &&
      binding.context?.tenant_id===principal.tenant_id && uuid.test(binding.context.company_id));
    return binding.context;
  } finally { closeSync(fd); }
}
