import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {privateDirectory,readLocalFile,durableFile} from '../registered-phone-evidence.mjs';
import {fetchBrainAuthorityGet} from '../brain-authority-get.mjs';
import {uuid,need,privateFile,videoScope} from './business-scope.mjs';

const hash=/^[0-9a-f]{64}$/;
// 与 Brain 的 commander-decision.digest 一致，重新计算原始 JSON 的键有序摘要。
function digest(value){
  return createHash('sha256').update(JSON.stringify(value,(_key,current)=>{
    if(!current || Object.getPrototypeOf(current)!==Object.prototype)return current;
    return Object.fromEntries(Object.keys(current).sort().map(key=>[key,current[key]]));
  })).digest('hex');
}
export function verifyProducerHandoff({binding,task,row}){
  const {producer_key:taskId,scope}=binding.business,c=binding.resource.context;
  need(binding.workflow==='douyin_video_processing' && uuid.test(taskId) && taskId!==binding.task_id &&
    Array.isArray(scope?.video_ids) && scope.video_ids.length===1 && /^\d{16,24}$/.test(scope.video_ids[0]) &&
    scope.upstream && Object.keys(scope.upstream).length===1,'HANDOFF_SCOPE');
  const [videoId]=scope.video_ids,s=scope.upstream[videoId],origin=s?.run;
  need(s && Object.keys(s).length===1 && uuid.test(origin) && origin!==binding.run_id,'HANDOFF_SCOPE');
  const result=task?.result,job=result?.foundation_runner,run=job?.run,rec=result?.foundation_reconciliation,out=result?.foundation_result;
  need(task?.id===taskId && task.status==='completed' && task.task_type==='workflow_dispatch' &&
    task.payload?.commander_protocol==='commander-foundation-v1' && [job,run,out].every(x=>x?.task_id===taskId && x?.run_id===origin) &&
    run.contract?.workflow==='douyin_video_discovery' && run.input?.run_tag===origin,'HANDOFF_TASK');
  need(hash.test(run.definition_sha256) && run.definition_sha256===rec?.definition_sha256 && rec.run_id===origin &&
    rec.dbos_workflow_id==='commander-foundation:'+origin && rec.dbos_status==='SUCCESS' &&
    rec.status==='completed' && Number.isFinite(Date.parse(rec.verified_at)) && rec.result_sha256===digest(out) &&
    out.status==='completed' && out.business_pass===true && out.cleanup_status==='completed','HANDOFF_RECONCILIATION');
  const matches=out.receipts?.filter(r=>r.activity_key==='collect_videos');
  need(matches?.length===1,'HANDOFF_COLLECT');
  const [receipt]=matches,a=receipt.activities?.[0],attempt=a?.attempts?.[0];
  need(receipt.scope==='activity' && (!Object.hasOwn(receipt,'status') || receipt.status==='completed') && receipt.execution_unknown!==true &&
    !receipt.reason_code && !receipt.event_failures?.length && receipt.activities?.length===1 &&
    a?.key==='collect_videos' && a.validator_verdict?.verdict==='pass' && a.attempts?.length===1 &&
    attempt?.status==='completed' && attempt.external_effect!=='unknown' && attempt.execution_stopped!==false &&
    attempt.adapter_result?.execution_stopped!==false,'HANDOFF_COLLECT');
  const outputs=receipt.outputs?.Video?.filter(v=>v.video_id===videoId);
  need(outputs?.length===1,'HANDOFF_VIDEO');
  const [v]=outputs,m=row?.discovery_metrics,company=m?.company_binding;
  need(row?.video_id===videoId && v.video_url==='https://www.douyin.com/video/'+videoId &&
    row.video_url===v.video_url && row.line_key===v.line_key && v.line_key===c.line && m?.run===origin && m.run_id===origin &&
    company?.company_id===c.company_id && company.tenant_id===c.tenant_id && company.line_key===c.line &&
    company.run_id===origin && company.version===c.verification.policy_version && hash.test(m.digest) &&
    m.digest===v.discovery_metrics?.digest && hash.test(m.evidence?.sha256) && m.evidence.sha256===v.discovery_metrics?.evidence?.sha256,'HANDOFF_VIDEO');
  return {videoId,origin,originId:origin,metricsDigest:m.digest,evidenceDigest:m.evidence.sha256};
}

