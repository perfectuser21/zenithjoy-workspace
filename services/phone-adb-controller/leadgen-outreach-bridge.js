'use strict';
const {routeOf}=require('./line-routes.js');
const {txt}=require('./next-outreach-lib.js');
const {validateOutreachScope,matchesOutbox}=require('./leadgen-outreach-scope.js');
const {digest,enqueueBridge,bridgeOutreach:dispatch,bridgeMarker,nativeIntent,fieldsMatch,buildOrderFields,
  collectionBinding,matchesRequestedSource,frozenQualification}=require('./lead-record-outbox.js');
function bridgeOutreach(pool,input,deps={}){
  return dispatch(pool,input,{...deps,reviewPolicy:deps.reviewPolicy||((...args)=>require('./leadgen-queue.js').reviewBoundComment(...args))});
}
module.exports={digest,enqueueBridge,bridgeOutreach,bridgeMarker,nativeIntent,fieldsMatch,buildOrderFields};
async function eligibleOrders(route,all,input,{pool,freezeCompanyConfig,reviewPolicy}={}){
 if(!pool)throw Error('BRIDGE_PG_AUTHORITY_MISSING');
 {
  const scope=input.outreach_scope?validateOutreachScope(input.outreach_scope,{line_key:route.key,run_tag:input.run,profile:input.profile}):null;
  const snapshot=await (freezeCompanyConfig||require('./company-config-lib.js').freezeCompanyConfig)(pool,{lineHint:route.key,runId:input.run,step:'104'});
  if(scope&&snapshot.company_id!==scope.company_id)throw Error('OUTREACH_SCOPE_COMPANY_MISMATCH');
  if(scope&&(all.length!==1||all[0]?.record_id!==scope.record_id))throw Error('OUTREACH_SCOPE_ORDER_MISMATCH');
  const ids=all.map(r=>r.record_id);if(ids.length>3000)throw Error('BRIDGE_ORDER_SCOPE_EXCEEDED');
  const rows=scope?(await pool.query("SELECT * FROM zenithjoy.leadgen_bridge_outbox WHERE line_key=$1 AND state='confirmed' AND qualification_status='passed' AND feishu_record_id=$2 AND comment_id=$3",[route.key,scope.record_id,scope.comment_id])).rows
   :ids.length?(await pool.query("SELECT * FROM zenithjoy.leadgen_bridge_outbox WHERE line_key=$1 AND state='confirmed' AND qualification_status='passed' AND feishu_record_id=ANY($2::text[])",[route.key,ids])).rows:[];
  if(scope&&rows.length!==1)return [];
  const allowed=[];
  for(const row of rows){try{
   if(scope?!matchesOutbox(scope,row):rows.filter(other=>other.feishu_record_id===row.feishu_record_id).length!==1)continue;
   const companyBinding=await collectionBinding(pool,row.payload?.line_key,row.payload?.comment_run,row.payload?.recipient_evidence);
   const p=nativeIntent(row,{companyBinding});if(input.run===p.run||input.run===p.scoring_run||!frozenQualification(p,snapshot))continue;
   const policy=await (reviewPolicy||((...args)=>require('./leadgen-queue.js').reviewBoundComment(...args)))(pool,route.key,p.comment_id,
     {run:p.run,scoring_run:p.scoring_run,source_run:p.comment_run,source_video:p.source_video,source_video_url:p.source_video_url,...(p.committed_partial_ids?{committed_partial_ids:p.committed_partial_ids}:{})});
   if(policy.status!=='pass')continue;
   if(!row.fields||digest(row.fields)!==row.fields_sha256)continue;
   const found=all.filter(r=>r.record_id===row.feishu_record_id);if(found.length===1&&fieldsMatch(row,found[0]))allowed.push(row.feishu_record_id);
  }catch{/* 旧/错scope/缺native证明均不ready，不改原记录。 */}}
  return allowed;
 }
}
module.exports.eligibleOrders=eligibleOrders;

async function resolveConfirmedOutreachScope(pool,{line,order_id,run,profile,serial,company}){
 const route=routeOf(line);
 if(!pool||!/^rec[A-Za-z0-9]{6,40}$/.test(order_id??'')||!company?.company_id||!company.tenant_id
   ||!Number.isSafeInteger(company.version)||!company.policy_id)throw Error('OUTREACH_ORDER_BINDING');
 const {rows}=await pool.query("SELECT * FROM zenithjoy.leadgen_bridge_outbox WHERE line_key=$1 AND feishu_record_id=$2", [route.key,order_id]);
 if(rows.length!==1)throw Error('OUTREACH_ORDER_BINDING');
 const row=rows[0];
 let intent;
 try{
  const binding=await collectionBinding(pool,row.payload?.line_key,row.payload?.comment_run,row.payload?.recipient_evidence);
  intent=nativeIntent(row,{companyBinding:binding});
 }
 catch{throw Error('OUTREACH_ORDER_BINDING');}
 const scope=validateOutreachScope({schema_version:1,record_id:order_id,comment_id:row.comment_id,
  company_id:company.company_id,source_run:row.source_run,mark_run:row.run_tag,target_douyin_id:intent.target_douyin_id,
  line_key:route.key,run_tag:run,profile,serial});
 if(!matchesOutbox(scope,row)||!frozenQualification(intent,company)||!row.fields||digest(row.fields)!==row.fields_sha256
  ||run===intent.run||run===intent.scoring_run)throw Error('OUTREACH_ORDER_BINDING');
 return scope;
}
module.exports.resolveConfirmedOutreachScope=resolveConfirmedOutreachScope;


