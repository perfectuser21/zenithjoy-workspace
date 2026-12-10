import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';
import { parse } from 'yaml';
import { runProbes } from '../../../services/phone-adb-controller/verify-step.mjs';
import { FACT_TOOL_DESCRIPTION } from '../../../services/phone-adb-controller/leadgen-foundation/checker-facts.mjs';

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

test('101 按原Video字段交接指标结构，原XML由通用Checker独立读取', () => {
  const doc = parse(readFileSync(resolve(root, 'product-map/contracts/douyin_video_discovery.yaml'), 'utf8'));
  const collect = doc.activities.find(activity => activity.key === 'collect_videos');
  const video = collect.outputs.find(output => output.type === 'Video');
  assert.deepEqual(video.fields, ['line_key', 'video_id', 'video_url', 'title', 'keyword', 'comment_count',
    'discovery_metrics', 'harvest_batch', 'author']);
  const check = collect.postconditions.find(condition => condition.probe === 'disc_candidates_persisted');
  assert.match(check.asserts, /outputs\.Video/);
  const run = collect.outputs.find(output => output.type === 'Run');
  assert.match(run.destination, /实际操作、提交和读回终态.*执行提案状态/);
  assert.match(check.asserts, /仅原始XML .*evidence\.xml.*可由原件引用交付/);
  assert.match(check.asserts, /原XML或PNG.*SHA256.*持久行/);
  const readback = collect.postconditions.find(condition => condition.probe === 'videos_readback');
  assert.match(readback.asserts, /写前和写后原件.*保留原处理状态、转写、实采 comment_count 和既有 harvest_batch/);
  assert.match(readback.asserts, /通用记录的写入回执.*inserted 或 updated.*独立读回.*仅已恢复的读回不证明发生了新提交/);
  for (const tool of ["record_read", "record_insert", "record_update"]) assert.ok(collect.required_host_tools.includes(tool));
  assert.ok(!collect.required_host_tools.includes("video_commit"));
  assert.match(collect.side_effects[0].description, /写前 process_status 为“评论已采”/);
  assert.match(collect.side_effects[0].description, /写入表为 zenithjoy\.leadgen_videos/);
  assert.doesNotMatch(collect.side_effects[0].description, /评论行的历史来源/);
});

test('101 和 102 的通用预检复用同一合同，历史冻结包保留自己的完工报告', () => {
  const discovery = parse(readFileSync(resolve(root, 'product-map/contracts/douyin_video_discovery.yaml'), 'utf8'));
  const authority = parse(readFileSync(resolve(root, 'product-map/contracts/douyin_video_processing.yaml'), 'utf8'));
  const preflight = authority.activities.find(activity => activity.key === 'preflight');
  const report = preflight.delivery.report;
  assert.ok(discovery.activities.some(activity => activity.ref === 'douyin_video_processing.preflight'));
  const { scope, role } = report.files.account;
  assert.deepEqual({ scope, role }, { scope: 'handoff', role: 'account' });
  assert.ok(report.criteria.outputs_1.includes('account'));
  assert.ok(report.criteria.postconditions_1.includes('account'));
  assert.match(preflight.postconditions.find(c => c.probe === 'pf_account_verified').asserts, /原生登录账号.*注册账号/);
  assert.equal(report.facts.native.operation, 'phone_lease');
  const historicalReports = [101, 102].map(id => {
    const file = resolve(root, `services/phone-adb-controller/leadgen-foundation/profiles/${id}.json`);
    const { contract } = JSON.parse(readFileSync(file, 'utf8'));
    return contract.activities.find(activity => activity.key === 'preflight').acceptance.document.delivery.report;
  });
  assert.deepEqual(historicalReports[0], historicalReports[1]);
  assert.deepEqual(historicalReports[0].files.account, report.files.account);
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
  assert.deepEqual(budget, { max_duration_s: 1_200, heartbeat_s: 60 });

  for (const id of ['101', '102', '101-lightweight', '101-single-check']) {
    const file = resolve(root, `services/phone-adb-controller/leadgen-foundation/profiles/${id}.json`);
    const { contract } = JSON.parse(readFileSync(file, 'utf8'));
    const preflight = contract.activities.find(activity => activity.key === 'preflight');
    assert.deepEqual(preflight.budget, budget, `${id} 执行预算`);
    assert.deepEqual(preflight.acceptance.document.budget, budget, `${id} 验收预算`);
  }
});