// taskId 只选择同一台固定 Brain 的任务；任务输入不能指定连接、文件或查询语句。
export async function readProducerTask(taskId,binding){
  need(uuid.test(taskId),'HANDOFF_TASK_ID');
  const context=binding.resource.context;
  const raw=fs.readFileSync(privateFile(context.credentials.brain),'utf8').split(/\r?\n/)
    .find(line=>/^(CECELIA_INTERNAL_TOKEN|BRAIN_INTERNAL_TOKEN)=/.test(line));
  need(raw,'HANDOFF_CREDENTIAL');
  const token=raw.slice(raw.indexOf('=')+1).replace(/^(['"])(.*)\1$/,'$2');
  const remaining=(binding.cleanup_deadline_ms??binding.deadline_ms)-Date.now();
  need(remaining>0,'HANDOFF_DEADLINE');
  const response=await fetchBrainAuthorityGet('http://127.0.0.1:5221/api/brain/tasks/'+taskId,{
    headers:{'X-Internal-Token':token,Authorization:'Bearer '+token},timeoutMs:Math.min(remaining,15000)});
  need(response.ok,'HANDOFF_TASK_READ');
  return response.json();
}

function readSaved(file,scope){
  const saved=JSON.parse(readLocalFile(file,16384));
  need(isDeepStrictEqual(saved.scope,scope) && saved.source?.videoId===scope.videoId &&
    hash.test(saved.authority?.result_sha256) && hash.test(saved.authority?.definition_sha256) &&
    saved.source.origin===scope.origin && saved.source.originId===scope.origin &&
    hash.test(saved.source.metricsDigest) && hash.test(saved.source.evidenceDigest),'HANDOFF_CACHE');
  return saved.source;
}
export async function resolveVideoSource({binding,pool},readTask=readProducerTask){
  const key=binding.business.producer_key;
  if(!uuid.test(key) || Object.hasOwn(binding.resource.producers??{},key))return videoScope(binding);
  const {scope:input}=binding.business,c=binding.resource.context;
  need(binding.workflow==='douyin_video_processing' && Array.isArray(input?.video_ids) && input.video_ids.length===1 &&
    /^\d{16,24}$/.test(input.video_ids[0]) && input.upstream && Object.keys(input.upstream).length===1,'HANDOFF_SCOPE');
  const [videoId]=input.video_ids,origin=input.upstream[videoId]?.run;
  need(uuid.test(origin) && Object.keys(input.upstream[videoId]).length===1 && origin!==binding.run_id && key!==binding.task_id,'HANDOFF_SCOPE');
  const scope={taskId:binding.task_id,runId:binding.run_id,sourceTask:key,videoId,origin,
    company:c.company_id,tenant:c.tenant_id,line:c.line,version:c.verification.policy_version};
  const root=privateDirectory(binding.run_directory),folder=path.join(root,'accepted-101-source'),file=path.join(folder,'source.json');
  if(fs.existsSync(file))return readSaved(file,scope);
  const task=await readTask(key,binding);
  const {rows}=await pool.query(`SELECT video_id,video_url,line_key,discovery_metrics FROM zenithjoy.leadgen_videos
    WHERE line_key=$1 AND video_id=$2 AND discovery_metrics->>'run_id'=$3
      AND discovery_metrics->'company_binding'->>'company_id'=$4 AND discovery_metrics->'company_binding'->>'tenant_id'=$5`,
    [c.line,videoId,origin,c.company_id,c.tenant_id]);
  need(rows.length===1,'HANDOFF_VIDEO');
  const source=verifyProducerHandoff({binding,task,row:rows[0]});
  const {definition_sha256,result_sha256}=task.result.foundation_reconciliation;
  const authority={definition_sha256,result_sha256};
  const stage=fs.mkdtempSync(path.join(root,'.accepted-101-'));
  try{
    durableFile(path.join(stage,'source.json'),Buffer.from(JSON.stringify({scope,source,authority})));
    try{fs.renameSync(stage,folder);}catch(e){if(!['EEXIST','ENOTEMPTY'].includes(e.code))throw e;}
    const fd=fs.openSync(root,fs.constants.O_RDONLY);
    try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  }finally{fs.rmSync(stage,{recursive:true,force:true});}
  const saved=readSaved(file,scope);
  need(isDeepStrictEqual(saved,source),'HANDOFF_CONFLICT');
  return saved;
}
