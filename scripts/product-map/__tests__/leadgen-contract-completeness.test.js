import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';
import { parse } from 'yaml';
import { qualificationBudget } from '../../../services/phone-adb-controller/registered-activity/qualification-budget.mjs';
import { runProbes } from '../../../services/phone-adb-controller/verify-step.mjs';

const { loadChecks } = createRequire(import.meta.url)('../../../services/phone-adb-controller/checks/probes-lib.js');

const root = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const workflows = [
  'douyin_video_discovery',
  'douyin_video_processing',
  'douyin_comment_scoring',
  'douyin_lead_outreach',
];

test('四条获客流程的每个 Activity 都有可展示的业务合同', () => {
  let uniqueActivities = 0;
  for (const key of workflows) {
    const doc = parse(readFileSync(resolve(root, `product-map/contracts/${key}.yaml`), 'utf8'));
    for (const activity of doc.activities) {
      if (activity.ref) continue;
      uniqueActivities += 1;
      const label = `${key}.${activity.key}`;
      const method = activity.implementation_bindings.find(binding => !binding.purpose && binding.kind === 'skill');
      const header = parse(readFileSync(resolve(root, method.path), 'utf8').split('---\n')[1]);
      assert.equal(header.metadata.activity_ref, label);
      assert.equal(header.metadata.activity_version, activity.version, label);
      assert.equal(header.metadata.version, method.version, method.path);
      assert.ok(activity.promise?.trim().length >= 8, `${label} 缺业务承诺`);
      for (const input of activity.inputs) {
        assert.ok(input.source?.trim(), `${label} ${input.type} 缺输入来源`);
      }
      for (const output of activity.outputs) {
        assert.ok(output.destination?.trim(), `${label} ${output.type} 缺输出去向`);
      }
      const candidates = activity.sample_candidates;
      assert.equal(candidates?.owner_labeled, false, `${label} 不得把历史候选冒充业务已确认样本`);
      assert.equal(candidates?.current_skill_verified, false, `${label} 不得把历史代码运行冒充当前 Skill 实机验收`);
      assert.equal(candidates?.activity_key, activity.key, `${label} 候选索引的 Activity 身份不一致`);
      assert.equal(candidates?.index, 'services/phone-adb-controller/__tests__/fixtures/leadgen-historical-evidence-index.json');
      const index = JSON.parse(readFileSync(resolve(root, candidates.index), 'utf8'));
      for (const workflowKey of candidates.workflow_keys) {
        assert.ok(index.workflows?.[workflowKey]?.activities?.[activity.key], `${label} 的 ${workflowKey} 候选证据不存在`);
      }
      for (const condition of activity.postconditions) {
        assert.doesNotMatch(condition.asserts, /保留原后置条件/, `${label} ${condition.probe} 验收条件是占位文本`);
      }
    }
  }
  assert.equal(uniqueActivities, 12);
});

test('101 按原Video字段交接指标结构并核对原始证据', () => {
  const doc = parse(readFileSync(resolve(root, 'product-map/contracts/douyin_video_discovery.yaml'), 'utf8'));
  const collect = doc.activities.find(activity => activity.key === 'collect_videos');
  const video = collect.outputs.find(output => output.type === 'Video');
  assert.deepEqual(video.fields, ['line_key', 'video_id', 'video_url', 'title', 'keyword', 'comment_count',
    'discovery_metrics', 'harvest_batch', 'author']);
  const check = collect.postconditions.find(condition => ["在正式 outputs."].some(prefix => condition.asserts.startsWith(prefix)));
  assert.match(check.asserts, /outputs\.Video/);
  const run = collect.outputs.find(output => output.type === 'Run');
  assert.match(run.destination, /实际操作、提交和读回终态.*执行提案状态/);
  assert.match(check.asserts, /仅原始XML .*evidence\.xml.*可由原件引用交付/);
  assert.match(check.asserts, /原XML或PNG.*SHA256.*持久行/);
  const readback = collect.postconditions.find(condition => ["按本轮原生 PG 客户端参数化写入的原始回执"].some(prefix => condition.asserts.startsWith(prefix)));
  assert.match(readback.asserts, /写前和写后原件.*保留原处理状态、转写、实采 comment_count 和既有 harvest_batch/);
  assert.match(readback.asserts, /参数化写入的原始回执.*新增或更新.*事务提交结果.*独立读回.*仅已恢复的读回不证明发生了新提交/);
  assert.equal(collect.required_host_tools, undefined);
  assert.deepEqual(doc.implementation.data_policy.activities.collect_videos.operations, ['read', 'insert', 'update']);
  const {fixed_fields, update} = doc.implementation.data_policy.activities.collect_videos.policy;
  assert.equal(fixed_fields.harvest_batch.context, 'run_id');
  assert.ok(update.expected.includes('harvest_batch'));
  assert.deepEqual([...update.fields].sort(), ['discovery_metrics', 'video_url']);
  assert.equal(update.set?.harvest_batch, undefined);
  assert.match(collect.side_effects[0].description, /写前 process_status 为“评论已采”/);
  assert.match(collect.side_effects[0].description, /写入表为 zenithjoy\.leadgen_videos/);
  assert.doesNotMatch(collect.side_effects[0].description, /评论行的历史来源/);
});

