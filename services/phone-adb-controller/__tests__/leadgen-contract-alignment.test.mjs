import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import {fileURLToPath}from'node:url';import {parse}from'yaml';
const root=fileURLToPath(new URL('../../../',import.meta.url));
const load=flow=>parse(fs.readFileSync(root+'product-map/contracts/'+flow+'.yaml','utf8'));
const activity=(flow,key)=>load(flow).activities.find(a=>a.key===key);
const text=x=>JSON.stringify(x);
test('qualification keeps technical/no-speech unknown distinct from a policy rejection',()=>{
 const a=activity('douyin_video_processing','qualification');
 assert.doesNotMatch(text(a.preconditions),/SDK[≥>=]|SDK31|SDK32/);
 assert.doesNotMatch(text(a.steps),/空\/静音 → rejected|静音.*PG拒绝|真实媒体时长 ≥ 预算的 80%/);
 assert.match(text(a.postconditions),/no_speech/);assert.match(text(a.postconditions),/unknown/);
});
test('102 qualification verifies capture and current media identity after its executor runs',()=>{
 const a=activity('douyin_video_processing','qualification');
 const capture=a.postconditions.find(c=>["新判断以同一资格 Act"].some(prefix => c.asserts.startsWith(prefix))).asserts;
 assert.match(a.preconditions[0],/Brain Task.*qualification_input.*VID.*覆盖/);
 assert.match(a.preconditions[0],/预检本人页原件.*实际登录账号.*phone_lease.*Brain 设备锁/);
 assert.match(a.preconditions[1],/pg\.rows.*VID.*updated_at.*数据库快照时间.*15 分钟/);
 assert.match(a.preconditions[1],/原生视频身份.*通用认领记录更新原回执/);
 assert.match(capture,/record_update.*独立 PG 读回/);
 assert.match(capture,/原生视频身份.*实际授权捕获路径.*真实 PTS/);
 assert.match(capture,/缓存须核同公司租户.*原媒体.*本轮原生 VID.*保留原判断 run.*unknown/);
});
test('shared phone cleanup leaves time for device actions and the independent acceptance before the workflow cleanup deadline',()=>{
 const workflow=load('douyin_video_processing');
 const cleanup=workflow.activities.find(a=>a.key==='cleanup');
 assert.equal(cleanup.budget.max_duration_s,480);
 assert.ok(cleanup.budget.max_duration_s*1000 < workflow.runtime.cleanup_timeout_ms);
});
test('102 collection admits verified qualification before creating commenter evidence',()=>{
 const a=activity('douyin_video_processing','collection');
 assert.match(a.preconditions[0],/本轮已独立验收的 matched.*run\.progress.*通过验收与交接先于采集/);
 assert.match(a.preconditions[0],/PG.*VID.*updated_at.*15 分钟认领期/);
 const binding=a.postconditions.find(c=>["每条评论以原生 UID、"].some(prefix => c.asserts.startsWith(prefix))).asserts;
 assert.match(binding,/原生 UID.*真实主页 URL.*recipientEvidence.*返回同一评论页.*实际 VID.*独立读回 PG/);
 assert.match(text(a.postconditions),/确切已提交且独立核验的评论可用committed_partial交103/);
});
test('103 explicitly accepts validated partial IDs without requiring the entire 102 run to pass',()=>{
 for(const key of ['scoring','mark_leads']){
  const a=activity('douyin_comment_scoring',key);assert.match(text(a.preconditions),/committed_partial/);
  assert.doesNotMatch(text(a.preconditions),/金诺102[gd]|失败102不得推进|104云profile仍未获授权/);
 }
});
test('104 write-back retains both real PG and Feishu obligations, never reuses send-admission conditions',()=>{
 const a=activity('douyin_lead_outreach','write_back');assert.match(text(a.postconditions),/PG/);assert.match(text(a.postconditions),/Feishu/);
 assert.doesNotMatch(text(a.preconditions),/发送账号可用|话术库有可用话术/);
});
test('cleanup permits legitimate empty work and protects unresolved prepared side effects',()=>{
 for(const flow of ['douyin_video_processing','douyin_lead_outreach']){
  const a=activity(flow,'cleanup');assert.doesNotMatch(text(a.steps),/n_items>0/);assert.match(text(a.postconditions),/unknown|未知/);
 }
});
test('102 dedup claim scope binds the original producer and exact video', () => {
  const flow = load('douyin_video_processing');
  const dedup = flow.activities.find(item => item.key === 'dedup');
  const {policy, upstream} = flow.implementation.foundation_registration.record_stores.dedup;
  assert.deepEqual(policy.scope, {line_key:'line'});
  assert.deepEqual(policy.key, ['video_id']);
  assert.deepEqual(upstream.task_input, ['producer_key']);
  assert.deepEqual(upstream.ids_input, ['scope','video_ids']);
  assert.deepEqual(upstream.runs_input, ['scope','upstream']);
  assert.equal(upstream.run_field, 'run');
  assert.equal(upstream.workflow, 'douyin_video_discovery');
  assert.equal(upstream.activity, 'collect_videos');
  assert.deepEqual(upstream.row_bindings, {
    line_key:'line',
    'discovery_metrics.company_binding.company_id':'company_id',
    'discovery_metrics.company_binding.tenant_id':'tenant_id',
    'discovery_metrics.company_binding.version':'verification.policy_version',
  });
  assert.deepEqual(upstream.matching_fields, [
    'video_url','discovery_metrics.run_id','discovery_metrics.digest','discovery_metrics.evidence.sha256',
  ]);
  assert.deepEqual(upstream.output_scope, upstream.row_bindings);
  assert.deepEqual(upstream.host_aliases, {
    path:['producers'],
    run_tag:'run_tag',
    run_id:'run_id',
    row_bindings:{'discovery_metrics.run':'run_tag','discovery_metrics.run_id':'run_id'},
  });
  const {facts, criteria} = dedup.delivery.report;
  assert.equal(facts.source_task.operation, 'run.identity');
  for (const role of ['source_task','upstream','actions']) {
    assert.ok(criteria.postconditions_2.includes(role), role);
  }
  assert.match(text(dedup.preconditions), /scope\.video_ids.*producer_key.*scope\.upstream/);
});

