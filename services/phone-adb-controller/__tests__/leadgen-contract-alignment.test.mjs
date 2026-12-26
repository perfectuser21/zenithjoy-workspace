import {outreachRollback} from './fixtures/outreach-rollback.mjs';
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import {fileURLToPath}from'node:url';import {parse}from'yaml';
const root=fileURLToPath(new URL('../../../',import.meta.url));
const load=flow=>parse(fs.readFileSync(root+'product-map/contracts/'+flow+'.yaml','utf8'));
const activity=(flow,key)=>load(flow).activities.find(a=>a.key===key);
const rollbackActivity=key=>outreachRollback().activities.find(a=>a.key===key);
const text=x=>JSON.stringify(x);
test('qualification keeps technical/no-speech unknown distinct from a policy rejection',()=>{
 const a=activity('douyin_video_processing','qualification');
 assert.doesNotMatch(text(a.preconditions),/SDK[≥>=]|SDK31|SDK32/);
 assert.doesNotMatch(text(a.steps),/空\/静音 → rejected|静音.*PG拒绝|真实媒体时长 ≥ 预算的 80%/);
 assert.match(text(a.postconditions),/no_speech/);assert.match(text(a.postconditions),/unknown/);
});
test('102 qualification verifies capture and current media identity after its executor runs',()=>{
 const a=activity('douyin_video_processing','qualification');
 const capture=a.postconditions.map(c=>c.asserts).join(' ');
 const [excluded,task,lease]=a.preconditions;
 assert.match(excluded,/历史全排除.*仅只读核销.*不触机、不采集、不写入.*未决均停交/);
 assert.match(task,/Brain Task.*qualification_input.*VID.*覆盖/);
 assert.match(task,/预检本人页原件.*实际登录账号.*本地设备锁.*Brain 设备锁/);
 assert.match(lease,/原生 PG 客户端参数化 SELECT.*VID.*updated_at.*数据库快照时间.*15 分钟/);
 assert.match(lease,/原生视频身份.*本轮条件更新原回执/);
 assert.match(capture,/持久化读回核对同一 VID、run、政策、转写和结论.*唯一一次转写与写入/);
 assert.match(capture,/同一 VID.*租户.*播放进度.*起止与覆盖证据.*原音频和 WAV 的摘要.*百炼原始响应/);
 assert.match(capture,/缓存须核对同公司同租户的原判断运行及原音频、转写、政策、本轮身份.*保留原判断 run/);
 assert.match(capture,/缺证或相冲突保持 unknown/);
});
test('shared phone cleanup leaves time for device actions and the independent acceptance before the workflow cleanup deadline',()=>{
 const workflow=load('douyin_video_processing');
 const cleanup=workflow.activities.find(a=>a.key==='cleanup');
 assert.equal(cleanup.budget.max_duration_s,480);
 assert.ok(cleanup.budget.max_duration_s*1000 < workflow.runtime.cleanup_timeout_ms);
});
test('102 collection admits verified qualification before creating commenter evidence',()=>{
 const a=activity('douyin_video_processing','collection');
 const [excluded,rejected,matched]=a.preconditions;
 assert.match(excluded,/历史全排除.*仅只读核销.*不触机、不采集、不写入.*未决均停交/);
 assert.match(rejected,/冻结范围逐 VID.*独立读回.*非空、全部明确 rejected.*不触机、不采集、不写入、不交 103.*未决/);
 assert.match(matched,/本轮已独立验收的 matched.*本轮进度.*通过验收与交接先于采集/);
 assert.match(matched,/PG.*VID.*updated_at.*15 分钟认领期/);
 const binding=a.postconditions.find(c=>c.asserts.startsWith('每条评论以原生 UID、')).asserts;
 assert.match(binding,/原生 UID.*真实主页 URL.*recipientEvidence.*返回同一评论页.*实际 VID.*独立读回 PG/);
 assert.match(text(a.postconditions),/确切已提交且独立核验的评论可用committed_partial交103/);
});
test('103 explicitly accepts validated partial IDs without requiring the entire 102 run to pass',()=>{
 for(const key of ['scoring','mark_leads']){
  const a=activity('douyin_comment_scoring',key);assert.match(text(a.preconditions),/committed_partial/);
  assert.doesNotMatch(text(a.preconditions),/金诺102[gd]|失败102不得推进|104云profile仍未获授权/);
 }
});
test('104 回退版写回保留 PG 事实，按企业核对 Notion 或飞书，禁止复用发送准入条件',()=>{
 const a=rollbackActivity('write_back');assert.match(text(a.postconditions),/PG/);assert.match(text(a.postconditions),/feishu 另按 feishu_record_id/);assert.match(text(a.postconditions),/notion .*lead_id.*outbox\.id/);assert.match(text(a.postconditions),/投影失败单列，保留 PG 发送事实，不重发/);
 assert.doesNotMatch(text(a.preconditions),/发送账号可用|话术库有可用话术/);
});
test('cleanup permits legitimate empty work and protects unresolved prepared side effects',()=>{
 for(const a of [activity('douyin_video_processing','cleanup'),rollbackActivity('cleanup')]){
  assert.doesNotMatch(text(a.steps),/n_items>0/);assert.match(text(a.postconditions),/unknown|未知/);
 }
});
test('102 dedup claim scope binds the original producer and exact video', () => {
  const flow = load('douyin_video_processing');
  const dedup = flow.activities.find(item => item.key === 'dedup');
  const {policy, upstream} = flow.implementation.data_policy.activities.dedup;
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
  assert.match(text(dedup.preconditions), /主 Agent 用本轮任务身份验冻结输入/);
  assert.match(text(dedup.preconditions), /终态和摘要.*独立 PG 读回/);
  assert.match(text(dedup.preconditions), /scope\.video_ids.*producer_key.*scope\.upstream/);
});

