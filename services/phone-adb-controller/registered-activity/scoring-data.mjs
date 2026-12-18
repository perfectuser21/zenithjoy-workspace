import agentScore from '../leadgen-agent-score.js';
import admission from '../leadgen-committed-partial.js';
import db from '../leadgen-db-lib.js';
import policy from '../leadgen-policy-review.js';
import bridge from '../lead-record-outbox.js';
import {need} from './business-scope.mjs';

async function transaction(pool,work){
  const client=await pool.connect();
  try{await client.query('BEGIN');const result=await work(client);await client.query('COMMIT');return result;}
  catch(e){await client.query('ROLLBACK').catch(()=>{});throw e;}
  finally{client.release();}
}
async function storedScore(client,input){
  const lineKey=input.line,run=input.run,id=input.ids[0];
  const [row]=await admission.admittedRows(client,{lineKey,run,ids:[id]});
  const {snapshot}=await admission.readFrozen(client,lineKey,run);
  need(row?.harvest_batch===input.sources[id] && row?.judgment_config?.run_id===run
    && policy.verifyStoredScore(row,snapshot).status==='pass','STORED_SCORE_REQUIRED');
  return {row,snapshot};
}
async function mark(client,input) {
  const lineKey=input.line,run=input.run,id=input.ids[0];
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',['leadgen-people:'+lineKey]);
  const locked=await client.query('SELECT id FROM zenithjoy.leadgen_comments WHERE line_key=$1 AND id=$2 FOR UPDATE',[lineKey,id]);
  need(locked.rows.length===1,'COMMENT_MISSING');
  const {row,snapshot}=await storedScore(client,input);
  if(row.process_status==='已分拣'){
    const existing=await client.query('SELECT lead_id FROM zenithjoy.leadgen_bridge_outbox WHERE line_key=$1 AND run_tag=$2 AND comment_id=$3',[lineKey,run,id]);
    need(existing.rows.length===(row.relevance==='相关'?1:0),'MARK_READBACK');
    return {ids:[id],lead_ids:existing.rows.map(r=>r.lead_id),already_committed:true};
  }
  need(row.process_status==='待分拣','MARK_STATE');
  const leadIds=[];
  if(row.relevance==='相关'){
    const lead=await db.upsertLead(client,{lineKey,nickname:row.nickname,douyinId:row.douyin_id,profileUrl:row.profile_url,
      commentBody:row.comment_body,sourceVideo:row.source_video,aiJudgmentReason:'['+row.intent_grade+'] '+row.judgment_reason});
    const intent=await bridge.enqueueBridge(client,{lineKey,run,sourceRun:null,comment:row,lead,config:snapshot,committed_partial_ids:[id]});
    need(intent.qualification.status==='passed','RECIPIENT_NOT_VERIFIED');
    const existing=await client.query('SELECT lead_id,qualification_status FROM zenithjoy.leadgen_bridge_outbox WHERE line_key=$1 AND run_tag=$2 AND comment_id=$3',
      [lineKey,run,id]);
    need(existing.rows.length===1 && existing.rows[0].lead_id===lead.id && existing.rows[0].qualification_status==='passed','OUTBOX_CHANGED');
    leadIds.push(lead.id);
  }
  const update=await db.markCommentJudgment(client,{lineKey,dedupKey:row.dedup_key,relevance:row.relevance,intentGrade:row.intent_grade,reason:row.judgment_reason});
  need(update.rowCount===1,'MARK_WRITEBACK');
  return {ids:[id],lead_ids:leadIds,marked:1};
}
export async function scoringData(pool,input,options){
  const scope={partialIds:input.committed_partial_ids,identity:options.agentScoreIdentity,execution:options.execution};
  if(input.op==='score_input')return agentScore.scoreInput(pool,input,scope);
  if(input.op==='score_submit')return transaction(pool,client=>agentScore.scoreSubmit(client,input,scope));
  if(input.op==='mark_leads')return transaction(pool,client=>mark(client,input));
  need(input.op==='bridge_outreach','SCORE_OPERATION');
  const {boundScore,client}=options;
  return bridge.bridgeOutreach(pool,input,{client,reviewPolicy:async(db,line,id,reference)=>{
    need(line===boundScore.line && id===boundScore.ids[0] && reference.run===boundScore.run
      && reference.scoring_run===boundScore.run && reference.source_run===boundScore.sources[id],'OUTBOX_SCOPE');
    const {row,snapshot}=await storedScore(db,boundScore);
    need(reference.source_video===row.source_video && reference.source_video_url===row.source_video_url,'OUTBOX_SCOPE');
    return policy.verifyStoredScore(row,snapshot);
  }});
}