test('101 和 102 的通用预检复用同一合同并交接账号', () => {
  const discovery = parse(readFileSync(resolve(root, 'product-map/contracts/douyin_video_discovery.yaml'), 'utf8'));
  const authority = parse(readFileSync(resolve(root, 'product-map/contracts/douyin_video_processing.yaml'), 'utf8'));
  const preflight = authority.activities.find(activity => activity.key === 'preflight');
  assert.ok(discovery.activities.some(activity => activity.ref === 'douyin_video_processing.preflight'));
  assert.ok(preflight.outputs.some(output => output.type === 'Account'));
  assert.equal(preflight.delivery.report, undefined);
  assert.match(preflight.postconditions.find(c => ["手机原生登录账号与本次注","原生登录发送账号、公司/"].some(prefix => c.asserts.startsWith(prefix))).asserts, /原生登录账号.*注册账号/);
});

test('共享预检外层截止保留已测账号读回和独立验收的时间', () => {
  const discoveryKey = 'douyin_video_discovery';
  const processingKey = 'douyin_video_processing';
  const readContract = key => parse(readFileSync(resolve(root, `product-map/contracts/${key}.yaml`), 'utf8'));
  const discovery = readContract(discoveryKey);
  const processing = readContract(processingKey);
  const { budget } = processing.activities.find(activity => activity.key === 'preflight');
  assert.ok(discovery.activities.some(activity => activity.ref === `${processingKey}.preflight`));

  // ca765b64 left 278.2 s of its frozen 900 s deadline for account-current.
  const observedBeforeAccountMs = 900_000 - 278_200;
  const nativeAccountLimitMs = 340_000;
  const independentEvidenceLimitMs = 120_000;
  const heartbeatReserveMs = budget.heartbeat_s * 1_000;
  const minimumBudgetMs = observedBeforeAccountMs + nativeAccountLimitMs
    + independentEvidenceLimitMs + heartbeatReserveMs;
  assert.ok(budget.max_duration_s * 1_000 >= minimumBudgetMs,
    `冻结预检预算 ${budget.max_duration_s * 1_000} ms 短于已测前置步骤及账号取证所需 ${minimumBudgetMs} ms`);
  assert.deepEqual(budget, { max_duration_s: processing.runtime.timeout_ms / 1000, heartbeat_s: 60 });

  for (const key of ['douyin_video_discovery', 'douyin_video_processing']) {
    const profile = JSON.parse(readFileSync(resolve(root, `services/phone-adb-controller/registered-activity/profiles/${key}.json`), 'utf8'));
    assert.deepEqual(profile.contract.activities.find(activity => activity.key === 'preflight').budget, budget, key);
  }
});

test('共享预检由 Agent 现场核对公司账号和设备', () => {
  const text = readFileSync(resolve(root, 'services/phone-adb-controller/skills/douyin-leadgen-activity-102-preflight/SKILL.md'), 'utf8');
  assert.match(text, /公司.*账号|账号.*公司/);
  assert.match(text, /本人主页/);
  assert.match(text, /本地锁/);
});

test('共享预检的定时闸不误写成手动活动条件', () => {
  const doc = parse(readFileSync(resolve(root, 'product-map/contracts/douyin_video_processing.yaml'), 'utf8'));
  const preflight = doc.activities.find(activity => activity.key === 'preflight');
  assert.ok(preflight.preconditions.every(condition => !condition.includes('harvest-cron.sh:')));
  assert.ok(preflight.preconditions.some(condition =>
    /Brain 原始派单.*冻结的绝对截止时间.*当前时间须在截止内/.test(condition)));
});