test('102 dedup keeps persisted collected count separate from the page total', () => {
  const dedup = activity('douyin_video_processing','dedup');
  const criterion = dedup.postconditions.find(item => item.asserts.startsWith('PG 按业务线和 VID'));
  assert.match(criterion.asserts, /outputs\.Video.*keyword 与 comment_count.*同 VID.*持久行参数化查询原值/);
  assert.match(criterion.asserts, /主 Agent 用独立 PG 快照交叉核对/);
  assert.match(criterion.asserts, /零评论时保留原值/);
  assert.match(criterion.asserts, /原生页面评论总数均不能填补持久值/);
  assert.match(criterion.asserts, /outputs\.Video.*同 VID.*持久行参数化查询原值/);
});

test('102 dedup verifies the CAS receipt with independent row readback within its budget', () => {
  const flow = load('douyin_video_processing');
  const dedup = flow.activities.find(item => item.key === 'dedup');
  const {policy} = flow.implementation.data_policy.activities.dedup;
  assert.deepEqual(policy.update.expected,
    ['video_url','discovery_metrics','process_status','harvest_batch','judgment_status']);
  assert.deepEqual(policy.update.fields, []);
  assert.deepEqual(policy.update.set, {
    process_status:{context:'run_id',prefix:'处理中:'},
    harvest_batch:{context:'run_id'},
  });
  assert.deepEqual(policy.update.touch, ['updated_at']);
  const criterion = dedup.postconditions.find(item => item.asserts.startsWith('本批 VID 不重复'));
  assert.match(criterion.asserts, /参数化 SELECT.*逐值比较原行.*空值也须相等.*同一事务.*原子条件.*一次参数化 UPDATE/);
  assert.match(criterion.asserts, /恰好一行生效且提交成功.*再次独立 SELECT.*主 Agent 独立 PG 快照/);
  assert.match(criterion.asserts, /零行.*不能当成新认领.*多行须回滚/);
  assert.match(criterion.asserts, /终态更新原件.*恰好一行.*同一 VID.*再次独立 SELECT.*独立 PG 快照/);
  assert.match(criterion.asserts, /updated_at.*15 分钟.*snapshot_at/);
  assert.equal(dedup.budget.max_duration_s * 1000,flow.runtime.timeout_ms);
  assert.equal(flow.runtime.timeout_ms,2400000);
});
test('scoring deduplicates exact comment IDs rather than merging people into Leads',()=>{
 const a=activity('douyin_comment_scoring','scoring');assert.equal(a.idempotency.dedupe_key,'Comment.line_key+Comment.id');assert.notEqual(a.idempotency.on_duplicate,'merge');
});
test('104 回退版禁止自动重排已准备或发送状态未知的订单',()=>{
 for(const key of ['send_dm','write_back']){const a=rollbackActivity(key);assert.doesNotMatch(text(a.failure),/两轮后|连续3次|软熔断2小时/);assert.match(text(a.failure),/prepared/);assert.match(text(a.failure),/未知/);}
 assert.doesNotMatch(text(rollbackActivity('write_back').failure),/device_ui|NO_SCRIPT/);
});
test('collection acceptance retains author and own-account filtering independently of legacy step checks',()=>{
 const a=activity('douyin_video_processing','collection');assert.match(text(a.postconditions),/作者UID/);assert.match(text(a.postconditions),/自有账号/);
});

test('101 and 102 use the shared preflight lock check with original tool receipts and independent status',()=>{
 const discover=activity('douyin_video_discovery','preflight')
   ?? load('douyin_video_discovery').activities.find(item=>item.ref==='douyin_video_processing.preflight');
 assert.equal(discover.ref,'douyin_video_processing.preflight');
 const lock=activity('douyin_video_processing','preflight').postconditions.find(item=>item.asserts.startsWith('本轮执行者实际持有'));
 assert.match(lock.asserts,/设备预检原件.*Task\/run.*硬件与 owner/);
 assert.match(lock.asserts,/本地锁取得回执.*锁归属及有效性/);
 assert.match(lock.asserts,/独立 Brain 中央租约原件核硬件.*Task owner.*租约版本及有效期/);
 assert.match(lock.asserts,/任一来源缺失.*身份不符或锁到期均不得通过/);
});

test('104 四步回退保留发送动作的执行约束与交件条件', () => {
  const send = rollbackActivity('send_dm');
  assert.match(send.execution.via, /通用原子登记/);
  assert.match(send.execution.via, /子 Agent.*直接操作/);
  assert.ok(send.postconditions.some(condition => ["仅实际发送路径保留 sender、"].some(prefix => condition.asserts.startsWith(prefix))));
});
