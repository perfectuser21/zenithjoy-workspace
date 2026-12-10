import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {isolatedScoring} from './fixtures/native-scoring-business-pg.mjs';
import {performScoring,readScoring} from '../native-scoring-business.mjs';

test('103 原单评分、标记、受控原订单配送及独立回读',async t=>{
  const {dir,pool,id,context,principal,frozen}=await isolatedScoring(t);
  t.mock.method(os,'homedir',()=>dir);
  const records=[], orderId='recFixture001';
  const api={fields:async()=>[{field_name:'采集时间',type:5}],all:async()=>records,get:async id=>records.find(r=>r.record_id===id),
    post:async fields=>{records.push({record_id:orderId,fields});}};
  const deps={orders:async()=>api,revalidate:async()=>{}};
  const run=(operation,input={})=>performScoring(pool,context,frozen,principal,{operation,input},deps);
  const read=()=>readScoring(pool,context,frozen,principal,deps);
  await assert.rejects(run('score_input',{run:randomUUID()}),/INPUT_FIELDS/);
  const original=await run('score_input');
  assert.equal(original.comment_id,id);
  const score={grade:'A',policy_evidence:{audience_id:'audience',matched_rule:'报名',comment_signal:'报名',video_signal:'人工智能',
    exclusion_rule:null,reason:'评论者询问报名方式'}};
  const submission={input_sha256:original.input_sha256,score};
  await assert.rejects(run('score_submit',{...submission,input_sha256:'0'.repeat(64)}));
  assert.equal((await run('score_submit',submission)).scored,1);
  assert.equal((await run('score_submit',submission)).already_committed,true);
  await assert.rejects(read(),/MARK_INCOMPLETE/);
  await assert.rejects(performScoring(pool,context,frozen,{...principal,task_id:randomUUID()},{operation:'mark_leads',input:{}},deps),/SCORING_RECEIPT/);
  assert.equal((await run('mark_leads')).marked,1);
  assert.equal((await run('mark_leads')).already_committed,true);
  await assert.rejects(read(),/DELIVERY_INCOMPLETE/);
  assert.equal((await run('bridge_outreach')).published,1);
  await run('bridge_outreach');
  assert.equal(records.length,1);
  const fact=await read();
  assert.equal(fact.task_id,principal.task_id);
  assert.equal(fact.comment_id,id);
  assert.equal(fact.record_id,orderId);
  assert.equal(fact.state,'confirmed');
  records[0].fields={};
  await assert.rejects(read(),/ORIGINAL_ORDER/);
});

test('103 错来源、错公司、过期、撤权均拒绝，不相关评论终态零配送',async t=>{
  const {pool,id,context,principal,frozen}=await isolatedScoring(t);
  let credentialRequests=0;
  const deps={revalidate:async()=>{},orders:async()=>{credentialRequests++;throw Error('未预期订单访问');}};
  const perform=(operation,input={},scope=frozen,owner=principal,options=deps)=>
    performScoring(pool,context,scope,owner,{operation,input},options);
  await assert.rejects(perform('score_input',{},frozen,{...principal,tenant_id:randomUUID()}),/SCORING_OWNER/);
  await assert.rejects(perform('score_input',{},{...frozen,deadline:Date.now()-1}),/SCORING_DEADLINE/);
  const other=structuredClone(frozen);
  other.business.scope.sources[id]='unrelated-run';
  await assert.rejects(perform('score_input',{},other),/SOURCE_CHANGED/);
  const original=await perform('score_input');
  const decision={input_sha256:original.input_sha256,score:{grade:'不相关',policy_evidence:{audience_id:null,matched_rule:null,
    comment_signal:'报名',video_signal:null,exclusion_rule:'跑题',reason:'测试排除规则'}}};
  await assert.rejects(perform('score_submit',decision,frozen,principal,{...deps,revalidate:async()=>{throw Error('OWNER_REVOKED');}}),/OWNER_REVOKED/);
  assert.equal((await pool.query('SELECT judgment_config FROM zenithjoy.leadgen_comments WHERE id=$1',[id])).rows[0].judgment_config,null);
  await perform('score_submit',decision);
  await perform('mark_leads');
  assert.equal((await perform('bridge_outreach')).state,'not_applicable');
  const fact=await readScoring(pool,context,frozen,principal,deps);
  assert.equal(fact.verified,true);
  assert.equal(fact.record_id,null);
  assert.equal((await pool.query('SELECT count(*) AS n FROM zenithjoy.leadgen_bridge_outbox')).rows[0].n,'0');
  assert.equal(credentialRequests,0);
});
