import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';
import { openSync, closeSync, readFileSync, fstatSync, constants, realpathSync } from 'node:fs';
import { isAbsolute, join, dirname } from 'node:path';
import os from 'node:os';
import { fetchBrainAuthorityGet } from './brain-authority-get.mjs';

export function requireBusiness(condition, code='BUSINESS_SCOPE_INVALID') {
  if (!condition) throw Error(code);
}
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
async function ownerGuardReply(guard,request,timeoutMs) {
  requireBusiness(!guard.destroyed,'OWNER_REVOKED');
  return new Promise((resolve,reject)=>{
    let reply='';
    const finish=(error)=>{
      clearTimeout(timer);
      guard.off('close',closed);
      guard.off('error',finish);
      guard.off('data',data);
      if(error)reject(error); else resolve(reply);
    };
    const closed=()=>finish(Error('OWNER_REVOKED'));
    const data=chunk=>{
      reply+=chunk.toString('utf8');
      if(reply.length>128)finish(Error('OWNER_REVOKED'));
      else if(reply.includes('\n'))finish();
    };
    const timer=setTimeout(()=>{guard.destroy();finish(Error('OWNER_CHECK_TIMEOUT'));},timeoutMs);
    guard.once('close',closed);
    guard.once('error',finish);
    guard.on('data',data);
    guard.write(request+'\n');
  });
}

export async function verifyOwnerConnection(guard,timeoutMs=7000) {
  requireBusiness(await ownerGuardReply(guard,'check',timeoutMs)==='yes\n','OWNER_REVOKED');
}

export async function sealNativeAudio(guard,sha256) {
  requireBusiness(/^[a-f0-9]{64}$/.test(sha256),'AUDIO_PROOF_INPUT');
  const match=/^proof ([a-f0-9]{64})\n$/.exec(await ownerGuardReply(guard,'seal-audio '+sha256,7000));
  requireBusiness(match,'AUDIO_PROOF_AUTHORITY');
  return match[1];
}

export async function verifyNativeAudio(guard,sha256,proof) {
  requireBusiness(/^[a-f0-9]{64}$/.test(sha256) && /^[a-f0-9]{64}$/.test(proof),'AUDIO_PROOF_INPUT');
  requireBusiness(await ownerGuardReply(guard,'verify-audio '+sha256+' '+proof,7000)==='yes\n','AUDIO_PROOF_AUTHORITY');
}

function collectionInput(task, owner, statuses) {
  const {task_id,run_id,machine_id,tenant_id} = owner;
  const p=task?.payload, job=task?.result?.foundation_runner, run=job?.run;
  requireBusiness([task_id,run_id,tenant_id].every(s=>typeof s==='string' && uuid.test(s)) &&
    typeof machine_id==='string' && machine_id.length && task.id===task_id && statuses.includes(task.status) &&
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

export function frozenCollection(task,owner) {
  return collectionInput(task,owner,['in_progress']);
}

export function verifyReleasedCollectionTask(task,previous,owner,current,video) {
  const terminal=task?.result?.foundation_reconciliation, result=task?.result?.foundation_result;
  requireBusiness(previous!==owner.run_id && task.id!==owner.task_id && terminal?.status==='blocked' &&
    terminal.run_id===previous && /^[a-f0-9]{64}$/.test(terminal.result_sha256??'') &&
    result?.run_id===previous && result.task_id===task.id && result.status==='needs_review','BUSINESS_PREVIOUS_RUN_NOT_TERMINAL');
  const input=collectionInput(task,{...owner,task_id:task.id,run_id:previous},['blocked']);
  requireBusiness(input.binding_key===current.binding_key && input.scope.video_ids.includes(video) &&
    input.scope.upstream[video].run===current.scope.upstream[video].run,'BUSINESS_PREVIOUS_SOURCE_MISMATCH');
}

export async function priorCollection(previous,env) {
  requireBusiness(uuid.test(previous),'BUSINESS_PREVIOUS_RUN_INVALID');
  const root=realpathSync(env.FOUNDATION_RUN_STATE_ROOT || join(os.homedir(),'.local/share/cecelia/commander-runtime/foundation-runs'));
  const dir=join(root,previous),file=join(dir,'manifest.json');
  requireBusiness(realpathSync(dir)===dir && dirname(dir)===root);
  const fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  let id;
  try {
    const st=fstatSync(fd);requireBusiness(st.isFile() && st.uid===process.getuid() && !(st.mode&0o022) && st.size<4*1024*1024);
    const {run}=JSON.parse(readFileSync(fd,'utf8'));requireBusiness(run.run_id===previous && uuid.test(run.task_id));id=run.task_id;
  } finally {closeSync(fd);}
  return await readTask(id,env);
}

export async function activeCollection(owner,env){
  return frozenCollection(await readTask(owner.task_id,env),owner);
}
async function readTask(id,env) {
  const base=new URL(env.BRAIN_URL);
  requireBusiness(!base.username && !base.password && (base.protocol==='https:' ||
    base.protocol==='http:' && ['localhost','127.0.0.1','[::1]'].includes(base.hostname)));
  const headers=env.BRAIN_INTERNAL_TOKEN ? {Authorization:'Bearer '+env.BRAIN_INTERNAL_TOKEN} : {};
  const response=await fetchBrainAuthorityGet(new URL('/api/brain/tasks/'+encodeURIComponent(id),base),{headers,timeoutMs:6000});
  requireBusiness(response.ok);
  return await response.json();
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