test('102 dedup keeps persisted collected count separate from the page total', () => {
  const dedup = activity('douyin_video_processing','dedup');
  const criterion = dedup.postconditions.find(item => ["PG 按业务线和 VID"].some(prefix => item.asserts.startsWith(prefix)));
  assert.match(criterion.asserts, /outputs\.Video.*keyword 与 comment_count.*同 VID.*持久 record_read 原值/);
  assert.match(criterion.asserts, /Checker 用独立 PG 快照交叉核对/);
  assert.match(criterion.asserts, /零评论时保留原值/);
  assert.match(criterion.asserts, /原生页面评论总数均不能填补持久值/);
  const {files, facts, criteria} = dedup.delivery.report;
  assert.equal(facts.persisted.operation, 'pg.rows');
  assert.equal(facts.persisted.args.relation, 'videos');
  for (const field of ['line_key','video_id','keyword','comment_count']) {
    assert.ok(files.claim_readback.fields.includes('/response/output/result/' + field), field);
    assert.ok(facts.persisted.args.fields.includes('rows.' + field), field);
  }
  assert.ok(criteria.postconditions_0.includes('claim_readback'));
  assert.ok(criteria.postconditions_0.includes('persisted'));
});

test('102 dedup verifies the CAS receipt with independent row readback within its budget', () => {
  const flow = load('douyin_video_processing');
  const dedup = flow.activities.find(item => item.key === 'dedup');
  const {policy} = flow.implementation.foundation_registration.record_stores.dedup;
  assert.deepEqual(policy.update.expected,
    ['video_url','discovery_metrics','process_status','harvest_batch','judgment_status']);
  assert.deepEqual(policy.update.fields, []);
  assert.deepEqual(policy.update.set, {
    process_status:{context:'run_id',prefix:'处理中:'},
    harvest_batch:{context:'run_id'},
  });
  assert.deepEqual(policy.update.touch, ['updated_at']);
  const criterion = dedup.postconditions.find(item => ["本批 VID 不重复。先"].some(prefix => item.asserts.startsWith(prefix)));
  assert.match(criterion.asserts, /record_read.*record_update.*key、expected、changes/);
  assert.match(criterion.asserts, /updated 为 true.*再次 record_read.*Checker 独立 PG 快照/);
  assert.match(criterion.asserts, /updated 为 false.*不能当成新认领/);
  const {files, facts, criteria} = dedup.delivery.report;
  assert.equal(facts.actions.operation, 'host.receipts');
  assert.ok(files.claim.fields.includes('/response/output/result/updated'));
  for (const field of ['line_key','video_id','process_status','harvest_batch','updated_at']) {
    assert.ok(files.claim.fields.includes('/response/output/result/row/' + field), field);
    assert.ok(files.claim_readback.fields.includes('/response/output/result/' + field), field);
    assert.ok(facts.persisted.args.fields.includes('rows.' + field), field);
  }
  assert.ok(facts.persisted.args.fields.includes('connection.snapshot_at'));
  assert.ok(facts.persisted.args.fields.includes('connection.transaction_read_only'));
  for (const role of ['claim','claim_readback','persisted']) {
    assert.ok(criteria.postconditions_2.includes(role), role);
  }
  assert.equal(dedup.budget.max_duration_s,780);
  assert.equal(flow.runtime.timeout_ms,2400000);
});
test('scoring deduplicates exact comment IDs rather than merging people into Leads',()=>{
 const a=activity('douyin_comment_scoring','scoring');assert.equal(a.idempotency.dedupe_key,'Comment.line_key+Comment.id');assert.notEqual(a.idempotency.on_duplicate,'merge');
});
test('104 failures never implicitly requeue a prepared or unknown send',()=>{
 for(const key of ['send_dm','write_back']){const a=activity('douyin_lead_outreach',key);assert.doesNotMatch(text(a.failure),/两轮后|连续3次|软熔断2小时/);assert.match(text(a.failure),/prepared/);assert.match(text(a.failure),/未知/);}
 assert.doesNotMatch(text(activity('douyin_lead_outreach','write_back').failure),/device_ui|NO_SCRIPT/);
});
test('collection acceptance retains author and own-account filtering independently of legacy step checks',()=>{
 const a=activity('douyin_video_processing','collection');assert.match(text(a.postconditions),/作者UID/);assert.match(text(a.postconditions),/自有账号/);
});

test('101 and 102 use the shared preflight lock check with original tool receipts and independent status',()=>{
 const discover=activity('douyin_video_discovery','preflight')
   ?? load('douyin_video_discovery').activities.find(item=>item.ref==='douyin_video_processing.preflight');
 assert.equal(discover.ref,'douyin_video_processing.preflight');
 const lock=activity('douyin_video_processing','preflight').postconditions.find(item=>["本轮执行者实际持有同一硬","用本轮本地锁取得回执和 "].some(prefix => item.asserts.startsWith(prefix)));
 assert.match(lock.asserts,/phone_preflight 成功原回执.*Task\/run.*硬件.*owner/);
 assert.match(lock.asserts,/phone_lease.*本地锁归属及有效性/);
 assert.match(lock.asserts,/独立 brain\.device_lock 原件核硬件.*Task owner.*租约版本及有效期/);
 assert.match(lock.asserts,/任一来源缺失.*身份不符或锁到期均不得通过/);
});
