import { createHash } from 'node:crypto';
import cfg from './company-config-lib.js';
import { requireBusiness as need } from './native-business-task.mjs';
import { writeQualification } from './registered-activity/video-qualification-data.mjs';
import { captureSource, importOriginals, originalsDirectory, verifiedTranscript } from './native-qualification-originals.mjs';

const sha=x=>createHash('sha256').update(x).digest('hex');
const actions=['qualification_readback','qualification_prepare','qualification_submit'];
export const qualificationOperations=new Set(actions);

async function trustedDecision(client,ctx,video) {
  const j=video.judgment_config;
  if (!['matched','rejected'].includes(video.judgment_status) || !j ||
      j.company_id!==ctx.company_id || j.tenant_id!==ctx.tenant_id || j.policy_id!==ctx.verification.policy_id ||
      j.version!==ctx.verification.policy_version || typeof video.transcript!=='string' || !video.transcript.trim()) return false;
  const row=(await client.query("SELECT detail FROM zenithjoy.db_audit WHERE org_id=$1 AND member_id='native-collection-host' AND action='qualification_committed' AND detail->>'run_id'=$2 AND detail->>'video_id'=$3",
    [ctx.tenant_id,j.run_id,video.video_id])).rows;
  return row.length===1 && row[0].detail.record_sha256===sha(JSON.stringify([video.judgment_status,video.transcript,j]));
}

export async function collectionQualification({client,ctx,frozen,owner,input,operation,revalidate,readOriginals=importOriginals,transcribe=verifiedTranscript}){
  need(qualificationOperations.has(operation));
  const id=input.video_id,run=owner.run_id,stage=()=>originalsDirectory(owner);
  const {rows}=await client.query('SELECT video_id,judgment_status,judgment_config,transcript FROM zenithjoy.leadgen_videos WHERE line_key=$1 AND video_id=$2 AND harvest_batch=$3 AND process_status=$4 FOR UPDATE',
    [ctx.line,id,run,'处理中:'+run]);
  need(rows.length===1,'QUALIFICATION_LEASE_MISMATCH');
  const video=rows[0],prior=video.judgment_config;
  if(await trustedDecision(client,ctx,video))return {video_id:id,verified:true,mode:prior.run_id===run?'fresh':'cached',verdict:video.judgment_status,decision_run:prior.run_id};
  if(operation==='qualification_readback')return {video_id:id,verified:false,mode:prior?'archive_verification_required':'originals_required',originals_directory:stage(),capture:captureSource(ctx)};
  need(video.judgment_status==='pending' && !prior && !video.transcript,'QUALIFICATION_EXISTING_DECISION_UNVERIFIED');
  const configs=await client.query('SELECT snapshot FROM zenithjoy.company_config_runs WHERE company_id=$1 AND tenant_id=$2 AND run_id=$3 AND source_run IS NULL FOR SHARE',[ctx.company_id,ctx.tenant_id,run]);
  need(configs.rows.length===1,'QUALIFICATION_POLICY_MISSING');
  const snapshot=configs.rows[0].snapshot,policy=cfg.configTargetProfile(snapshot,'102');
  need(snapshot.version===ctx.verification.policy_version && snapshot.policy_id===ctx.verification.policy_id && snapshot.config_status==='enabled');
  const original=await readOriginals({owner,ctx,frozen,video:id,accounts:snapshot.runtime_config.platform_accounts});
  const asr=await transcribe({owner,ctx,frozen,original,client});
  await revalidate();
  if(operation==='qualification_prepare') return {video_id:id,policy,transcript:asr.text,visual_sha256:original.visual_sha256,
    coverage:original.coverage,original_sha256:original.manifest_sha256};
  need(input.original_sha256===original.manifest_sha256,'QUALIFICATION_ORIGINAL_MISMATCH');
  const proof={run_id:run,video_id:id,audio_sha256:original.audio_sha256,transcript_sha256:sha(asr.text),duration_seconds:original.duration_seconds,
    manifest_sha256:original.manifest_sha256,coverage:original.coverage,visual_sha256:original.visual_sha256,provider_receipt_sha256:asr.provider_receipt_sha256};
  proof.proof_sha256=sha(JSON.stringify(proof));
  const scope={company:{company_id:ctx.company_id,tenant_id:ctx.tenant_id,version:snapshot.version,policy_id:snapshot.policy_id},
    line:ctx.line,source_run:frozen.scope.upstream[id].run};
  await writeQualification({pool:client,scope,request:{run,video_id:id},proposal:input.proposal,transcript:asr.text,proof,prior:video});
  const saved=(await client.query('SELECT judgment_status,transcript,judgment_config FROM zenithjoy.leadgen_videos WHERE line_key=$1 AND video_id=$2 AND harvest_batch=$3',[ctx.line,id,run])).rows;
  need(saved.length===1 && saved[0].judgment_config?.registered_proof?.proof_sha256===proof.proof_sha256);
  const state=saved[0],record_sha256=sha(JSON.stringify([state.judgment_status,state.transcript,state.judgment_config]));
  await client.query("INSERT INTO zenithjoy.db_audit(org_id,member_id,action,detail) VALUES($1,'native-collection-host','qualification_committed',$2::jsonb)",
    [ctx.tenant_id,JSON.stringify({run_id:run,task_id:owner.task_id,video_id:id,record_sha256})]);
  return {verified:true,video_id:id,mode:'fresh',verdict:state.judgment_status,decision_run:run};
}
