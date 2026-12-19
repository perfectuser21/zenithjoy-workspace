import {parse} from 'yaml';
import {archivedRecordContract} from './fixtures/historical-leadgen-contract.mjs';
const configuredRecordStores = key => parse(archivedRecordContract(key)).implementation.foundation_registration.record_stores;
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {verifyUpstreamRecord} from '../registered-activity/upstream-record.mjs';
import {bindRecordEvidence} from '../registered-activity/record-evidence.mjs';
import {verifyProducerHandoff} from '../registered-activity/producer-handoff.mjs';

const source='74e4ac42-fc5a-4131-acca-cc08c9c0b788',task='fbf9a2e7-1690-47fa-b638-5152c5b62270',video='7711111111111111111';
const hash='a'.repeat(64),company='3b45ec35-ac87-43d6-8284-10c72e2f7a84',tenant='abe1d6fa-71ab-4970-85a2-57267fd5f096';
const digest=value=>createHash('sha256').update(JSON.stringify(value,(_k,v)=>v && Object.getPrototypeOf(v)===Object.prototype?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a<b?-1:a>b?1:0)):v)).digest('hex');
function fixture(){
 const b={task_id:'3d3a4f04-c01f-45fc-a771-81c511a45f04',run_id:'f938bfd5-fe8f-47ea-bfb8-c644ae063131',workflow:'douyin_video_processing',business:{producer_key:task,scope:{video_ids:[video],upstream:{[video]:{run:source}}}},
  resource:{context:{line:'yuesheng',company_id:company,tenant_id:tenant,verification:{policy_version:2}}}};
 const row={video_id:video,video_url:'https://www.douyin.com/video/'+video,line_key:'yuesheng',discovery_metrics:{run:source,run_id:source,digest:hash,evidence:{sha256:hash},
  company_binding:{line_key:'yuesheng',company_id:company,tenant_id:tenant,version:2,run_id:source}}};
 const output={video_id:video,video_url:row.video_url,line_key:'yuesheng',discovery_metrics:{digest:hash,evidence:{sha256:hash}}};
 const proof={task_id:task,run_id:source,status:'completed',business_pass:true,cleanup_status:'completed',receipts:[{scope:'activity',activity_key:'collect_videos',outputs:{Video:[output]},
  activities:[{key:'collect_videos',validator_verdict:{verdict:'pass'},attempts:[{status:'completed',execution_stopped:true,external_effect:'observed'}]}]}]};
 const t={id:task,status:'completed',task_type:'workflow_dispatch',payload:{commander_protocol:'commander-foundation-v1'},result:{
  foundation_runner:{task_id:task,run_id:source,run:{task_id:task,run_id:source,definition_sha256:hash,contract:{workflow:'douyin_video_discovery'},input:{run_tag:source}}},
  foundation_reconciliation:{definition_sha256:hash,run_id:source,status:'completed',dbos_workflow_id:'commander-foundation:'+source,dbos_status:'SUCCESS',verified_at:new Date().toISOString(),result_sha256:digest(proof)},
  foundation_result:proof}};
 return {binding:b,task:t,row};
}
test('跨设备的101交付可用上游任务和指定视频核对，无需宿主登记该次run',()=>{
 const f=fixture();assert.deepEqual(verifyProducerHandoff(f),{videoId:video,origin:source,originId:source,metricsDigest:hash,evidenceDigest:hash});
});
test('无头 101 自报交件即使与入库行匹配也须独立验收',()=>{
 const f=fixture();
 const result=f.task.result;
 const [old]=result.foundation_result.receipts;
 result.foundation_runner.execution_mode='native-parent';
 result.foundation_runner.run.contract.activities=[{key:'collect_videos'}];
 result.foundation_result={task_id:task,run_id:source,status:'agent_exited',
  agent_process:{exit_code:0,transcript_path:'/fixture/native.jsonl'},
  workflow_result:{task_id:task,run_id:source,status:'completed',summary:'已读回',
   evidence:[{ref:'record:'+video}],deliveries:[{activity_key:'collect_videos',outputs:old.outputs}]}};
 result.foundation_reconciliation.result_sha256=digest(result.foundation_result);
 assert.throws(()=>verifyProducerHandoff(f),/HANDOFF_RECONCILIATION/);
});
test('独立核验绑定本次定义、验收器与完整交件后可消费原生 101 的同一行业务产物',()=>{
 const f=fixture(), ledger=f.task.result, job=ledger.foundation_runner;
 const outputs=ledger.foundation_result.receipts[0].outputs;
 job.execution_mode='native-parent';
 job.result_verifier_sha256='d'.repeat(64);
 job.run.contract.activities=[{key:'collect_videos'}];
 const receipt={task_id:task,run_id:source,status:'completed',summary:'完成',evidence:[{ref:'record:'+video}],
  deliveries:[{activity_key:'collect_videos',outputs}]};
 const checked={verifier_sha256:job.result_verifier_sha256,definition_sha256:hash,result_sha256:digest(receipt),evidence:[{ref:'verified:'+video}]};
 const result=ledger.foundation_result={status:'agent_exited',task_id:task,run_id:source,agent_process:{exit_code:0,transcript_path:'native.jsonl'},
  workflow_result:receipt,workflow_verification:checked};
 const read=()=>{ledger.foundation_reconciliation.result_sha256=digest(result);return verifyProducerHandoff(f);};
 assert.equal(read().videoId,video);
 for(const patch of [{result_sha256:hash},{definition_sha256:'e'.repeat(64)},{verifier_sha256:'f'.repeat(64)},{evidence:[]}]){
  result.workflow_verification={...checked,...patch};assert.throws(read,/HANDOFF_RECONCILIATION/);
 }
});
test('只接受本公司、真实入库、原101收集验收以及指定视频的同一组原件',()=>{
 const changes=[
  f=>f.task.status='in_progress',f=>f.task.result.foundation_reconciliation.dbos_status='ERROR',
  f=>f.task.result.foundation_reconciliation.result_sha256='0'.repeat(64),f=>f.task.result.foundation_runner.run.contract.workflow='douyin_video_processing',
  f=>f.task.result.foundation_result.receipts[0].activities[0].validator_verdict.verdict='fail',
  f=>f.task.result.foundation_result.receipts[0].activities[0].attempts[0].status='empty',
  f=>f.task.result.foundation_result.receipts[0].outputs.Video=[],f=>f.task.result.foundation_result.receipts.push(f.task.result.foundation_result.receipts[0]),
  f=>f.row.discovery_metrics.company_binding.company_id=tenant,f=>f.row.discovery_metrics.run_id=task,
  f=>f.row.discovery_metrics.evidence.sha256='0'.repeat(64),f=>f.row.video_id='7711111111111111112'];
 for(const mutate of changes){
  const f=fixture();mutate(f);
  if(f.task.result.foundation_reconciliation.result_sha256!=='0'.repeat(64))f.task.result.foundation_reconciliation.result_sha256=digest(f.task.result.foundation_result);
  assert.throws(()=>verifyProducerHandoff(f),String(mutate));
 }
});
test('普通工具发起时只查一次已核101，随后仍把摘要带入每个SQL原子动作',async t=>{
 const {createVideoRows}=await import('../registered-activity/video-row-tools.mjs');
 const {mkdtempSync,realpathSync,rmSync}=await import('node:fs'),{tmpdir}=await import('node:os'),{join}=await import('node:path');
 const f=fixture(),root=realpathSync(mkdtempSync(join(tmpdir(),'accepted-101-')));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 Object.assign(f.binding,{run_directory:root,deadline_ms:Date.now()+120000,cleanup_deadline_ms:Date.now()+240000});
 f.binding.resource.context.verification.policy_id='policy';
 let reads=0,claims=0;
 const pool={end:async()=>{},query:async(sql,values)=>{
   if(sql.includes('current_database'))return {rows:[{db:'zenithjoy',company_id:company,tenant_id:tenant,version:2,policy_id:'policy'}]};
   if(sql.includes('UPDATE')){claims++;assert.ok(values.includes(hash));assert.match(sql,/discovery_metrics->>'digest'/);return {rows:[{video_id:video}]};}
   return {rows:[f.row]};
 }};
 const call=createVideoRows({loadPool:async()=>pool,readProducerTask:async id=>{assert.equal(id,task);reads++;return f.task;}});
 const req={binding:f.binding,identity:f.binding,kind:'video_claim',args:[]};
 await call(req);await call(req);assert.equal(claims,2);assert.equal(reads,1);
});