async function reviewPreparedOrder(route,record,{pool,run,scope,freezeCompanyConfig,reviewPolicy}={}){
 if(!pool||!record?.record_id||!run)return false;
 if(scope)validateOutreachScope(scope,{record_id:record.record_id,line_key:route.key,run_tag:run});
 const rows=scope?(await pool.query("SELECT * FROM zenithjoy.leadgen_bridge_outbox WHERE line_key=$1 AND state='confirmed' AND qualification_status='passed' AND feishu_record_id=$2 AND comment_id=$3",[route.key,scope.record_id,scope.comment_id])).rows
  :(await pool.query("SELECT * FROM zenithjoy.leadgen_bridge_outbox WHERE line_key=$1 AND state='confirmed' AND qualification_status='passed' AND feishu_record_id=$2",[route.key,record.record_id])).rows;
 if(rows.length!==1)return false;
 try{
  if(scope&&!matchesOutbox(scope,rows[0]))return false;
  const companyBinding=await collectionBinding(pool,rows[0].payload?.line_key,rows[0].payload?.comment_run,rows[0].payload?.recipient_evidence);
  const p=nativeIntent(rows[0],{companyBinding});
  const snapshot=await (freezeCompanyConfig||require('./company-config-lib.js').freezeCompanyConfig)(pool,{lineHint:route.key,runId:run,step:'104'});
  if(scope&&snapshot.company_id!==scope.company_id||run===p.run||run===p.scoring_run||!frozenQualification(p,snapshot))return false;
  if(txt(record.fields?.['抖音号']).toLowerCase()!==String(p.target_douyin_id).toLowerCase()
    ||txt(record.fields?.['主页链接'])!==p.profile_url)return false;
  const policy=await (reviewPolicy||((...args)=>require('./leadgen-queue.js').reviewBoundComment(...args)))(pool,route.key,p.comment_id,
    {run:p.run,scoring_run:p.scoring_run,source_run:p.comment_run,source_video:p.source_video,source_video_url:p.source_video_url,...(p.committed_partial_ids?{committed_partial_ids:p.committed_partial_ids}:{})});
  return policy.status==='pass';
 }catch{return false;}
}
module.exports.reviewPreparedOrder=reviewPreparedOrder;

async function readbackBridge(pool,input,{verifyRecipient}={}){
 const route=routeOf(input.line),ids=input.ids;
 if(!Array.isArray(ids)||ids.length>50||new Set(ids).size!==ids.length||ids.some(id=>!/^[-a-zA-Z0-9]{1,80}$/.test(id)))throw Error('BRIDGE_READBACK_IDS_INVALID');
 const rows=ids.length?(await pool.query('SELECT * FROM zenithjoy.leadgen_bridge_outbox WHERE line_key=$1 AND id=ANY($2::uuid[])',[route.key,ids])).rows:[];
 let failures=0;
 for(const id of ids){const found=rows.filter(r=>r.id===id);if(found.length!==1){failures++;continue;}const row=found[0],p=row.payload;
  if(!matchesRequestedSource(row,input.source_run)||!p||row.line_key!==route.key||p.line_key!==route.key||digest(p)!==row.payload_sha256||!['confirmed','protected','excluded','unknown'].includes(row.state)||p.qualification?.status!==row.qualification_status){failures++;continue;}
  if(row.state==='confirmed'){try{nativeIntent(row,{companyBinding:await collectionBinding(pool,p.line_key,p.comment_run,p.recipient_evidence),verifyRecipient});}catch{failures++;continue;}if(!/^rec[A-Za-z0-9]{6,40}$/.test(row.feishu_record_id||'')||!row.fields||digest(row.fields)!==row.fields_sha256){failures++;continue;}}
  if(row.state==='excluded'&&row.qualification_status!=='excluded')failures++;
 }
 return {verified:failures===0,failures,ids,states:Object.fromEntries(rows.map(r=>[r.id,r.state]))};
}
module.exports.readbackBridge=readbackBridge;
