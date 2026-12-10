import { isDeepStrictEqual } from 'node:util';
import company from './company-config-lib.js';
import partial from './leadgen-committed-partial.js';
import policy from './leadgen-policy-review.js';
import bridge from './lead-record-outbox.js';
import { checkCompany, exact, need, scoreScope, uuid } from './registered-activity/business-scope.mjs';
import { scoringData } from './registered-activity/scoring-data.mjs';
import { openOrders } from './registered-activity/order-record-access.mjs';

function boundInput(context, frozen, principal) {
  need(uuid.test(principal.task_id) && uuid.test(principal.run_id) && uuid.test(principal.tenant_id)
    && principal.tenant_id===context.tenant_id && typeof principal.machine_id==='string' && principal.machine_id.length>0,'SCORING_OWNER');
  return {line:context.line, run:principal.run_id, source_run:null, limit:1,
    ...scoreScope({run_id:principal.run_id,business:frozen.business})};
}

function identityFor(operation, principal, id) {
  return {capability:operation, task_id:principal.task_id,run_id:principal.run_id,action_id:operation+'.'+id,
    attempt:1,activity_key:'scoring',tool_action:operation};
}

function checkSnapshot(snapshot, context) {
  need(snapshot.company_id===context.company_id && snapshot.tenant_id===context.tenant_id
    && snapshot.version===context.verification.policy_version && snapshot.policy_id===context.verification.policy_id,'SCORING_COMPANY');
}

async function scoreFact(pool, context, principal, bound) {
  const {snapshot}=await partial.readFrozen(pool,bound.line,bound.run);
  checkSnapshot(snapshot,context);
  const [row]=await partial.admittedRows(pool,{lineKey:bound.line,run:bound.run,ids:bound.ids});
  need(row?.id===bound.ids[0] && row.harvest_batch===bound.sources[row.id]
    && isDeepStrictEqual(row.judgment_config?.model_audit?.agent_identity,identityFor('score_submit',principal,row.id))
    && policy.verifyStoredScore(row,snapshot).status==='pass','SCORING_RECEIPT');
  return {row,snapshot};
}

async function delivery(pool, context, principal, bound) {
  const {row,snapshot}=await scoreFact(pool,context,principal,bound);
  need(row.process_status==='已分拣','SCORING_MARK_INCOMPLETE');
  const {rows}=await pool.query(`SELECT o.*,l.douyin_id AS lead_account
    FROM zenithjoy.leadgen_bridge_outbox o LEFT JOIN zenithjoy.leadgen_leads l
    ON l.id=o.lead_id AND l.line_key=o.line_key WHERE o.line_key=$1 AND o.comment_id=$2`,[bound.line,row.id]);
  if (row.relevance==='不相关') {
    need(rows.length===0,'SCORING_OUTBOX_CONFLICT');
    return {row,outbox:null};
  }
  const [outbox]=rows, payload=outbox?.payload;
  need(rows.length===1 && outbox.run_tag===bound.run && outbox.lead_account===row.douyin_id && outbox.source_run===null
    && outbox.qualification_status==='passed' && payload && payload.run===bound.run && payload.scoring_run===bound.run
    && payload.comment_id===row.id && payload.comment_run===row.harvest_batch && payload.lead_id===outbox.lead_id
    && payload.target_douyin_id===row.douyin_id && payload.source_video_url===row.source_video_url
    && bridge.frozenQualification(payload,snapshot) && bridge.digest(payload)===outbox.payload_sha256,'SCORING_OUTBOX_CONFLICT');
  return {row,outbox};
}

export async function performScoring(pool,context,frozen,principal,request,{revalidate,orders=openOrders}={}) {
  exact(request,['operation','input']);
  const {operation,input}=request;
  need(['score_input','score_submit','mark_leads','bridge_outreach'].includes(operation),'SCORING_OPERATION');
  exact(input,operation==='score_submit'?['input_sha256','score']:[]);
  const bound=boundInput(context,frozen,principal);
  async function active() {
    need(Number.isSafeInteger(frozen.deadline) && Date.now()<frozen.deadline,'SCORING_DEADLINE');
    await revalidate();
  }
  await active();
  await checkCompany(pool,context);
  if (operation==='score_input') {
    const snapshot=await company.freezeCompanyConfig(pool,{lineHint:bound.line,runId:bound.run,sourceRun:null,step:'103'});
    checkSnapshot(snapshot,context);
  }
  const {snapshot}=await partial.readFrozen(pool,bound.line,bound.run);
  checkSnapshot(snapshot,context);
  await active();
  if (operation==='bridge_outreach') {
    const {outbox}=await delivery(pool,context,principal,bound);
    if(!outbox) return {verified:true,state:'not_applicable'};
    const api=await orders(context,frozen.deadline);
    const client={all:opts=>api.all(opts),fields:()=>api.fields(),post:async fields=>{await active();return api.post(fields);}};
    return scoringData(pool,{op:operation,line:bound.line,run:bound.run,source_run:null,
      limit:1,comment_ids:bound.ids,remaining_ms:frozen.deadline-Date.now()},{client,boundScore:bound});
  }
  if (operation==='mark_leads') await scoreFact(pool,context,principal,bound);
  return scoringData(pool,{op:operation,...bound,...input},{execution:{task_id:principal.task_id,run_id:bound.run,
    run:bound.run,line:bound.line,registered_capability:operation},agentScoreIdentity:identityFor(operation,principal,bound.ids[0])});
}

export async function readScoring(pool,context,frozen,principal,{orders=openOrders}={}) {
  const bound=boundInput(context,frozen,principal), client=await pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await checkCompany(client,context);
    const {row,outbox}=await delivery(client,context,principal,bound);
    if(outbox) {
      need(['confirmed','protected'].includes(outbox.state) && /^rec[A-Za-z0-9]{6,40}$/.test(outbox.feishu_record_id),'SCORING_DELIVERY_INCOMPLETE');
      const api=await orders(context,frozen.cleanup_deadline_ms??frozen.deadline);
      const record=await api.get(outbox.feishu_record_id);
      need(record?.record_id===outbox.feishu_record_id && (outbox.state==='confirmed'?bridge.fieldsMatch(outbox,record):
        String(record.fields?.['抖音号']??'').trim().toLowerCase()===row.douyin_id.toLowerCase()),'SCORING_ORIGINAL_ORDER');
    }
    await client.query('COMMIT');
    return {task_id:principal.task_id,run_id:principal.run_id,verified:true,comment_id:row.id,source_run:row.harvest_batch,
      relevance:row.relevance,grade:row.intent_grade,lead_id:outbox?.lead_id??null,state:outbox?.state??'not_applicable',record_id:outbox?.feishu_record_id??null};
  } catch(error) {
    await client.query('ROLLBACK').catch(()=>{});
    throw error;
  } finally {client.release();}
}