test('verified delivery is selected by the declared workflow and activity', async () => {
 const {readVerifiedWorkflowDelivery}=await import('../registered-activity/producer-handoff.mjs');
 assert.equal(typeof readVerifiedWorkflowDelivery,'function');
 const {task:upstream}=fixture();
 const {foundation_runner:{run},foundation_result:result,foundation_reconciliation:reconciliation}=upstream.result;
 const [receipt]=result.receipts;
 run.contract.workflow='invoice_collection';
 receipt.activity_key='read_invoice';
 receipt.activities[0].key='read_invoice';
 receipt.outputs={Invoice:[{number:'INV-123'}]};
 reconciliation.result_sha256=digest(result);
 const declaration={taskId:task,runId:source,workflow:'invoice_collection',activityKey:'read_invoice'};
 assert.deepEqual(readVerifiedWorkflowDelivery(upstream,declaration),receipt.outputs);
 assert.throws(()=>readVerifiedWorkflowDelivery(upstream,{...declaration,workflow:'other'}),/HANDOFF_TASK/);
 assert.throws(()=>readVerifiedWorkflowDelivery(upstream,{...declaration,activityKey:'other'}),/HANDOFF_COLLECT/);
 receipt.outputs.Invoice[0].number='changed';
 assert.throws(()=>readVerifiedWorkflowDelivery(upstream,declaration),/HANDOFF_RECONCILIATION/);
});