test('101 与 102 共用收尾契约并按本轮真实资源核验', () => {
  const discovery = parse(readFileSync(resolve(root, 'product-map/contracts/douyin_video_discovery.yaml'), 'utf8'));
  const processing = parse(readFileSync(resolve(root, 'product-map/contracts/douyin_video_processing.yaml'), 'utf8'));
  assert.ok(discovery.activities.some(activity => activity.ref === 'douyin_video_processing.cleanup'));
  const cleanup = processing.activities.find(activity => activity.key === 'cleanup');
  assert.match(cleanup.outputs.find(output => output.type === 'Run').destination, /本次检查之后生成.*无须另有收尾成功回执/);
  const lock = cleanup.postconditions.find(condition => ["只释放本轮实际持有且已安","只释放本run确实持有且"].some(prefix => condition.asserts.startsWith(prefix)));
  assert.match(lock.asserts, /只释放本轮实际持有且已安全停稳/);
  assert.match(lock.asserts, /设备锁和视频租约各自的释放原回执.*独立资源读回核验/);
  assert.match(lock.asserts, /保留 prepared、已发或 unknown/);
  assert.match(lock.asserts, /无认领调用且独立行状态无本轮处理租约，业务 claim 释放不适用；设备仍须核本轮归属/);
  const terms = cleanup.postconditions.map(item => item.asserts).join(' ');
  assert.match(terms, /standalone_review_required.*续租.*不.*接管/);
  assert.match(terms, /宿主.*释放.*Task.*run.*设备.*锁类型.*owner/);
  assert.match(terms, /转写未决.*设备.*归还.*资格/);
  assert.match(cleanup.failure.needs_human.cases.join(' '), /独立可读的工件.*仅凭汇总自检不能证明交件完整/);
});

test('104 订单生命周期与发送结果由完整合同规定', () => {
  const doc = parse(readFileSync(resolve(root, 'product-map/contracts/douyin_lead_outreach.yaml'), 'utf8'));
  const activity = Object.fromEntries(doc.activities.filter(a => a.key).map(a => [a.key, a]));
  assert.ok(!activity.preflight.outputs.some(output => output.type === 'OutreachOrder'));
  assert.equal(activity.preflight.compatibility, 'breaking');
  assert.ok(activity.send_dm.inputs.some(input => input.type === 'OutreachOrder'));
  assert.equal(activity.send_dm.outputs.find(output => output.type === 'OutreachOrder').effect, 'update');
  assert.equal(activity.send_dm.required_host_tools, undefined);
  assert.match(activity.send_dm.postconditions.find(condition => ["仅实际发送路径保留 sender、"].some(prefix => condition.asserts.startsWith(prefix))).asserts,
    /sender、baseline、draft、recipient、returned 五份原生证据.*通用原子登记/);
  assert.ok(activity.send_dm.preconditions.some(condition => /无通用原子登记.*不点击发送/.test(condition)));
  assert.equal(activity.send_dm.compatibility, 'breaking');
  assert.equal(activity.write_back.outputs.find(output => output.type === 'OutreachOrder').effect, 'update');
  assert.equal(activity.write_back.compatibility, 'breaking');
  assert.ok(activity.send_dm.postconditions.some(condition => ["仅实际发送路径保留 sender、"].some(prefix => condition.asserts.startsWith(prefix))));
  assert.ok(activity.send_dm.postconditions.some(condition => ["实际领取原单与批准公司、"].some(prefix => condition.asserts.startsWith(prefix))));
  assert.ok(!activity.send_dm.known_gaps?.some(gap => gap.gap.includes('硬性 Activity probe')));
});
test('103 评分与线索交付分段验收', () => {
  const doc = parse(readFileSync(resolve(root, 'product-map/contracts/douyin_comment_scoring.yaml'), 'utf8'));
  const scoring = doc.activities.find(activity => activity.key === 'scoring');
  const markLeads = doc.activities.find(activity => activity.key === 'mark_leads');
  const score = scoring.postconditions.find(condition => ["逐精确 ID 用独立 P"].some(prefix => condition.asserts.startsWith(prefix))).asserts;
  assert.match(score, /独立 PG 读回.*参数化条件更新原回执.*同 Task\/run\/Activity\/动作/);
  assert.match(score, /只作一次业务判断.*不创建 Lead\/outbox/);
  const marking = markLeads.postconditions.map(c => c.asserts).join(' ');
  assert.match(marking, /Lead.*落地.*推进评论/);
  assert.match(marking, /Lead.*同事务outbox逐ID可读.*不相关对象不得有Lead\/outbox/);
});

