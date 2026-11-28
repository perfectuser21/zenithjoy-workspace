"use strict";
// 标人事务保存桥接意图；没有原生主页证明的旧数据保守unknown，不能以等级冒资格。
const crypto=require('node:crypto');
async function collectionBinding(pool,lineKey,run,recipient){
 if(recipient?.company_binding===undefined)return undefined;
 return require('./company-config-lib.js').readCollectionAccountBinding(pool,{lineKey,run,sourceRun:recipient.scope?.source_run});
}
async function enqueueBridge(client,{lineKey,run,sourceRun,comment,lead,config,committed_partial_ids},deps={}){
 if(!lead?.id||!comment?.id||comment.line_key!==lineKey)throw Error('BRIDGE_IDENTITY_INVALID');
 const mapped=(await client.query('SELECT id,line_key,douyin_id FROM zenithjoy.leadgen_leads WHERE line_key=$1 AND id=$2',[lineKey,lead.id])).rows;
 const leadIdentity=mapped.length===1?mapped[0]:null;
 let companyBinding,sourceUnknown=false;
 try{companyBinding=await collectionBinding(client,lineKey,comment.harvest_batch,comment.recipient_evidence);}catch{sourceUnknown=true;}
 let qualification=sourceUnknown?{status:'unknown',reason:'frozen_collection_binding_missing_or_invalid',model_call_count:0}
   :await (deps.qualifyRecipient||require('./judge-recipient.js').qualifyRecipientFromScore)(comment,config,{companyBinding});
 if(!['passed','excluded','unknown'].includes(qualification?.status))throw Error('BRIDGE_QUALIFICATION_INVALID');
 if(qualification.status==='passed'&&(!leadIdentity||leadIdentity.id!==lead.id||leadIdentity.line_key!==lineKey||leadIdentity.douyin_id!==comment.douyin_id))qualification={...qualification,status:'unknown',reason:'lead_identity_mapping_unverified'};
 if(committed_partial_ids!==undefined&&(!Array.isArray(committed_partial_ids)||committed_partial_ids.length!==1||committed_partial_ids[0]!==comment.id))throw Error('BRIDGE_COMMITTED_SCOPE_INVALID');
 const intent={...(committed_partial_ids?{committed_partial_ids}:{}),version:1,line_key:lineKey,run,scoring_run:comment.judgment_config?.run_id,source_run:sourceRun,comment_run:comment.harvest_batch,comment_id:comment.id,lead_id:lead.id,lead_identity:leadIdentity,
   target_douyin_id:comment.douyin_id,nickname:comment.nickname,comment_body:comment.comment_body,
   profile_url:comment.profile_url,source_video:comment.source_video,source_video_url:comment.source_video_url,
   collected_at:comment.collected_at,intent_grade:comment.intent_grade,judgment_reason:comment.judgment_reason,profile_ip:comment.profile_ip,region:comment.region,comment_time:comment.comment_time,recipient_evidence:comment.recipient_evidence||null,qualification};
 const payload=JSON.stringify(intent),sha=digest(intent);
 await client.query(`INSERT INTO zenithjoy.leadgen_bridge_outbox(line_key,comment_id,lead_id,run_tag,source_run,payload,payload_sha256,qualification_status)
  VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,$8) ON CONFLICT(line_key,comment_id) DO NOTHING`,
 [lineKey,comment.id,lead.id,run,sourceRun,payload,sha,qualification.status]);
 return intent;
}
module.exports={enqueueBridge};
const {routeOf}=require('./line-routes.js');
const {buildLeadCoreFields}=require('./lead-fields-lib.js');
const {txt}=require('./next-outreach-lib.js');
const {validateOutreachScope,matchesOutbox}=require('./leadgen-outreach-scope.js');
const evidence=require('./queued-recipient-evidence.js');
const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
// JSONB不保留输入键序；先按JSON语义规范化，再递归排序，值/数组顺序仍严格。
const digest=v=>crypto.createHash('sha256').update(JSON.stringify(canonical(JSON.parse(JSON.stringify(v))))).digest('hex');
function bridgeMarker(row){return `[103 bridge:${row.id}:${row.payload_sha256}]`;}
function matchesRequestedSource(row,sourceRun){return sourceRun==null||row.source_run===sourceRun&&row.payload?.source_run===sourceRun&&row.payload?.comment_run===sourceRun;}
function frozenQualification(p,snapshot){const q=p.qualification;return q?.company_id===snapshot.company_id&&String(q.company_version)===String(snapshot.version)&&typeof q.tenant_id==='string'&&q.tenant_id!==''&&q.tenant_id===snapshot.tenant_id&&typeof q.policy_id==='string'&&q.policy_id!==''&&q.policy_id===(snapshot.policy_id||snapshot.runtime_config?.policy_id);}
function nativeIntent(row,{companyBinding,verifyRecipient=evidence.validateEvidence}={}){
 const p=row.payload;
 if(!p||row.line_key!==p.line_key||row.run_tag!==p.run||!p.scoring_run||digest(p)!==row.payload_sha256||p.qualification?.status!=='passed'||row.qualification_status!=='passed')throw Error('BRIDGE_INTENT_INVALID');
 if(companyBinding&&(p.qualification.company_id!==companyBinding.company_id||p.qualification.tenant_id!==companyBinding.tenant_id))throw Error('BRIDGE_COMPANY_SOURCE_INVALID');
 if(!p.lead_identity||p.lead_identity.id!==p.lead_id||p.lead_identity.line_key!==p.line_key||p.lead_identity.douyin_id!==p.target_douyin_id)throw Error('BRIDGE_LEAD_IDENTITY_INVALID');
 if(!p.profile_url||!/^https:\/\/(?:www|v)\.douyin\.com\/[A-Za-z0-9._/-]+$/.test(p.profile_url))throw Error('BRIDGE_PROFILE_LINK_MISSING');
 verifyRecipient(p.recipient_evidence,{line_key:p.line_key,run:p.comment_run,douyin_id:p.target_douyin_id,nickname:p.nickname,comment_body:p.comment_body,comment_body_sha256:evidence.hash(p.comment_body),video_url:p.source_video_url},{companyBinding});
 return p;
}
function fieldsMatch(row,record){
 const expected=row.fields;if(!expected||digest(expected)!==row.fields_sha256||!record?.fields||txt(record.fields['合规核验状态'])!==bridgeMarker(row)||txt(record.fields['抖音号']).toLowerCase()!==String(row.payload.target_douyin_id).toLowerCase())return false;
 return Object.entries(expected).every(([k,v])=>txt(record.fields[k])===String(v));
}
function buildOrderFields(row,route,types,options){
 const p=nativeIntent(row,options),created=Date.parse(p.collected_at);
 if(!Number.isFinite(created)||!types.some(t=>t.field_name==='采集时间'))throw Error('BRIDGE_FIELD_TYPES_MISSING');
 const time=types.find(t=>t.field_name==='采集时间').type===5?created:new Date(created+8*3600e3).toISOString().replace('T',' ').slice(0,16);
 return {'抖音获客-线索表':p.nickname,...buildLeadCoreFields({nick:p.nickname,dyid:p.target_douyin_id,purl:p.profile_url,comment:p.comment_body,video:p.source_video,vurl:p.source_video_url}),
 'IP属地':p.profile_ip||p.region||'','留言时间':p.comment_time||'','业务线':route.line,'关键词层级':route.tier||'','搜索意图':route.intent||'','目标人群':route.audience||'',
 'AI判断理由':`[${p.intent_grade}级] `+(p.judgment_reason||''),'状态':'待触达','发送状态':'未发送','搜索账号':'池转入(自动判定)','采集时间':time,'合规核验状态':bridgeMarker(row)};
}
async function bridgeOutreach(pool,input,{client,lock,freezeCompanyConfig,reviewPolicy,verifyRecipient}={}){
 const exactIds=Object.hasOwn(input,'comment_ids')?input.comment_ids:null;
 if(Object.hasOwn(input,'comment_ids')&&(!Array.isArray(exactIds)||exactIds.length>50||new Set(exactIds).size!==exactIds.length||exactIds.some(id=>typeof id!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id))))throw Error('BRIDGE_COMMENT_IDS_INVALID');
 if(exactIds?.length===0)return {published:0,protected:0,excluded:0,unknown:0,ids:[],comment_ids:[],verified:true};
 const deadlineAt=Date.now()+Math.max(1,Math.min(165000,Number(input.remaining_ms)||165000));
 const route=routeOf(input.line),outreach=require('./leadgen-outreach-orders.js'),sourceRun=input.source_run??null;
 return (lock||outreach.withOrderLock)(route.key,async()=>{
  const snapshot=await (freezeCompanyConfig||require('./company-config-lib.js').freezeCompanyConfig)(pool,{lineHint:route.key,runId:input.run,sourceRun:input.source_run,step:'103'});
  const result={published:0,protected:0,excluded:0,unknown:0,ids:[],verified:true};
  const limit=Math.max(1,Math.min(50,Number(input.limit)||10));
  const rows=(await pool.query(`SELECT * FROM zenithjoy.leadgen_bridge_outbox WHERE line_key=$1 AND ($3::text IS NULL OR source_run=$3) AND (state IN ('pending','attempted') OR (state='unknown' AND attempted_at IS NOT NULL)) ${exactIds?'AND comment_id=ANY($4::uuid[])':''} ORDER BY CASE WHEN state='pending' THEN 0 ELSE 1 END,created_at,id LIMIT $2`,[route.key,1000,sourceRun,...(exactIds?[exactIds]:[])])).rows;
  let api=client,handled=0;
  for(const row of rows){if(handled>=limit)break;
   if(exactIds&&!exactIds.includes(row.comment_id)){result.unknown++;result.verified=false;continue;}
   if(Date.now()>=deadlineAt){result.verified=false;result.unknown++;break;}
   if(!matchesRequestedSource(row,sourceRun)){result.unknown++;result.verified=false;continue;}
   if(row.qualification_status!=='passed'){
    const excluded=row.qualification_status==='excluded';await pool.query('UPDATE zenithjoy.leadgen_bridge_outbox SET state=$3,updated_at=now() WHERE line_key=$1 AND id=$2',[route.key,row.id,excluded?'excluded':'unknown']);
    result.ids.push(row.id);handled++;result[excluded?'excluded':'unknown']++;continue;
   }
   const p=row.payload;
   const policy=await (reviewPolicy||((...args)=>require('./leadgen-queue.js').reviewBoundComment(...args)))(pool,route.key,p?.comment_id,
     {run:p?.run,scoring_run:p?.scoring_run,source_run:p?.comment_run,source_video:p?.source_video,source_video_url:p?.source_video_url,...(p?.committed_partial_ids?{committed_partial_ids:p.committed_partial_ids}:{})});
   if(policy.status!=='pass'){result.unknown++;result.verified=false;continue;}
   let companyBinding;
   try{companyBinding=await collectionBinding(pool,row.payload?.line_key,row.payload?.comment_run,row.payload?.recipient_evidence);const p=nativeIntent(row,{companyBinding,verifyRecipient});if(!frozenQualification(p,snapshot))throw Error('BRIDGE_POLICY_STALE');}catch{result.unknown++;result.verified=false;continue;}
   if(!api)api=await outreach.orderClient(route,{deadlineAt});
   let all;try{all=await api.all({deadlineAt});}catch{result.unknown++;result.verified=false;continue;}
   const found=all.filter(r=>txt(r.fields?.['合规核验状态'])===bridgeMarker(row));
   if(found.length){
    if(found.length===1&&fieldsMatch(row,found[0])){await pool.query("UPDATE zenithjoy.leadgen_bridge_outbox SET state='confirmed',feishu_record_id=$3,updated_at=now() WHERE line_key=$1 AND id=$2",[route.key,row.id,found[0].record_id]);result.ids.push(row.id);handled++;result.published++;}
    else {result.unknown++;result.verified=false;}continue;
   }
   // 已attempted，无论GET未找到或POST返回如何，永不第二次POST。
   if(row.state==='attempted'||row.attempted_at){result.unknown++;result.verified=false;continue;}
   const duplicates=all.filter(r=>txt(r.fields?.['抖音号']).trim().toLowerCase()===String(row.payload.target_douyin_id).toLowerCase()||txt(r.fields?.['抖音昵称'])===row.payload.nickname);
   if(duplicates.length){await pool.query("UPDATE zenithjoy.leadgen_bridge_outbox SET state='protected',feishu_record_id=$3,updated_at=now() WHERE line_key=$1 AND id=$2",[route.key,row.id,duplicates[0].record_id]);result.ids.push(row.id);handled++;result.protected++;continue;}
   let fields;try{fields=buildOrderFields(row,route,await api.fields(),{companyBinding,verifyRecipient});}catch{result.unknown++;result.verified=false;continue;}
   if(Date.now()>=deadlineAt){result.unknown++;result.verified=false;break;}
   const stored=await pool.query("UPDATE zenithjoy.leadgen_bridge_outbox SET state='attempted',fields=$3::jsonb,fields_sha256=$4,attempted_at=now(),updated_at=now() WHERE line_key=$1 AND id=$2 AND state IN ('pending','unknown') AND attempted_at IS NULL RETURNING *",[route.key,row.id,JSON.stringify(fields),digest(fields)]);
   if(stored.rowCount!==1)throw Error('BRIDGE_ATTEMPT_NOT_PERSISTED');
   result.ids.push(row.id);handled++;
   row.fields=fields;row.fields_sha256=digest(fields);row.state='attempted';
   try{await api.post(fields);}catch{await pool.query('UPDATE zenithjoy.leadgen_bridge_outbox SET last_error=$3,updated_at=now() WHERE line_key=$1 AND id=$2',[route.key,row.id,'post_outcome_unknown']);}
   let back;try{back=(await api.all({deadlineAt})).filter(r=>txt(r.fields?.['合规核验状态'])===bridgeMarker(row));}catch{back=[];}
   if(back.length===1&&fieldsMatch(row,back[0])){await pool.query("UPDATE zenithjoy.leadgen_bridge_outbox SET state='confirmed',feishu_record_id=$3,updated_at=now() WHERE line_key=$1 AND id=$2",[route.key,row.id,back[0].record_id]);result.published++;}
   else{result.unknown++;result.verified=false;}
  }
  if(exactIds)result.comment_ids=result.ids.map(id=>{const row=rows.find(row=>row.id===id);if(!row||!exactIds.includes(row.comment_id))throw Error('BRIDGE_COMMENT_SCOPE_INVALID');return row.comment_id;});
  return result;
 });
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