test('a record sealed from a fresh screenshot can be consumed by the existing handoff', () => {
 const f=fixture();
 const producerBinding={...f.binding,task_id:task,run_id:source};
 const bytes=Buffer.from('fixture screenshot bytes');
 const artifact={bytes,format:'png',sha256:createHash('sha256').update(bytes).digest('hex'),
  task_id:task,run_id:source,activity_key:'collect_videos',action_name:'detail_image'};
 const row=bindRecordEvidence({
  record:{video_id:video,video_url:f.row.video_url,line_key:'yuesheng',discovery_metrics:{video_id:video}},
  evidence:{action:'detail_image',format:'png'},
 },{column:'discovery_metrics',formats:{xml:'phone_tree',png:'phone_screenshot'},kinds:{png:'android_screenshot'}},{
  binding:producerBinding,activityKey:'collect_videos',readArtifact:()=>artifact,
  readHistory:()=>[{kind:'phone_screenshot',stage:'completed',action_name:'detail_image',artifact}],
 });
 const {foundation_reconciliation:reconciliation,foundation_result:result}=f.task.result;
 result.receipts[0].outputs.Video=[row];
 reconciliation.result_sha256=digest(result);
 assert.equal(verifyProducerHandoff({binding:f.binding,task:f.task,row}).evidenceDigest,artifact.sha256);
 const drifted={...row,discovery_metrics:{...row.discovery_metrics,run_id:'other-run'}};
 assert.throws(()=>verifyProducerHandoff({binding:f.binding,task:f.task,row:drifted}),/HANDOFF_VIDEO/);
});

test('verified record authorization matches the release-declared source and tenant', async () => {
 const {binding,task:producer,row}=fixture();
 const declaration={
  task_input:['producer_key'], ids_input:['scope','video_ids'], runs_input:['scope','upstream'],
  run_field:'run',workflow:'douyin_video_discovery',activity:'collect_videos',
  collection:'Video', key:'video_id',
  output_scope:{
   'discovery_metrics.company_binding.tenant_id':'tenant_id',
   'discovery_metrics.company_binding.company_id':'company_id',
  },
  row_bindings:{line_key:'line'},
  matching_fields:['video_url','discovery_metrics.digest','discovery_metrics.evidence.sha256'],
 };
 producer.result.foundation_result.receipts[0].outputs.Video[0]=row;
 producer.result.foundation_reconciliation.result_sha256=digest(producer.result.foundation_result);
 const readTask=async (id)=>{assert.equal(id,task);return producer;};
 assert.deepEqual(await verifyUpstreamRecord({binding,row,recordKey:{video_id:video},declaration,readTask}),
  {task_id:task,run_id:source});
 await assert.rejects(verifyUpstreamRecord({binding,row,recordKey:{video_id:'not-assigned'},declaration,readTask}),
  /upstream_input/);
 const other={...binding,resource:{context:{...binding.resource.context,tenant_id:company}}};
 await assert.rejects(verifyUpstreamRecord({binding:other,row,recordKey:{video_id:video},declaration,readTask}),
  /upstream_scope/);
 const drifted=structuredClone(row);
 drifted.discovery_metrics.digest='0'.repeat(64);
 await assert.rejects(verifyUpstreamRecord({binding,row:drifted,recordKey:{video_id:video},declaration,readTask}),
  /upstream_record/);
});