test('102 判定和采集按本轮资源、实际登录与原生视频身份证明验收', () => {
  const doc = parse(readFileSync(resolve(root, 'product-map/contracts/douyin_video_processing.yaml'), 'utf8'));
  const activities = Object.fromEntries(doc.activities.map(activity => [activity.key, activity]));
  for (const key of ['qualification', 'collection']) {
    const preconditions = activities[key].preconditions.join(' ');
    assert.match(preconditions, /本人页原件/);
    assert.match(preconditions, /本轮资源分配信息/);
    assert.match(preconditions, /本地设备锁原件/);
    assert.match(preconditions, /规范链接/);
    assert.doesNotMatch(preconditions, /host\.receipts|checker-input\/identity\.json|phone\/account-current/);
  }
  const qualification = activities.qualification.postconditions.map(item => item.asserts).join('\n');
  assert.match(qualification, /同一 VID.*租户、认领、政策与播放进度/);
  assert.match(qualification, /原音频和 WAV 的摘要、百炼原始响应及请求标识/);
  assert.match(qualification, /断音、跳播或换片未排除时保留 unknown/);
  assert.match(qualification, /持久化读回.*唯一一次转写与写入/);
  assert.doesNotMatch(qualification, /qualify-prepare|qualify-submit|receipts\//);
  const collection = activities.collection.postconditions.find(c => ["每条评论以原生 UID、"].some(prefix => c.asserts.startsWith(prefix))).asserts;
  assert.match(collection, /原生页面与现场动作序列.*已验收的资格视频身份.*连续性未证须重新取得原生身份/);
});


test('102 合法空结果收尾及采集账号使用同轮原件', () => {
  const doc = parse(readFileSync(resolve(root, 'product-map/contracts/douyin_video_processing.yaml'), 'utf8'));
  const qualification = doc.activities.find(activity => activity.key === 'qualification');
  const collection = doc.activities.find(activity => activity.key === 'collection');
  const account = collection.inputs.find(input => input.type === 'Account');
  const empty = qualification.failure.empty_ok.find(reason => reason.includes('全部按冻结政策判为 rejected'));
  assert.match(empty ?? '', /全部条款通过后必须以 empty .*进入 cleanup/);
  assert.match(empty, /存在 unknown .*不能判 empty/);
  assert.deepEqual(account.fields, ['sender_id', 'nickname']);
  assert.match(account.source, /Account\.sender_id.*真实本人主页原件.*冻结的公司设备账号绑定/);
  assert.match(account.source, /同一任务、运行和设备.*按本人页可见资料取得昵称.*缺失或含糊时保留未知/);
  assert.match(collection.preconditions[0], /只接收.*matched/);
});

test('101 Skill 使用本次冻结关键词和筛选', () => {
  const text = readFileSync(resolve(root, 'services/phone-adb-controller/skills/douyin-leadgen-activity-101-collect-videos/SKILL.md'), 'utf8');
  assert.match(text, /从冻结输入读取业务范围/);
  assert.match(text, /关键词/);
  assert.match(text, /筛选/);
});

test('四条流程发行仅加载 Workflow 和 Activity Skill', () => {
  for (const workflow of workflows) {
    const {profile, contract} = JSON.parse(readFileSync(resolve(root, `services/phone-adb-controller/registered-activity/profiles/${workflow}.json`), 'utf8'));
    assert.equal(profile.workflow_agent.resource_provider, undefined);
    assert.equal(profile.workflow_agent.result_verifier, undefined);
    for (const activity of contract.activities) {
      assert.equal(activity.runtime.executor_kind, 'agent');
      assert.equal(profile.skill_runtime.activities[activity.key].checker, undefined);
      assert.match(profile.skill_runtime.activities[activity.key].skill, /\/SKILL\.md$/);
    }
  }
});

test('正式交件按现场原始证据验收，不强制预制业务调用、回包格式或脚本', () => {
  for (const flow of ['douyin_video_discovery','douyin_video_processing','douyin_comment_scoring','douyin_lead_outreach']) {
    const raw = readFileSync(resolve(root,'product-map/contracts/'+flow+'.yaml'),'utf8');
    const legacy = raw.match(/\b(?:record_stores|record_read|record_update|record_insert|asr_transcribe|company_snapshot|phone_tree|phone_screenshot|phone_artifact|phone_close_app|phone_foreground|phone_return_safe_desktop|phone_release|video_release|pg\.rows|link_resolve|outbox_deliver)\b|key、expected、changes|登记工具|[\w-]+\.(?:sh|js)\b/);
    assert.equal(legacy?.[0],undefined,flow+' 强制旧执行路径 '+legacy?.[0]);
  }
});

test('102 认领需要逐行比较与独立读回，向 103 交付同一条评论的点击和返回证据', () => {
  const {activities} = parse(readFileSync(resolve(root,'product-map/contracts/douyin_video_processing.yaml'),'utf8'));
  const criteria = key => activities.find(a => a.key === key).postconditions.map(c => c.asserts).join(' ');
  const claim = criteria('dedup');
  assert.match(claim,/参数化 SELECT.*video_url、discovery_metrics、process_status、harvest_batch、judgment_status.*同一事务.*UPDATE.*处理中:<run_id>.*harvest_batch.*updated_at/);
  assert.match(claim,/恰好一行.*独立 PG 快照.*零行.*竞争.*多行.*回滚.*未知.*不重发/);
  const proof = criteria('collection');
  assert.match(proof,/点击前的评论行.*头像坐标.*时间.*现场动作回执.*同一主页.*同一评论.*四份原件引用/);
  assert.match(proof,/同一 VID.*连续.*独立.*103/);
});

test('103 恢复已评分评论时保留原评分运行，配送仍绑定本次动作', () => {
  const doc = parse(readFileSync(resolve(root, 'product-map/contracts/douyin_comment_scoring.yaml'), 'utf8'));
  const mark = doc.implementation.data_policy.activities.mark_leads;
  const {lead, outbox, finalize} = mark.by_store;
  const score = {context: 'scoring_run_id'};
  assert.deepEqual(lead.policy.prerequisite.match['judgment_config.run_id'], score);
  assert.deepEqual(outbox.policy.prerequisite[0].match['judgment_config.run_id'], score);
  assert.deepEqual(finalize.policy.update.expected_context['judgment_config.run_id'], score);
  assert.deepEqual(outbox.metadata.context['payload.scoring_run'], ['scoring_run_id']);
  assert.deepEqual(outbox.metadata.context['payload.run'], ['run_id']);
  assert.equal(outbox.policy.fixed_fields.run_tag.context, 'run_id');
  assert.equal(finalize.policy.update.prerequisite.match.run_tag.context, 'run_id');
  assert.ok(outbox.policy.read_only_fields.includes('state'));
  assert.equal(finalize.policy.update.prerequisite.match.line_key.context, 'line');
  assert.deepEqual(finalize.policy.update.prerequisite.match.comment_id.path, ['selected', 'id']);
  assert.deepEqual(finalize.policy.update.prerequisite.match.state.one_of.map(item => item.value), ['confirmed', 'protected']);
  assert.match(mark.scoring_run_id, /score_sha256/);
});

test('103 既有采样单无需恢复参数，恢复单只引用原任务和授权决定', () => {
  const schema = JSON.parse(readFileSync(resolve(root, 'services/phone-adb-controller/leadgen-foundation/schemas/103.json')));
  const [scope] = schema.properties.business.properties.scope.oneOf;
  for (const name of ['prior_scoring_task_id', 'delivery_decision_id']) {
    assert.equal(scope.required.includes(name), false);
    assert.equal(scope.properties[name].pattern, scope.properties.comment_ids.items.pattern);
    assert.equal(scope.properties[name].type, 'string');
  }
  assert.equal(scope.additionalProperties, false);
});

test('103 实际派单校验拒绝半份恢复依据和调用者自报的授权', () => {
  const Ajv = createRequire(import.meta.url)('ajv');
  const schema = parse(readFileSync(resolve(root, 'product-map/contracts/douyin_comment_scoring.yaml'), 'utf8')).runtime.input_schema;
  const validate = new Ajv({strict: true}).compile(schema);
  const comment = '10000000-0000-4000-8000-000000000001';
  const task = '20000000-0000-4000-8000-000000000002';
  const decision = '30000000-0000-4000-8000-000000000003';
  const accepts = extra => validate({binding_key: 'sample', business: {scope: {
    input_mode: 'committed_partial_ids', comment_ids: [comment], sources: {[comment]: task}, ...extra,
  }}});
  assert.equal(accepts({}), true);
  const other = '10000000-0000-4000-8000-000000000002';
  assert.equal(accepts({comment_ids: [comment, other]}), false);
  assert.equal(accepts({sources: {[comment]: task, [other]: task}}), false);
  const refs = {prior_scoring_task_id: task, delivery_decision_id: decision};
  assert.equal(accepts(refs), true);
  assert.equal(accepts({prior_scoring_task_id: task}), false);
  assert.equal(accepts({delivery_decision_id: decision}), false);
  assert.equal(accepts({...refs, approved: true}), false);
  assert.equal(accepts({...refs, delivery_decision_id: 'approved'}), false);
});

test('业务步骤共享整单剩余窗口，收尾预留独立读回时间', () => {
  for (const key of workflows) {
    const { runtime } = parse(readFileSync(resolve(root, `product-map/contracts/${key}.yaml`), 'utf8'));
    const profile = JSON.parse(readFileSync(resolve(root, runtime.profile_ref.path), 'utf8'));
    for (const item of profile.contract.activities) {
      const limit = item.runtime.phase === 'finalize' ? runtime.cleanup_timeout_ms - 120_000 : runtime.timeout_ms;
      assert.equal(item.budget.max_duration_s * 1000, limit, `${key}.${item.key}`);
    }
  }
});

const commentId = '10000000-0000-4000-8000-000000000001';
const scoring = {input_mode: 'committed_partial_ids', comment_ids: [commentId], sources: {[commentId]: 'run102'}};
const outreach = {
  record_id: 'record', comment_id: commentId, lead_id: 'lead', target_douyin_id: 'target',
  profile_url: 'https://example.invalid/profile', source_102_run: 'run102', source_103_run: 'run103',
};
for (const [workflow, specified, limits] of [
  ['douyin_comment_scoring', scoring, {}],
  ['douyin_lead_outreach', outreach, {handoff_limit: 1, read_only: true}],
]) {
  test(workflow + ' 保留指定单，队列单限绑定公司、最早优先、逐单有界且不授权外发', () => {
    const Ajv = createRequire(import.meta.url)('ajv');
    const doc = parse(readFileSync(resolve(root, 'product-map/contracts/' + workflow + '.yaml'), 'utf8'));
    const schema = JSON.parse(readFileSync(resolve(root, doc.input_schema.$ref)));
    assert.deepEqual(doc.runtime.input_schema, schema);
    const validate = new Ajv({strict: true, allErrors: false}).compile(schema);
    const dispatch = scope => ({binding_key: 'fixture', business: {scope}});
    const accepts = scope => validate(dispatch(scope));
    const queue = {input_mode: 'company_queue', company_scope: 'binding_key', check_limit: 1,
      order: 'oldest_first', ...limits};
    assert.equal(accepts(specified), true);
    assert.equal(accepts({...specified, check_limit: 1}), false);
    assert.equal(accepts(queue), true);
    assert.equal(accepts({...queue, check_limit: 50}), true);
    assert.equal(validate({business: {scope: queue}}), false);
    for (const key of Object.keys(queue)) {
      const partial = {...queue};
      delete partial[key];
      assert.equal(accepts(partial), false, key);
    }
    for (const value of [0, -1, 51, 1.5, '1', null]) {
      assert.equal(accepts({...queue, check_limit: value}), false, String(value));
    }
    for (const override of [{...specified, ...queue}, {company_scope: 'all'}, {company_id: 'other'},
      {order: 'newest_first'}, {send: true}, {read_only: false}, {handoff_limit: 2},
      {approved: true}, {delivery_decision_id: commentId}, {input_mode: 'unknown'}]) {
      assert.equal(accepts({...queue, ...override}), false, JSON.stringify(override));
    }
  });
}

test('101 多屏补池入参有界，保留旧首屏和单次采样', () => {
  const Ajv = createRequire(import.meta.url)('ajv');
  const doc = parse(readFileSync(resolve(root, 'product-map/contracts/douyin_video_discovery.yaml'), 'utf8'));
  assert.deepEqual(doc.runtime.input_schema, JSON.parse(readFileSync(resolve(root, doc.input_schema.$ref))));
  const validate = new Ajv({strict:true}).compile(doc.runtime.input_schema);
  const valid = (search_filters, quota = {max_attempts:60}) =>
    validate({binding_key:'test',business:{keyword:'AI办公',search_filters,...quota}});
  const pool = {target_new:20,max_screens:30};
  const filters = {sort:'most_liked',duration:'unlimited',location:'unlimited',scope:'unlimited',time_layer:'one_week',pool};
  assert.ok(valid({}, {max_candidates:4}));
  assert.ok(valid({}, {max_attempts:1}));
  for (const time_layer of ['one_day','one_week','thirty_days','six_months']) assert.ok(valid({...filters,time_layer}));
  for (const bad of [{target_new:1},{max_screens:1},{...pool,max_screens:101},{...pool,target_new:0},null]) {
    assert.equal(valid({...filters,pool:bad}),false);
  }
  assert.equal(valid({...filters,time_layer:'all'}),false);
  assert.equal(valid(filters,{max_candidates:4}),false);
});

test('102 独立来源保留抖音分享短链、分享页和标准视频地址，拒绝站外和非视频路径', () => {
  const Ajv = createRequire(import.meta.url)('ajv');
  const doc = parse(readFileSync(resolve(root, 'product-map/contracts/douyin_video_processing.yaml'), 'utf8'));
  assert.deepEqual(doc.runtime.input_schema, JSON.parse(readFileSync(resolve(root, doc.input_schema.$ref))));
  const accepts = new Ajv({strict:true}).compile(doc.runtime.input_schema.properties.business.properties.scope.properties.video_url);
  const id = '7711111111111111111';
  for (const link of [
    'https://v.douyin.com/Ab_12-Cd/',
    'https://v.douyin.com/Ab12',
    `https://www.iesdouyin.com/share/video/${id}/`,
    `https://www.douyin.com/video/${id}`,
  ]) assert.ok(accepts(link), link);
  for (const link of [
    'http://v.douyin.com/Ab12/', 'https://v.douyin.com.evil.test/Ab12/',
    'https://v.douyin.com@evil.test/Ab12/', 'https://v.douyin.com/',
    'https://v.douyin.com/Ab12/?next=evil', 'https://v.douyin.com/Ab12/\n',
    'https://www.iesdouyin.com/share/video/123/', `https://www.iesdouyin.com/share/user/${id}/`,
    `https://www.douyin.com/video/${id}/extra`, '复制打开抖音 https://v.douyin.com/Ab12/',
  ]) assert.equal(accepts(link), false, link);
});

test('102 仅允许原始链接按同企业、同 VID 核验后认领', () => {
  const doc = parse(readFileSync(resolve(root, 'product-map/contracts/douyin_video_processing.yaml'), 'utf8'));
  const policy = doc.implementation.data_policy;
  assert.deepEqual(policy.activities.dedup.upstream.direct_record.row_url, ['video_url']);
  assert.match(policy.evidence, /同企业持久行的 video_url 原文/);
  assert.match(policy.evidence, /短链.*逐跳核实同一 VID.*无法核实.*不得认领/);
});

function handoff(workflow, key) {
  const document = parse(readFileSync(resolve(root, 'product-map/contracts', workflow + '.yaml'), 'utf8'));
  return document.activities.find(activity => activity.key === key);
}

test('101 补池未满仍交付实际新增，重复发现不覆盖历史批次', () => {
  const collect = handoff('douyin_video_discovery', 'collect_videos');
  const terms = collect.postconditions.map(c => c.asserts).join(' ');
  assert.match(terms, /未满|不足|未达目标/);
  assert.match(terms, /新增.*提交.*独立读回.*target_new/);
  assert.match(terms, /明确为零.*不得入库/);
  assert.match(terms, /重复发现.*保留.*harvest_batch.*discovery_metrics[.]run_id/);
  assert.match(collect.steps.find(s => s.key === 'switch_video_tab').check, /综合/);
});

test('102 计费前排除跨轮，已提交和未知请求不可再次转写', () => {
  const qualification = handoff('douyin_video_processing', 'qualification');
  const terms = qualification.postconditions.map(c => c.asserts).join(' ');
  for (const rule of [/1\.5\s*倍速/, /180\s*秒/, /跨轮/, /计费前|提交前/, /未提交.*恢复/, /未知.*对账/, /不重发/, /阶段/, /已提交.*结果/]) {
    assert.match(terms, rule);
  }
});

test('102 恢复仍受原 VID 及录音、转写、判断各一次的额度约束', () => {
  const coverage = {
    kind: 'full_video', source_duration_display_seconds: 102, capture_max_seconds: 180,
    max_capture_sessions: 1, max_asr_calls: 1, max_judge_primary_calls: 1, asr_max_request_seconds: 120,
  };
  const budget = (limits, vid = 'v1') => qualificationBudget({
    scope: {qualification_input: {video_id: 'v1', coverage: {...coverage, ...limits}}},
  }, vid);
  assert.deepEqual(budget({}), {duration: 102, captureMax: 180, asrMax: 120});
  assert.throws(() => budget({}, 'v2'), /COVERAGE_INPUT/);
  const longClip = {scope: {qualification_input: {video_id: 'v1', coverage: {
    ...coverage, source_duration_display_seconds: 240, capture_max_seconds: 300,
  }}}};
  assert.equal(qualificationBudget({...longClip, qualification_coverage_seconds: 240}, 'v1').duration, 240);
  assert.throws(() => qualificationBudget({...longClip, qualification_coverage_seconds: 180}, 'v1'),
    /COVERAGE_DURATION_CONFLICT/);
  for (const limit of ['max_capture_sessions', 'max_asr_calls', 'max_judge_primary_calls']) {
    assert.throws(() => budget({[limit]: 2}), /COVERAGE_INPUT/);
  }
});

test('103 缺证单项隔离，原评论恢复不重复累计线索', () => {
  const scoring = handoff('douyin_comment_scoring', 'scoring');
  const terms = scoring.postconditions.map(c => c.asserts).join(' ');
  assert.match(terms, /缺证.*(?:其余|其他|其它)/);
  const marking = handoff('douyin_comment_scoring', 'mark_leads');
  assert.match(marking.steps[0].check, /首次关联|新评论|同一评论不重复/);
});

test('104 无限制提示不能证明成功，结果未知禁止重发', () => {
  const send = handoff('douyin_lead_outreach', 'send_dm');
  const delivery = send.steps.find(s => s.key === 'verify_delivery');
  assert.match(delivery.check, /未知/);
  assert.match(delivery.check, /气泡|送达证据/);
  assert.match(send.failure.retryable.join(' '), /未知.*不.*重发/);
  assert.match(send.preconditions.join(' '), /本人持有.*未尝试.*无在途.*首次占位/);
  const writeBack = handoff('douyin_lead_outreach', 'write_back');
  assert.match(writeBack.preconditions.join(' '), /tenant_id.*company_id.*line_key.*workspace.platform.*归属不唯一即停止/);
  assert.match(writeBack.postconditions.map(c => c.asserts).join(' '), /notion.*lead_id.*outbox\.id.*feishu_record_id.*不重发/);
});

test('102 已核子集与未决项分别交付，正式采样不能借普通 API 绕过上游终态', () => {
  const collection = handoff('douyin_video_processing', 'collection');
  const terms = collection.postconditions.map(c => c.asserts).join(' ');
  assert.match(terms, /提交回执.*独立读回.*身份原件.*正文逐字一致/);
  assert.match(terms, /已核子集.*未决.*partial/);
  assert.match(terms, /下一条.*复核.*收尾.*租约/);
  for (const key of ['scoring', 'mark_leads']) {
    const admission = handoff('douyin_comment_scoring', key).preconditions.join(' ');
    assert.match(admission, /正式采样.*source_run.*成功终态.*reconciliation.*spans.*qualification.*collection/);
    assert.match(admission, /不得.*普通 API.*绕过/);
  }
});

test('103 内部标记可独立交付，待配送不能冒充评论终态，恢复不重评', () => {
  const mark = handoff('douyin_comment_scoring', 'mark_leads');
  const terms = mark.postconditions.map(c => c.asserts).join(' ');
  assert.match(terms, /内部单.*已标记.*未配送.*held.*不等待/);
  assert.match(terms, /内部单.*标记完成.*held.*待分拣/);
  assert.match(terms, /pending.*待分拣.*不重评/);
  assert.match(terms, /confirmed.*protected.*已分拣/);
  assert.match(terms, /protected.*不.*配送成功/);
});

test('102 冻结授权约束目标覆盖，未发证据不增加可用调用次数', () => {
  const terms = handoff('douyin_video_processing', 'qualification').postconditions.map(c => c.asserts).join(' ');
  assert.match(terms, /180 秒.*自然终点/);
  assert.match(terms, /循环.*原生进度.*音轨.*边界.*unknown.*不提交/);
  assert.match(terms, /qualification_coverage_seconds.*授权不足.*未决.*不提交/);
  assert.match(terms, /prepare.*connect.*未提交.*剩余.*max_asr_calls/);
});
