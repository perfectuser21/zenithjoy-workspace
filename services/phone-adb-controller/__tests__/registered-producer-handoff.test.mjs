import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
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