test('独立视频任务按当次链接和同租户行取证，无需读取101任务', async () => {
 const {readFileSync}=await import('node:fs');
 const readJson=path=>JSON.parse(readFileSync(new URL(path,import.meta.url)));
 const {default:Ajv}=await import('ajv');
 const {binding,row}=fixture();
 const schema=readJson('../registered-activity/schemas/douyin_video_processing.json');
 const validate=new Ajv({strict:true}).compile(schema);
 binding.business={source_mode:'tenant_record',comment_limit:1,scope:{video_ids:[video],video_url:row.video_url,qualification_input:{}}};
 assert.equal(validate({binding_key:'fixture',business:binding.business}),true);
 const declaration=configuredRecordStores('douyin_video_processing').dedup.upstream;
 const request={binding,row,recordKey:{video_id:video},declaration,readTask:async()=>assert.fail('独立任务不读上游任务')};
 assert.deepEqual(await verifyUpstreamRecord(request),{source_mode:'tenant_record',run_id:source});
 const foreign=structuredClone(row);foreign.discovery_metrics.company_binding.tenant_id=company;
 await assert.rejects(verifyUpstreamRecord({...request,row:foreign}),/upstream_scope/);
 const changed=structuredClone(row);changed.video_url+='0';
 await assert.rejects(verifyUpstreamRecord({...request,row:changed}),/upstream_direct_record/);
 const unsealed=structuredClone(row);delete unsealed.discovery_metrics.evidence;
 await assert.rejects(verifyUpstreamRecord({...request,row:unsealed}),/upstream_direct_record/);
 binding.business.producer_key=task;
 assert.equal(validate({binding_key:'fixture',business:binding.business}),false);
 await assert.rejects(verifyUpstreamRecord(request),/upstream_direct_record/);
});

test('the frozen qualification Activity persists the ASR original and preserves downstream provenance', async () => {
 const {createRecordTools}=await import('../registered-activity/record-store-tools.mjs');
 const {binding,task:upstream,row:sourceRow}=fixture();
 binding.deadline_ms=Date.now()+30000;
 binding.resource.context.verification.policy_id='p1';
 binding.record_stores=configuredRecordStores('douyin_video_processing');
 binding.business.scope.qualification_input={video_id:video};
 const initial={...sourceRow,process_status:'处理中:'+binding.run_id,harvest_batch:binding.run_id,
  judgment_status:'pending',judgment_config:null,judgment_reason:null,transcript:null};
 upstream.result.foundation_result.receipts[0].outputs.Video[0]=sourceRow;
 upstream.result.foundation_reconciliation.result_sha256=digest(upstream.result.foundation_result);
 let written;
 const {company_id,tenant_id}=binding.resource.context;
 const db={end:async()=>{},async query(sql, params){
  if(sql.includes('current_database'))return {rows:[{db:'zenithjoy',company_id,tenant_id,version:2,policy_id:'p1'}]};
  if(sql.startsWith('SELECT'))return {rows:[initial]};
  const [judgment_status,judgment_reason,transcript,judgment_config]=params.slice(-4);
  written={...initial,judgment_status,judgment_reason,transcript,judgment_config};
  return {rows:[written]};
 }};
 const readReceipt=({kind,actionName})=>{
  if(kind==='company_snapshot'){assert.equal(actionName,'policy1');return {result:{},sha256:'5'.repeat(64)};}
  assert.equal(kind,'asr_transcribe');assert.equal(actionName,'asr1');
  return {result:{text:'原始转写',audio_sha256:hash,duration_seconds:35,audio_action:'audio1',
   action_name:'asr1',activity_key:'qualification',provider_receipt_sha256:hash},sha256:'2'.repeat(64)};
 };
 const call=createRecordTools({loadPool:async()=>db,readTask:async()=>upstream,readReceipt});
 const expected=Object.fromEntries(binding.record_stores.qualification.policy.update.expected.map(k=>[k,initial[k]]));
 const input={key:{video_id:video},expected,
  changes:{judgment_status:'matched',judgment_reason:'命中现行政策',
   judgment_config:{quote:'原始转写',policy_quote:'冻结条件',registered_proof:{coverage:[]}}},
  receipts:{asr:'asr1',company:'policy1'}};
 const request={kind:'record_update',activityKey:'qualification',binding,
  identity:{task_id:binding.task_id,run_id:binding.run_id}};
 await assert.rejects(call({...request,args:[JSON.stringify({...input,
  changes:{...input.changes,transcript:'替代转写'}})]}),/record_receipt_reserved/);
 assert.equal(written,undefined);
 const result=await call({...request,args:[JSON.stringify(input)]});
 assert.equal(result.row.transcript,'原始转写');
 assert.equal(result.row.judgment_config.run_id,binding.run_id);
 assert.equal(result.row.judgment_config.tenant_id,tenant_id);
 assert.equal(result.row.judgment_config.registered_proof.audio_sha256,hash);
 assert.equal(result.row.judgment_config.audio_sha256,hash);
 assert.match(result.row.judgment_config.registered_proof.proof_sha256,/^[a-f0-9]{64}$/);
});

