// Agent 提交选择和判断；只从本次手机受管原件、公司快照和持有的记录读取事实。
import {fileURLToPath} from 'node:url';
import {readPhoneActivityHistory,readPhoneArtifact} from '../registered-phone-evidence.mjs';
import {readTranscription} from './asr-tools.mjs';
import {resolveVideoSource} from './producer-handoff.mjs';
import {activeScope,exact} from './business-scope.mjs';
import {hash,need,original,nativeField,historyRows,verifyCopiedLink} from './douyin-observation.mjs';
import {resolveCopiedShareLink} from '../resolve-copied-share-link.mjs';
import metrics from '../discovery-metrics.js';
import discovery from '../discovery-metrics-queue.js';
import config from '../company-config-lib.js';
import native from '../queued-recipient-evidence.js';
import own from '../own-accounts-lib.js';
import committed from '../leadgen-committed-partial.js';
import db from '../leadgen-db-lib.js';
import {visualMetrics,visualVideoLink} from './visual-video-evidence.mjs';
import {visualComment} from './visual-comment-evidence.mjs';
import {qualificationSourceDuration,readCoverage,verifiedSourceDuration} from './video-coverage.mjs';
import {writeQualification} from './video-qualification-data.mjs';

export const videoEvidenceKinds=Object.freeze(['video_commit','qualification_commit','comment_commit']);
const ownConfig=fileURLToPath(new URL('../config/own-accounts.json',import.meta.url));
const videoUrl=id=>'https://www.douyin.com/video/'+id;
const act=(rows,name,kind)=>{const i=rows.findIndex(r=>r.action_name===name&&r.kind===kind);need(i>=0,'ACTION_SCOPE');return i;};
async function videoLink(ctx,link,options){
  const copy=ctx.visual?await visualVideoLink(ctx,link,options):await verifyCopiedLink({...ctx,link});
  let id=copy.url.match(/^https:\/\/www\.douyin\.com\/video\/(\d{16,24})$/)?.[1];
  if(!id){
    const result=await resolveCopiedShareLink(copy.url);
    need(result.content_type==='video'&&result.resolved_url===videoUrl(result.content_id),'VIDEO_TYPE');
    id=result.content_id;
  }
  need(/^\d{16,24}$/.test(id),'VIDEO_ID');
  return {...copy,id,video_url:videoUrl(id),detail_digest:copy.detail_digest??hash(copy.detail)};
}
async function collection(ctx){
  const {binding,c}=ctx,{videoId,origin,originId,metricsDigest,evidenceDigest}=await resolveVideoSource(ctx),run=binding.run_id;
  const company={company_id:c.company_id,tenant_id:c.tenant_id,version:c.verification.policy_version,policy_id:c.verification.policy_id};
  return {scope:{company,line:c.line,run_tag:run,source_run:origin,source_run_id:originId,metricsDigest,evidenceDigest,limit:1,workflow_key:'douyin_video_processing'},
    request:{line:c.line,run,source_run:null,committed_origin_run:origin,limit:1,video_id:videoId}};
}
// 同一轮的配额、业务更新、最终重新读取在同一事务内完成。
async function atomic(ctx,work){
  const client=await ctx.pool.connect();
  try{
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',[ctx.c.line+':registered:'+ctx.binding.run_id]);
    activeScope(ctx);
    const result=await work(client);
    activeScope(ctx);
    await client.query('COMMIT');return result;
  }catch(error){await client.query('ROLLBACK');throw error;}
  finally{client.release();}
}
async function video(ctx){
  const {input,binding,c}=ctx;
  exact(input,['keyword','title','link']);
  need(input.keyword===binding.business.keyword&&typeof input.title==='string'&&input.title.trim()&&input.title.length<=4000,'DISCOVERY_SCOPE');
  const seen=await videoLink(ctx,input.link),run=binding.run_id;
  if(!ctx.visual)need(nativeField(seen.detail,'contains',{value:input.title}),'VIDEO_TITLE');
  const visual=ctx.visual?visualMetrics(ctx,seen):null;
  const observation=visual?.observation??metrics.buildObservation({run,run_id:run,profile:c.profile,source_commit:c.source_commit,line_key:c.line,
    video_id:seen.id,video_url:seen.video_url,evidence_id:run+'-candidate'+hash(seen.evidence_id).slice(0,16)+'-link-t1',
    observed_at:seen.observed_at,xml:seen.detail});
  const video={videoId:seen.id,videoUrl:seen.video_url,keyword:input.keyword,title:input.title,metrics:observation};
  const execution={run,run_id:run,profile:c.profile,line:c.line},opts={sourceCommit:c.source_commit,execution,...(visual?{validateRegisteredObservation:visual.validate}:{})};
  const args={line:c.line,run,video,include_handoff:true},limit=binding.business.max_candidates;
  need(Number.isSafeInteger(limit)&&limit>=1&&limit<=100,'CANDIDATE_LIMIT');
  return atomic(ctx,async pool=>{
    const account=await config.readCollectionAccountBinding(pool,{lineKey:c.line,run,sourceRun:null});
    need(account.company_id===c.company_id&&account.tenant_id===c.tenant_id&&account.version===c.verification.policy_version
      &&account.profile===c.profile&&account.device_serial===c.serial&&account.douyin_id===c.account,'DISCOVERY_ACCOUNT_BINDING');
    const state=async()=> (await pool.query('SELECT video_id,title,keyword,harvest_batch,process_status,judgment_status,discovery_metrics FROM zenithjoy.leadgen_videos WHERE line_key=$1 AND video_id=$2 FOR UPDATE',[c.line,seen.id])).rows[0]??null;
    const prior_state=await state();
    need(!prior_state||!String(prior_state.process_status).startsWith('处理中:'),'VIDEO_BUSY_OR_COMPLETE');
    const rows=(await pool.query("SELECT video_id FROM zenithjoy.leadgen_videos WHERE line_key=$1 AND discovery_metrics->>'run'=$2 LIMIT 101",[c.line,run])).rows;
    need(rows.length<limit||rows.some(r=>r.video_id===seen.id),'CANDIDATE_LIMIT');
    const write=await discovery.discoverMetricsRequest(pool,{...args,op:'discover'},opts);
    const readback=await discovery.discoverMetricsRequest(pool,{...args,op:'discover_readback'},opts);
    need(readback?.metrics_verified&&(prior_state?.process_status==='评论已采'?readback.handoff?.harvest_batch===prior_state.harvest_batch:readback.handoff?.harvest_batch===run)&&readback.handoff?.title===input.title,'VIDEO_READBACK');
    return {verified:true,video_id:seen.id,video_url:seen.video_url,title:input.title,keyword:input.keyword,likes:observation.likes,
      comment_total:observation.comment_total,metrics_digest:observation.digest,prior_state,written_state:await state(),write,readback};
  });
}
function boundedVideoRead(pool,scope,req){
  const seal=scope.metricsDigest ? " AND discovery_metrics->>'digest'=$10 AND discovery_metrics->'evidence'->>'sha256'=$11 AND discovery_metrics->'company_binding'->>'run_id'=$8" : '';
  return pool.query(`SELECT video_id,video_url,title,judgment_status,judgment_config,transcript,harvest_batch,process_status
    FROM zenithjoy.leadgen_videos WHERE line_key=$1 AND video_id=$2 AND harvest_batch=$3 AND process_status=$4
      AND discovery_metrics->>'run'=$5 AND discovery_metrics->'company_binding'->>'company_id'=$6
      AND discovery_metrics->'company_binding'->>'tenant_id'=$7 AND discovery_metrics->>'run_id'=$8
      AND discovery_metrics->'company_binding'->>'version'=$9 AND discovery_metrics->'company_binding'->>'line_key'=$1 ${seal} FOR UPDATE`,
  [scope.line,req.video_id,req.run,'处理中:'+req.run,scope.source_run,scope.company.company_id,scope.company.tenant_id,scope.source_run_id,String(scope.company.version),...(scope.metricsDigest?[scope.metricsDigest,scope.evidenceDigest]:[])]).then(({rows})=>{
    need(rows.length===1&&rows[0].video_url===videoUrl(req.video_id),'VIDEO_OWNERSHIP');return rows[0];
  });
}
async function qualification(ctx){
  const {input,binding,activityKey}=ctx;
  exact(input,['audio_action','transcript_action','video_before','video_after','frame_action','coverage','verdict','reason','quote','policy_quote']);
  const {scope,request}=await collection(ctx),rows=historyRows(ctx),id=request.video_id;
  const frozen=qualificationSourceDuration(binding.business,id);
  const before=await videoLink(ctx,input.video_before),after=await videoLink(ctx,input.video_after);
  need(before.id===id&&after.id===id,'RECORDING_VIDEO_MISMATCH');
  const frame=await original(ctx,input.frame_action,'png');
  const audio=await original(ctx,input.audio_action,'wav');
  const trans=readTranscription({binding,activityKey,actionName:input.transcript_action});
  need(trans.audio_action===input.audio_action&&trans.audio_sha256===audio.sha256,'RECORDING_COVERAGE');
  const audioIndex=act(rows,input.audio_action,'phone_record_audio'),frameIndex=act(rows,input.frame_action,'phone_screenshot');
  const start=act(rows,rows[audioIndex].args[0],'phone_record_start');
  const stop=rows.findIndex((r,i)=>i>start&&i<audioIndex&&r.kind==='phone_record_stop'&&r.args[0]===rows[start].action_name);
  const reopen=rows.findLastIndex((r,i)=>i<start&&r.kind==='phone_open_url');
  need(reopen>=0&&rows[reopen].sequence>before.sequence&&rows[reopen].args[0]===videoUrl(id)&&rows[start].args[1]===id
    &&start<frameIndex&&frameIndex<stop&&rows[audioIndex].sequence<after.detail_sequence,'RECORDING_ORDER');
  const quiet=new Set(['phone_tree','phone_screenshot','phone_foreground','phone_record_start','phone_record_status','phone_record_stop','phone_record_audio']);
  need(rows.slice(reopen+1,audioIndex+1).every(r=>quiet.has(r.kind)
    &&(r.kind!=='phone_record_start'||r.action_name===rows[start].action_name)
    &&(!['phone_record_status','phone_record_stop','phone_record_audio'].includes(r.kind)||r.args[0]===rows[start].action_name)),'RECORDING_INTERRUPTED');
  const afterIndex=rows.findIndex(r=>r.sequence===after.detail_sequence);
  need(rows.slice(audioIndex+1,afterIndex).every(r=>['phone_screenshot','phone_foreground','phone_tree','phone_record_frame'].includes(r.kind)),
    'POST_RECORDING_VIDEO_CHANGED');
  const {readPhoneRecording}=await import('../registered-phone-recording.mjs');
  const recording=await readPhoneRecording({binding,activityKey,startAction:rows[start].action_name,stopAction:rows[stop].action_name});
  need(typeof recording.media_sha256==='string'&&/^[a-f0-9]{64}$/.test(recording.media_sha256)&&recording.audio,'ORIGINAL_RECORDING');
  const {frames:coverage,observed}=await readCoverage(ctx,rows,recording,frozen);
  const sourceDuration=verifiedSourceDuration({observed,frozen,captureMax:binding.business.scope.qualification_input.coverage.capture_max_seconds,
    requested:Number(rows[start].args[0]),mediaSeconds:recording.duration_seconds,audioSeconds:trans.duration_seconds});
  const proof={coverage,source_duration_seconds:sourceDuration,duration_source:frozen===undefined?'native_player':'frozen_and_native_player',record_start_action:rows[start].action_name,record_stop_action:rows[stop].action_name,recording,
    audio_action:input.audio_action,transcript_action:input.transcript_action,frame_action:input.frame_action,
    audio_sha256:audio.sha256,transcript_sha256:hash(trans.text),duration_seconds:trans.duration_seconds,provider_receipt_sha256:trans.provider_receipt_sha256,
    frame_sha256:frame.sha256,before_detail_sha256:before.detail_digest,after_detail_sha256:after.detail_digest,
    video_id:id,video_before:input.video_before,video_after:input.video_after,run_id:binding.run_id,activity_key:activityKey};
  const proposal=Object.fromEntries(['verdict','reason','quote','policy_quote'].map(k=>[k,input[k]]));
  return atomic(ctx,async pool=>{
    const prior_state=await boundedVideoRead(pool,scope,request);
    const proof_sha256=hash(JSON.stringify(proof));
    const result=await writeQualification({pool,scope,request,proposal,transcript:trans.text,proof:{...proof,proof_sha256},prior:prior_state});
    const written_state=await boundedVideoRead(pool,scope,request);
    need(written_state.judgment_config.registered_proof.proof_sha256===proof_sha256&&written_state.judgment_status===proposal.verdict,'QUALIFICATION_READBACK');
    return {...result,prior_state,written_state,proof:{...proof,proof_sha256}};
  });
}
async function xmlComment(ctx,rows,id){
  const {input}=ctx;
  const panel=await original(ctx,input.panel_action),profile=await original(ctx,input.profile_action),returned=await original(ctx,input.returned_action);
  const rowIn=xml=>{
    const found=native.parseNativeCommentXml(xml).rows.filter(r=>!r.author&&r.nickname===input.nickname&&r.body===input.body);
    need(found.length===1,'COMMENT_AMBIGUOUS');return found[0];
  };
  const row=rowIn(panel),restored=rowIn(returned),uid=nativeField(profile,'uid');
  const check={nickname:row.nickname,douyinId:uid,commentBody:row.body};
  native.parseNative(profile,returned,check);
  const p=act(rows,input.panel_action,'phone_tree'),first=act(rows,input.profile_action,'phone_tree');
  need(first===p+2&&rows[p+1].kind==='phone_tap'&&JSON.stringify(rows[p+1].args)===JSON.stringify([row.x,row.y]),'COMMENT_AVATAR');
  const open=rows.findLastIndex((r,i)=>i<p&&r.kind==='phone_open_url');
  need(open>=0&&rows[open].args[0]===videoUrl(id),'COMMENT_SOURCE_OPEN');
  let openedPanel=false;
  for(let i=open+1;i<p;i++){
    if(['phone_tree','phone_foreground','phone_screenshot'].includes(rows[i].kind))continue;
    if(!openedPanel&&rows[i].kind==='phone_tap'&&rows[i-1].kind==='phone_tree'){
      nativeField(await original(ctx,rows[i-1].action_name),'comments',{point:rows[i].args});openedPanel=true;continue;
    }
    if(openedPanel&&rows[i].kind==='phone_swipe'&&rows[i-1].kind==='phone_tree'){
      const viewport=native.parseNativeCommentXml(await original(ctx,rows[i-1].action_name)).scroll_viewport;
      const [x,y,xx,yy]=rows[i].args.map(Number);
      need(viewport&&[x,xx].every(n=>n>=viewport.left&&n<viewport.right)&&[y,yy].every(n=>n>=viewport.top&&n<viewport.bottom),'COMMENT_SCROLL');
      continue;
    }
    need(false,'COMMENT_SOURCE_CHANGED');
  }
  need(openedPanel,'COMMENT_SOURCE_PANEL');
  const card=await verifyCopiedLink({...ctx,link:input.profile_link,profileIdentity:{uid,nickname:row.nickname}});
  need(/^https:\/\/v\.douyin\.com\/[A-Za-z0-9_-]+\/$/.test(card.url)&&rows[first].sequence<card.detail_sequence,'PROFILE_LINK_SCOPE');
  const reopen=act(rows,input.reopen_action,'phone_open_pasted_profile'),reopened=act(rows,input.reopened_profile_action,'phone_tree');
  const restoredIndex=act(rows,input.returned_action,'phone_tree');
  need(reopen>0&&rows[reopen-1].sequence===card.sequence&&rows[reopen].args[0]===input.profile_link.result
    &&reopened===reopen+1&&restoredIndex>reopened,'PROFILE_REOPEN');
  native.parseNative(await original(ctx,input.reopened_profile_action),returned,check);
  const passive=new Set(['phone_tree','phone_screenshot','phone_foreground','phone_back']);
  need(rows.slice(reopened+1,restoredIndex).every(r=>passive.has(r.kind)),'PROFILE_RETURN_CHANGED');
  const current=await videoLink(ctx,input.video_link);
  need(current.id===id&&current.detail_sequence>rows[restoredIndex].sequence,'COMMENT_RETURN_VIDEO');
  const leave=rows.filter(r=>r.sequence>rows[restoredIndex].sequence&&r.sequence<current.detail_sequence);
  need(leave.every(r=>passive.has(r.kind))&&leave.filter(r=>r.kind==='phone_back').length===1,'COMMENT_RETURN_STACK');
  return {uid,row,restored,card,current,first,profile,returned};
}
async function comment(ctx){
  const {input,binding,c}=ctx;
  exact(input,['panel_action','profile_action','profile_link','reopen_action','reopened_profile_action','returned_action','video_link','nickname','body',...(ctx.visual?['observations']:[])]);
  need(typeof input.nickname==='string'&&input.nickname.trim()&&input.nickname.length<=200&&typeof input.body==='string'
    &&input.body.trim()&&input.body.length<=8192,'COMMENT_SELECTION');
  const {request,scope}=await collection(ctx),rows=historyRows(ctx),id=request.video_id;
  const observed=ctx.visual?await visualComment(ctx,rows,id,videoLink):await xmlComment(ctx,rows,id);
  const {uid,row,restored,card,current,first,profile,returned}=observed;
  const businessLimit=binding.business.comment_limit;
  need(Number.isSafeInteger(businessLimit)&&businessLimit>0&&businessLimit<=100,'COMMENT_LIMIT');
  const excluded=own.loadOwnAccounts(ownConfig);
  return atomic(ctx,async pool=>{
    const video=await boundedVideoRead(pool,scope,request);
    need(video.judgment_status==='matched'&&video.judgment_config?.run_id===request.run,'QUALIFICATION_REQUIRED');
    const account=await config.readCollectionAccountBinding(pool,{lineKey:c.line,run:request.run,sourceRun:null});
    need(account.company_id===c.company_id&&account.tenant_id===c.tenant_id&&account.profile===c.profile
      &&account.device_serial===c.serial&&account.douyin_id===c.account&&account.douyin_id!==uid,'COMMENT_ACCOUNT');
    const snaps=(await pool.query(`SELECT snapshot FROM zenithjoy.company_config_runs WHERE run_id=$1 AND company_id=$2 AND tenant_id=$3 AND version=$4`,
      [request.run,c.company_id,c.tenant_id,c.verification.policy_version])).rows;
    const accounts=snaps[0]?.snapshot?.runtime_config?.platform_accounts;
    need(snaps.length===1&&Array.isArray(accounts)&&!accounts.some(a=>a.platform==='douyin'&&a.douyin_id===uid)
      &&!own.isOwnAccount(row.nickname,uid,excluded),'OWN_ACCOUNT');
    const existing=(await pool.query('SELECT id,douyin_id,comment_body,source_video_url FROM zenithjoy.leadgen_comments WHERE line_key=$1 AND harvest_batch=$2 LIMIT 101',[c.line,request.run])).rows;
    need(existing.length<businessLimit||existing.some(r=>r.douyin_id===uid&&r.comment_body===row.body&&r.source_video_url===video.video_url),'COMMENT_LIMIT');
    const stem=request.run+'-v'+id+'-collection',ordinal=rows[first].sequence;
    const target={line_key:c.line,run:request.run,source_run:null,profile:c.profile,video_id:id,video_url:video.video_url,douyin_id:uid,nickname:row.nickname,
      comment_body_sha256:hash(row.body),comment_encoding:'canonical',profile_eid:stem+'-person'+ordinal+'-t1',video_identity_eid:stem+'-after-card'+ordinal};
    let recipient;
    if(ctx.visual){
      recipient=observed.recipient(account,target);
    }else{
      const fingerprint=hash(JSON.stringify([request.run,id,uid,row.body,hash(profile),hash(returned),card.url]));
      const receipt_id=[fingerprint.slice(0,8),fingerprint.slice(8,12),'4'+fingerprint.slice(13,16),'8'+fingerprint.slice(17,20),fingerprint.slice(20,32)].join('-');
      const raw={profile,returned};recipient={version:1,receipt_id,status:'verified',scope:target,company_binding:account,
        raw,sha256:{profile:hash(profile),returned:hash(returned)},video_identity:{verified:true,content_type:'video',expected_video_id:id,observed_video_id:current.id,
          evidence_id:target.video_identity_eid},observed_at:current.observed_at,registered_actions:{...input,profile_sha256:hash(profile),reopened_sha256:hash(await original(ctx,input.reopened_profile_action))}};
    }
    const receiptId=recipient.receipt_id;
    native.validateEvidence(recipient,{...target,comment_body:row.body,profile_url:card.url},{companyBinding:account});
    const record={nickname:row.nickname,douyinId:uid,commentBody:row.body,commentTime:restored.time,region:restored.region,
      profileUrl:card.url,sourceVideo:video.title,sourceVideoUrl:video.video_url,recipientEvidence:recipient};
    const prepared=await committed.prepareNewCommentMetadata(record,video,{lineKey:c.line,run:request.run,binding:account});
    const write=await db.upsertComment(pool,{...prepared,lineKey:c.line,harvestBatch:request.run});
    const matches=(await pool.query("SELECT id,recipient_evidence FROM zenithjoy.leadgen_comments WHERE line_key=$1 AND dedup_key=$2 AND harvest_batch=$3 AND source_video_url=$4 AND douyin_id=$5 AND comment_body=$6 AND profile_url=$7",
      [c.line,write.dedupKey,request.run,video.video_url,uid,row.body,card.url])).rows;
    need(matches.length===1&&matches[0].recipient_evidence?.receipt_id===receiptId,'COMMENT_READBACK');
    const readback=await committed.certificationReadback(pool,{...request,comment_id:matches[0].id},{lineKey:c.line});
    need(readback.verified&&readback.video_id===id&&readback.douyin_id===uid,'COMMENT_READBACK');
    return {verified:true,comment_id:readback.id,video_id:id,profile_url:card.url,recipient_evidence_sha256:committed.metadataSnapshotHash(matches[0].recipient_evidence),write,readback};
  });
}
export function createVideoEvidence({readArtifact=readPhoneArtifact,readHistory=readPhoneActivityHistory,readVisual,readRecipientKey}={}){
 return async function invoke(request){
  const handlers={video_commit:video,qualification_commit:qualification,comment_commit:comment};
  need(Object.hasOwn(handlers,request.kind),'CAPABILITY');
  const c=activeScope(request);
  const visual=request.binding.business?.observation_mode==='vision_only';

  const {binding,activityKey}=request;
  const ctx={...request,c,visual,readArtifact,readVisual,readRecipientKey,history:readHistory({binding,activityKey})};
  return handlers[request.kind](ctx);
 };
}
export const invokeVideoEvidence=createVideoEvidence();