test('共享预检的冻结只读工具向开工Checker提供公司账号原字段', () => {
  const platform = 'rows.runtime_config.platform_accounts.platform';
  const profileField = 'rows.runtime_config.platform_accounts.profile';
  const expectedDescription = FACT_TOOL_DESCRIPTION.replace(profileField, `${platform}、${profileField}`);
  const accountProjection = [
    platform,
    profileField,
    'rows.runtime_config.platform_accounts.device_serial',
    'rows.runtime_config.platform_accounts.douyin_id',
    'rows.runtime_config.platform_accounts.enabled',
    'rows.runtime_config.platform_accounts.verification_status',
  ];
  for (const id of ['101', '102', '101-lightweight', '101-single-check']) {
    const file = resolve(root, `services/phone-adb-controller/leadgen-foundation/profiles/${id}.json`);
    const { profile } = JSON.parse(readFileSync(file, 'utf8'));
    const { description } = profile.skill_runtime.activities.preflight.checker.evidence.provider;
    for (const field of accountProjection) {
      assert.ok(description.includes(field), `${id} 冻结的 Checker 工具说明缺少 ${field}`);
    }
    assert.ok(Buffer.byteLength(description) <= 4_096, `${id} 的工具说明超过传输字节上限`);
    assert.equal(description, expectedDescription, `${id} 的冻结说明与现有只读提供器不一致`);
  }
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
  const lock = cleanup.postconditions.find(condition => condition.probe === 'cl_lock_released');
  assert.match(lock.asserts, /只释放本轮实际持有且已安全停稳/);
  assert.match(lock.asserts, /phone_release、video_release.*独立资源读回核验/);
  assert.match(lock.asserts, /保留 prepared、已发或 unknown/);
  assert.match(lock.asserts, /无认领调用且独立行状态无本轮处理租约，业务 claim 释放不适用；设备仍须核本轮归属/);
  assert.match(cleanup.failure.needs_human.cases.join(' '), /独立可读的工件.*旧 finalize 脚本/);
});

test('104 订单生命周期与发送结果由完整合同规定', () => {
  const doc = parse(readFileSync(resolve(root, 'product-map/contracts/douyin_lead_outreach.yaml'), 'utf8'));
  const activity = Object.fromEntries(doc.activities.filter(a => a.key).map(a => [a.key, a]));
  assert.ok(!activity.preflight.outputs.some(output => output.type === 'OutreachOrder'));
  assert.equal(activity.preflight.version, '5.3.6');
  assert.equal(activity.preflight.compatibility, 'breaking');
  assert.ok(activity.send_dm.inputs.some(input => input.type === 'OutreachOrder'));
  assert.equal(activity.send_dm.outputs.find(output => output.type === 'OutreachOrder').effect, 'update');
  assert.equal(activity.send_dm.version, '6.2.1');
  assert.ok(!activity.send_dm.required_host_tools.includes('dm_phone_step'));
  assert.match(activity.send_dm.postconditions.find(condition => condition.probe === 'out_delivery_result_verified').asserts,
    /send_bounds .*sender、baseline、draft、recipient、returned 五份原生证据/);
  assert.ok(activity.send_dm.preconditions.some(condition => /无明确支持原生证据参数.*不点击发送/.test(condition)));
  assert.ok(activity.send_dm.required_host_tools.includes('dm_commit_once'));
  assert.ok(!activity.send_dm.required_host_tools.includes('outward_send_once'));
  assert.equal(activity.send_dm.compatibility, 'breaking');
  assert.equal(activity.write_back.outputs.find(output => output.type === 'OutreachOrder').effect, 'update');
  assert.equal(activity.write_back.version, '4.1.5');
  assert.equal(activity.write_back.compatibility, 'breaking');
  assert.ok(activity.send_dm.postconditions.some(condition => condition.probe === 'out_delivery_result_verified'));
  assert.ok(activity.send_dm.postconditions.some(condition => condition.probe === 'out_order_scope_verified'));
  assert.ok(!activity.send_dm.known_gaps?.some(gap => gap.gap.includes('硬性 Activity probe')));
});
test('历史独立探针：104 send_dm 缺冻结精确订单范围结果时封闭', async () => {
  const {doc,errors}=loadChecks(resolve(root,'services/phone-adb-controller/checks/douyin-lead-outreach.yaml'),resolve(root,'services/phone-adb-controller/checks/schema.json'));
  assert.deepEqual(errors,[]);
  const check=async metrics => {
    const result=await runProbes({doc,stage:'send_dm',params:{metrics},deps:{now:()=> '2026-10-31T00:00:00Z'}});
    return result.probes.find(probe=>probe.key==='out_order_scope_verified');
  };
  assert.equal((await check({commander_verified:1,messages_sent_while_paused:0,delivery_result_verified:1}))?.pass,null);
  assert.equal((await check({commander_verified:1,messages_sent_while_paused:0,delivery_result_verified:1,order_selection_verified:0}))?.pass,false);
  assert.equal((await check({commander_verified:1,messages_sent_while_paused:0,delivery_result_verified:1,order_selection_verified:1}))?.pass,true);
});

test('历史独立探针：104 send_dm 原生发送结果缺失或为零时封闭', async () => {
  const { doc, errors } = loadChecks(
    resolve(root, 'services/phone-adb-controller/checks/douyin-lead-outreach.yaml'),
    resolve(root, 'services/phone-adb-controller/checks/schema.json'),
  );
  assert.deepEqual(errors, []);
  const check = async metrics => {
    const result = await runProbes({ doc, stage: 'send_dm', params: { metrics }, deps: { now: () => '2026-10-31T00:00:00Z' } });
    return result.probes.find(probe => probe.key === 'out_delivery_result_verified');
  };
  assert.equal((await check({ commander_verified: 1, messages_sent_while_paused: 0 }))?.pass, null);
  assert.equal((await check({ commander_verified: 1, messages_sent_while_paused: 0, delivery_result_verified: 0 }))?.pass, false);
  assert.equal((await check({ commander_verified: 1, messages_sent_while_paused: 0, delivery_result_verified: 1 }))?.pass, true);
});