test('102 qualification and collection read the persisted title for the exact verified video', async () => {
 const {createRecordTools}=await import('../registered-activity/record-store-tools.mjs');
 const f=fixture();
 const {binding,row:sourceRow}=f;
 Object.assign(binding,{deadline_ms:Date.now()+30000,record_stores:configuredRecordStores('douyin_video_processing')});
 binding.resource.context.verification.policy_id='p1';
 const title='数据库原题：本地部署';
 const row={...sourceRow,title,discovery_metrics:{...sourceRow.discovery_metrics,title:'发现原件上的其他标题'}};
 const {foundation_result:result,foundation_reconciliation:reconciliation}=f.task.result;
 result.receipts[0].outputs.Video=[{...sourceRow,title:'上游交付上的其他标题'}];
 reconciliation.result_sha256=digest(result);
 const call=createRecordTools({
  readTask:async id=>{assert.equal(id,task);return f.task;},
  loadPool:async()=>({end:async()=>{},async query(sql,values){
   if(sql.includes('current_database'))return {rows:[{db:'zenithjoy',company_id:company,tenant_id:tenant,version:2,policy_id:'p1'}]};
   assert.match(sql,/^SELECT .* FROM "zenithjoy"\."leadgen_videos" WHERE "line_key" = \$1 AND "video_id" = \$2$/);
   const columns=sql.match(/^SELECT (.*) FROM /)[1].matchAll(/"([a-z_]+)"/g);
   if(values[1]!==video)return {rows:[]};
   assert.deepEqual(values,['yuesheng',video]);
   return {rows:[Object.fromEntries(Array.from(columns,([,name])=>[name,row[name]]))]};
  }}),
 });
 const wrongUpstream=structuredClone(binding);
 wrongUpstream.business.scope.upstream[video]={run:binding.task_id};
 for(const activityKey of ['qualification','collection']){
  const read=(video_id, target=binding)=>call({binding:target,identity:binding,kind:'record_read',activityKey,
   args:[JSON.stringify({video_id})]});
  await assert.rejects(read('7711111111111111112'),/upstream_input/);
  await assert.rejects(read(video,wrongUpstream),/HANDOFF_TASK/);
  const actual=await read(video);
  assert.equal(actual.video_id,video);
  assert.equal(actual.line_key,'yuesheng');
  assert.equal(actual.title,title);
  assert.notEqual(actual.title,actual.discovery_metrics.title);
 }
 assert.ok(!binding.record_stores.qualification.policy.update.fields.includes('title'));
 for(const key of ['dedup','cleanup'])assert.ok(!binding.record_stores[key].policy.read_only_fields.includes('title'));
});

