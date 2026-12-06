import cfg from '../company-config-lib.js';
import {hash,need} from './douyin-observation.mjs';
// 调用方已持有视频行锁。公司政策和原文均从受管来源读取。
export async function writeQualification({pool,scope,request,proposal,transcript,proof,prior}){
  const c=scope.company;
  const {rows}=await pool.query(`SELECT snapshot FROM zenithjoy.company_config_runs
    WHERE run_id=$1 AND company_id=$2 AND tenant_id=$3 AND version=$4 AND source_run IS NULL FOR SHARE`,
    [request.run,c.company_id,c.tenant_id,c.version]);
  const snapshot=rows[0]?.snapshot;
  need(rows.length===1 && snapshot?.config_status==='enabled'&&snapshot.runtime_config?.routing?.line_key===scope.line
    &&['company_id','tenant_id','version','policy_id'].every(k=>snapshot[k]===c[k]),'POLICY_BINDING');
  const policy=cfg.configTargetProfile(snapshot,'102'),policy_sha256=hash(policy);
  need(['matched','rejected'].includes(proposal.verdict)&&['quote','policy_quote','reason'].every(k=>typeof proposal[k]==='string'
    &&proposal[k].trim()&&proposal[k].length<=1500)&&transcript.includes(proposal.quote)&&policy.includes(proposal.policy_quote),'QUALIFICATION_QUOTE');
  const verdict_sha256=hash(JSON.stringify(proposal));
  if(prior.judgment_config?.run_id===request.run){
    need(prior.judgment_status===proposal.verdict&&prior.judgment_config.verdict_sha256===verdict_sha256
      &&prior.judgment_config.registered_proof?.proof_sha256===proof.proof_sha256&&prior.judgment_config.policy_sha256===policy_sha256
      &&prior.judgment_config.transcript_sha256===hash(transcript),'QUALIFICATION_CONFLICT');
  }else{
    need(prior.judgment_status==='pending'&&!prior.judgment_config&&!prior.transcript,'EXISTING_QUALIFICATION');
    const evidence={...c,product_ids:snapshot.product_ids,run_id:request.run,source_101_run:scope.source_run,actor:'codex',
      transcript_sha256:hash(transcript),policy_sha256,audio_sha256:proof.audio_sha256,duration_seconds:proof.duration_seconds,
      quote:proposal.quote,policy_quote:proposal.policy_quote,verdict_sha256,registered_proof:proof};
    const {rows:saved}=await pool.query(`UPDATE zenithjoy.leadgen_videos SET judgment_status=$1,judgment_reason=$2,transcript=$3,
      judgment_config=$4::jsonb,updated_at=now() WHERE line_key=$5 AND video_id=$6 AND process_status=$7 AND harvest_batch=$8
      RETURNING judgment_status,judgment_reason,transcript,judgment_config`,[proposal.verdict,proposal.reason,transcript,
      JSON.stringify(evidence),scope.line,request.video_id,'处理中:'+request.run,request.run]);
    need(saved.length===1&&saved[0].judgment_status===proposal.verdict&&saved[0].judgment_reason===proposal.reason
      &&saved[0].transcript===transcript&&saved[0].judgment_config?.registered_proof?.proof_sha256===proof.proof_sha256,'QUALIFICATION_WRITE');
  }
  return {verified:true,video_id:request.video_id,verdict:proposal.verdict,policy_sha256};
}