test('103 评分与线索交付分段验收', () => {
  const doc = parse(readFileSync(resolve(root, 'product-map/contracts/douyin_comment_scoring.yaml'), 'utf8'));
  const scoring = doc.activities.find(activity => activity.key === 'scoring');
  const markLeads = doc.activities.find(activity => activity.key === 'mark_leads');
  const score = scoring.postconditions.find(condition => condition.probe === 'scores_readback').asserts;
  assert.match(score, /独立 PG 读回.*record_update.*同 Task\/run\/Activity\/动作/);
  assert.match(score, /只作一次业务判断.*不创建 Lead\/outbox/);
  const marking = markLeads.postconditions.find(condition => condition.probe === 'pool_advanced').asserts;
  assert.match(marking, /Lead实际落地后才推进评论.*不相关对象不得有Lead\/outbox/);
});

test('102 判定和采集按本轮资源、实际登录与原生视频身份证明验收', () => {
  const doc = parse(readFileSync(resolve(root, 'product-map/contracts/douyin_video_processing.yaml'), 'utf8'));
  const activities = Object.fromEntries(doc.activities.map(activity => [activity.key, activity]));
  for (const key of ['qualification', 'collection']) {
    const preconditions = activities[key].preconditions.join(' ');
    assert.match(preconditions, /本人页原件/);
    assert.match(preconditions, /resource_identity_ref/);
    assert.match(preconditions, /phone_lease/);
    assert.match(preconditions, /规范链接/);
    assert.doesNotMatch(preconditions, /host\.receipts|checker-input\/identity\.json|phone\/account-current/);
  }
  const qualification = activities.qualification.postconditions.find(c => c.probe === 'qual_reason_present').asserts;
  assert.match(qualification, /唯一 record_update 成功原回执及独立 PG 读回.*同一原生视频身份/);
  assert.match(qualification, /实际授权捕获路径.*真实 PTS.*asr\.receipt.*保持 unknown/);
  assert.doesNotMatch(qualification, /qualify-prepare|qualify-submit|receipts\//);
  const collection = activities.collection.postconditions.find(c => c.probe === 'coll_video_binding_consistent').asserts;
  assert.match(collection, /原生页面与登记工具序列.*已验收的资格视频身份.*连续性未证须重新取得原生身份/);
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

test('101 工具说明使用本次冻结关键词和筛选', () => {
  const file = resolve(root, 'services/phone-adb-controller/leadgen-foundation/sources/101.json');
  const { source } = JSON.parse(readFileSync(file, 'utf8')).files['TOOLS.txt'];
  assert.match(source, /context\.keyword/);
  assert.match(source, /context\.search_filters/);
  assert.doesNotMatch(source, /本轮来源：.*已启用关键词/);
  assert.doesNotMatch(source, /search-time-layer one_week EID most_liked/);
});

test('四条获客流程的模型验收允许读取证据所需的五分钟', () => {
  for (const workflow of ['101', '102', '103', '104']) {
    const file = resolve(root, `services/phone-adb-controller/leadgen-foundation/profiles/${workflow}.json`);
    const { profile } = JSON.parse(readFileSync(file, 'utf8'));
    const tooShort = Object.entries(profile.skill_runtime.activities)
      .filter(([, activity]) => !(activity.checker?.timeout_ms >= 300_000))
      .map(([activityKey]) => activityKey);
    assert.deepEqual(tooShort, [], `Workflow ${workflow} 的 Checker 存在低于五分钟的上限`);
  }
});

test('四条获客流程每个 Activity 的完工条款均接入单份证据报告', () => {
  const missing = [];
  for (const workflow of ['101', '102', '103', '104']) {
    const file = resolve(root, `services/phone-adb-controller/leadgen-foundation/profiles/${workflow}.json`);
    const { contract } = JSON.parse(readFileSync(file, 'utf8'));
    for (const { key, acceptance } of contract.activities) {
      const report = acceptance.document.delivery?.report;
      const expected = acceptance.criteria.filter(({ phase }) => phase === 'end').map(({ id }) => id).sort();
      const evidence = new Set([...Object.keys(report?.files ?? {}), ...Object.keys(report?.facts ?? {})]);
      const actual = Object.keys(report?.criteria ?? {}).sort();
      const complete = actual.length === expected.length && expected.every((id, index) =>
        id === actual[index] && report.criteria[id].length > 0 && report.criteria[id].every(label => evidence.has(label)));
      if (!complete) missing.push(`${workflow}.${key}`);
    }
  }
  assert.deepEqual(missing, []);
});