for(const native of [false,true])test('103 评分读取已验收的 102 原评论（原生='+native+'）', async () => {
 const {createRecordTools}=await import('../registered-activity/record-store-tools.mjs');
 const f=fixture();
 const binding=f.binding;
 const id='fbf9a2e7-1690-47fa-b638-5152c5b62275';
 binding.workflow='douyin_comment_scoring';
 binding.business={scope:{comment_ids:[id],sources:{[id]:source},source_tasks:{[id]:task}}};
 binding.deadline_ms=Date.now()+30000;
 binding.resource.context.verification.policy_id='p1';
 binding.record_stores=configuredRecordStores('douyin_comment_scoring');
 const row={id,line_key:'yuesheng',harvest_batch:source,dedup_key:'sample',comment_body:'原评论',
  profile_url:'https://www.douyin.com/user/test',douyin_id:'test-account',
  source_video:'原视频',source_video_url:'https://www.douyin.com/video/7711111111111111111',
  process_status:'待分拣',relevance:null,intent_grade:null,judgment_reason:null,judgment_config:null,
  recipient_evidence:{version:3,status:'observed',original_sha256:hash,
   scope:{company_id:company,tenant_id:tenant,policy_version:2}}};
 const {foundation_runner:{run},foundation_result:result,foundation_reconciliation:reconciliation}=f.task.result;
 run.contract.workflow='douyin_video_processing';
 result.receipts[0].activity_key='collection';
 result.receipts[0].activities[0].key='collection';
 const {comment_body,...published}=row;
 result.receipts[0].outputs={Comment:[{...published,body:comment_body}]};
 if(native){
  f.task.result.foundation_runner.execution_mode='native-parent';
  run.contract.activities=[{key:'collection'}];
  f.task.result.foundation_result={task_id:task,run_id:source,status:'agent_exited',
   agent_process:{exit_code:0,transcript_path:'/fixture/native.jsonl'},
   workflow_result:{task_id:task,run_id:source,status:'completed',summary:'已读回',
    evidence:[{ref:'record:'+id}],deliveries:[{activity_key:'collection',outputs:result.receipts[0].outputs}]}};
 }
 reconciliation.result_sha256=digest(f.task.result.foundation_result);
 const related={transcript:'原视频转写',title:'原视频'};
 let writeCount=0;
 const db={end:async()=>{},async query(sql,params){
  if(sql.includes('current_database'))return {rows:[{db:'zenithjoy',company_id:company,tenant_id:tenant,version:2,policy_id:'p1'}]};
  if(sql.includes('"leadgen_videos"'))return {rows:[related]};
  if(sql.startsWith('UPDATE')){
   writeCount++;
   const [relevance,intent_grade,judgment_reason,judgment_config]=params.slice(-4);
   return {rows:[{...row,relevance,intent_grade,judgment_reason,judgment_config}]};
  }
  return {rows:[row]};
 }};
 const intake=createRecordTools({loadPool:async()=>db,readTask:async taskId=>{assert.equal(taskId,task);return f.task;},
  readReceipt:({kind,actionName})=>{
   if(kind==='record_read'){assert.equal(actionName,'material');return {result:{row,related},sha256:'d'.repeat(64)};}
   assert.equal(kind,'company_snapshot');assert.equal(actionName,'policy');return {result:{},sha256:'e'.repeat(64)};
  }});
 const req={kind:'record_read',activityKey:'scoring',binding,args:[JSON.stringify({id})],actionName:'write_score',
  identity:{task_id:binding.task_id,run_id:binding.run_id,activity_key:'scoring',action_id:'abc'}};
 if(native){
  await assert.rejects(intake(req),/HANDOFF_RECONCILIATION/);
  assert.equal(writeCount,0);
  return;
 }
 assert.deepEqual(await intake(req),{row,related});
 const expected=Object.fromEntries(binding.record_stores.scoring.policy.update.expected.map(field=>[field,row[field]]));
 const submit={key:{id},expected,changes:{relevance:'不相关',intent_grade:'A',judgment_reason:'样例',
  judgment_config:{model_audit:{policy_evidence:{reason:'样例'}}}},receipts:{material:'material',company:'policy'}};
 await assert.rejects(intake({...req,kind:'record_update',args:[JSON.stringify(submit)]}),/record_change_value/);
 assert.equal(writeCount,0);
 submit.changes.intent_grade=null;
 const score=await intake({...req,kind:'record_update',args:[JSON.stringify(submit)]});
 assert.equal(writeCount,1);
 assert.equal(score.row.judgment_config.model_audit.agent_identity.action_id,'abc');
 assert.equal(score.row.judgment_config.model_audit.input_sha256,'d'.repeat(64));
 assert.equal(score.row.judgment_config.policy_snapshot_sha256,'e'.repeat(64));
 assert.match(score.row.judgment_config.score_sha256,/^[a-f0-9]{64}$/);
 result.receipts[0].activities[0].validator_verdict.verdict='fail';
 reconciliation.result_sha256=digest(f.task.result.foundation_result);
 await assert.rejects(intake(req),/HANDOFF_COLLECT/);
});

test('102 以当前判重合同接收分享原址，原行变更、跨企业、错片或缺原件均拒绝', async () => {
  const {readFileSync} = await import('node:fs');
  const {default: Ajv} = await import('ajv');
  const file = new URL('../../../product-map/contracts/douyin_video_processing.yaml', import.meta.url);
  const contract = parse(readFileSync(file, 'utf8'));
  const accepts = new Ajv({strict: true}).compile(contract.runtime.input_schema);
  const declaration = contract.implementation.data_policy.activities.dedup.upstream;
  for (const link of ['https://v.douyin.com/Test_A1-b/', 'https://www.iesdouyin.com/share/video/' + video + '/']) {
    const {binding, row} = fixture();
    row.video_url = link;
    binding.business = {source_mode:'tenant_record', comment_limit:1,
      scope:{video_ids:[video], video_url:link, qualification_input:{}}};
    const input = {binding_key:'fixture', business:binding.business};
    const original = structuredClone(input);
    assert.equal(accepts(input), true);
    const verify = actual => verifyUpstreamRecord({binding, resolveLink: async original => {assert.equal(original, link);return {content_type:"video",content_id:video,resolved_url:"https://www.douyin.com/video/"+video};}, row:actual, recordKey:{video_id:video},
      declaration, readTask:async () => assert.fail('独立库存不得回查整单')});
    assert.deepEqual(await verify(row), {source_mode:'tenant_record',run_id:source});
    assert.deepEqual(input, original);
    await assert.rejects(verify({...row, video_url:'https://v.douyin.com/Other/'}), /upstream_direct_record/);
    await assert.rejects(verify({...row, video_id:'7722222222222222222'}), /upstream_scope/);
    for (const key of ['tenant_id','company_id']) {
      const foreign = structuredClone(row);
      foreign.discovery_metrics.company_binding[key] = source;
      await assert.rejects(verify(foreign), /upstream_scope/);
    }
    const unsealed = structuredClone(row);
    delete unsealed.discovery_metrics.evidence.sha256;
    await assert.rejects(verify(unsealed), /upstream_direct_record/);
  }
});

test('102 判重只接受独立解析到同一视频的短链，输入自报、错误跳转和不可核实均不得放行', async () => {
  const {readFileSync} = await import('node:fs');
  const contract = parse(readFileSync(new URL('../../../product-map/contracts/douyin_video_processing.yaml', import.meta.url),'utf8'));
  const declaration = contract.implementation.data_policy.activities.dedup.upstream;
  const {binding,row} = fixture();
  const original = row.video_url = 'https://v.douyin.com/Test_A1-b/';
  const proof = {content_type:'video',content_id:video,resolved_url:'https://www.douyin.com/video/'+video};
  binding.business = {source_mode:'tenant_record',comment_limit:1,
    scope:{video_ids:[video],video_url:original,qualification_input:{},...proof}};
  const verify = resolveLink => verifyUpstreamRecord({binding,row,recordKey:{video_id:video},declaration,resolveLink});
  for (const result of [undefined,{}, {...proof,content_type:'note'}, {...proof,content_id:'7722222222222222222'},
    {...proof,resolved_url:'https://www.douyin.com/video/7722222222222222222'}]) {
    await assert.rejects(verify(async () => result), /upstream_link/);
  }
  await assert.rejects(verify(async () => {throw Error('offline');}), /offline/);
  assert.deepEqual(await verify(async url => {assert.equal(url,original);return proof;}),
    {source_mode:'tenant_record',run_id:source});
  for(const url of ['https://www.douyin.com/video/7722222222222222222','https://v.douyin.com.evil/Test/']){
    row.video_url = binding.business.scope.video_url = url;
    await assert.rejects(verify(async () => assert.fail('不得解析非法地址')), /upstream_link/);
  }
});
