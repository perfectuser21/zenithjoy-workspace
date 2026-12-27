import * as stagingTask from '../staging-task.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { affected, criterion, inspect, replay, reserve, validateBindings } from '../../pstack-delivery.mjs';
import { REPO, releaseContract } from '../acceptance-record.mjs';

const sha = 'f'.repeat(40);
const mergeCriterion = '同 HEAD 原生 CI、独立验证、按保护合并后读回 main 和原单交接';
const acceptance = ['回放', '门禁', mergeCriterion];
const taskWith = ship_candidate => ({ result: { coding_pathway_selection: { acceptance }, ship_candidate } });
const digest = 'a'.repeat(64);

test('#2932 三项已绑定的文字结论均可定位，独立报告不能代替它们', () => {
  const facts = {
    dod_evidence: { 回放: digest, 门禁: 'b'.repeat(64), [mergeCriterion]: 'c'.repeat(64) },
    evidence: [
      { sha256: digest, result: '回放三个真实 PR 和 main 合并差异' },
      { sha256: 'b'.repeat(64), result: '七个门禁测试文件全部通过' },
      { sha256: 'c'.repeat(64), result: '已核实同 HEAD 保护检查、独立验收和 main 合并提交' },
      { sha256: 'd'.repeat(64), result: 'PASS', verifier: 'reviewer', head_sha: sha, base_sha: 'b'.repeat(40) },
    ],
  };
  const original = structuredClone(facts);
  assert.throws(() => validateBindings(taskWith(), facts, sha, 'c'.repeat(40)), error => {
    for (const index of [1, 2, 3]) assert.match(error.message, new RegExp('result 非标准 ' + index));
    return true;
  });
  assert.deepEqual(facts, original);
});

test('候选允许待验，追加时逐条核对同 HEAD 的既有绑定和同摘要结果', () => {
  const saved = { head_sha: sha, dod_evidence: { 回放: digest }, evidence: [{ sha256: digest, result: 'PASS' }] };
  validateBindings(taskWith(), saved, sha);
  const task = taskWith(saved);
  validateBindings(task, { dod_evidence: { 门禁: 'b'.repeat(64) },
    evidence: [{ sha256: 'b'.repeat(64), result: 'PASS+NOTES' }] }, sha);
  assert.throws(() => validateBindings(task, { dod_evidence: { 门禁: 'b'.repeat(64) }, evidence: [] }, sha), /缺验收项绑定证据 2/);
  assert.throws(() => validateBindings(task, { dod_evidence: { 回放: 'b'.repeat(64) },
    evidence: [{ sha256: 'b'.repeat(64), result: 'PASS' }] }, sha), /绑定冲突 1/);
  for (const [extra, reason] of [
    [{ result: ' error ' }, /证据失败 1/],
    [{ result: '通过' }, /result 非标准 1/],
    [{ result: 'PASS', head_sha: 'b'.repeat(40) }, /HEAD 不符 1/],
  ]) {
    assert.throws(() => validateBindings(task, { dod_evidence: {}, evidence: [{ sha256: digest, ...extra }] }, sha), reason);
  }
});

test('仅合并后对应验收项可用唯一、同版本且门禁齐全的 MERGED 回执', () => {
  const merge = 'c'.repeat(40);
  const receipt = { sha256: digest, result: 'MERGED ' + merge + '，14/14' };
  const facts = { dod_evidence: { [mergeCriterion]: digest }, evidence: [receipt] };
  const check = (value, version) => validateBindings(taskWith(), value, sha, version);
  check(facts, merge);
  assert.throws(() => check(facts), /result 非标准 3/);
  assert.throws(() => check(facts, sha), /result 非标准 3/);
  assert.throws(() => check({ ...facts, dod_evidence: { 门禁: digest } }, merge), /result 非标准 2/);
  const duplicate = { ...facts, evidence: [receipt, { ...receipt, command: 'other' }] };
  assert.throws(() => check(duplicate, merge), /result 非标准 3/);
  const saved = { head_sha: sha, dod_evidence: { 回放: 'b'.repeat(64) }, evidence: [{ sha256: 'b'.repeat(64), result: 'PASS' }] };
  assert.throws(() => validateBindings(taskWith(saved), duplicate, sha, merge), /result 非标准 3/);
  validateBindings(taskWith({ ...facts, head_sha: sha }), facts, sha, merge);
  assert.throws(() => check({ ...facts, evidence: [{ ...receipt, result: 'MERGED ' + merge + '，13/14' }] }, merge), /result 非标准 3/);
});

test('文档、CI、测试不要求部署；混合改动覆盖所有目标', () => {
  assert.deepEqual(affected(['docs/a.md', 'scripts/ci/build.mjs', '.github/workflows/deploy-dashboard-staging.yml',
    'apps/api/README.md', 'services/phone-adb-controller/__tests__/fixture.mjs', 'apps/dashboard/ui.test.ts']), []);
  assert.deepEqual(affected(['apps/dashboard/ui.ts', 'apps/api/src/user.ts', 'services/phone-adb-controller/a.mjs']), ['phone', 'api', 'dashboard']);
  for (const path of ['skills/example/SKILL.md', 'commander/AGENTS.md', 'commander/skills/workflow-commander/SKILL.md',
    'config/native-phone-reviews/cloud-phone-test-sdk31.md']) {
    assert.deepEqual(affected(['services/phone-adb-controller/' + path]), ['phone'], path);
  }
  assert.deepEqual(affected(['services/phone-adb-controller/README.md', 'services/phone-adb-controller/runtime/README.md']), []);
  assert.deepEqual(affected(['.skills-source.json', 'scripts/deploy/hk-dashboard-staging.sh']), ['phone', 'dashboard']);
});

test('Pilot 不能用本地成功声明、缺证或非对应 release 结单', async () => {
  const request = async () => ({ release: { id: 'other' } });
  for (const refs of [{}, { status: 'PASS' }, { release_ids: { 'xian-m4': 'a'.repeat(36) } }]) {
    const report = await inspect(sha, ['phone'], refs, request);
    assert.deepEqual(report.pending, ['phone']);
    assert.equal(report.targets.phone.stage, 'merged');
  }
});

test('预发与验收必须都通过并与同一次部署绑定', async () => {
  const backend = { target: 'api', sha, run_id: 11, run_attempt: 1 };
  const dashboard = { target: 'dashboard', sha, run_id: 12, run_attempt: 2 };
  const names = ['api', 'dashboard'];
  const contract = releaseContract(names);
  const detail = {
    release_targets: names, source_repo: REPO, environment: 'staging', spec_sha: contract.spec_sha,
    backend_sha: sha, backend_sha_src2: sha, frontend_sha: sha, frontend_sha_src2: sha, gate_verdict: '绿',
    version_sources: { backend, frontends: [{ target: 'dashboard', deployment: dashboard }] },
  };
  const record = {
    run: { id: 'fixture', run_key: 'example', gp_id: 'fixture', status: 'adjudicated', detail },
    checks: contract.checks.map(check => ({ ...check, run_id: 'fixture', result: '通过', note: 'test' })),
  };
  const staging = { api: async () => ({ ...backend }), dashboard: async () => ({ api: backend, dashboard }) };
  const check = () => inspect(sha, names, { api: 'example', dashboard: 'example' }, async path => {
    assert.equal(path, '/api/brain/acceptance/runs/example');
    return record;
  }, staging);
  assert.deepEqual((await check()).pending, []);
  detail.frontend_sha = 'e'.repeat(40);
  assert.deepEqual((await check()).pending, ['dashboard']);
  detail.frontend_sha = sha;
  staging.api = async () => ({ ...backend, run_attempt: 2 });
  assert.deepEqual((await check()).pending, ['api']);
  record.checks[0].result = '失败';
  assert.deepEqual((await check()).pending, names);
  staging.dashboard = async () => { throw Error('部署未通过'); };
  assert.equal((await check()).targets.dashboard.stage, 'merged');
});

test('保留原单后验项，拒绝在候选或补证中直接声明通过', () => {
  const acceptance = [];
  const task = { result: { coding_pathway_selection: { acceptance } } };
  assert.equal(reserve(task, [], {}, 'candidate'), false);
  assert.throws(() => reserve(task, ['phone'], {}, 'candidate'), /缺冻结/);
  acceptance.push(criterion);
  assert.equal(reserve(task, ['phone'], {}, 'candidate'), true);
  const early = { dod_evidence: { [criterion]: sha } };
  for (const mode of ['candidate', 'terminal']) {
    assert.throws(() => reserve(task, ['phone'], early, mode), /自行绑定/);
  }
  task.result.ship_candidate = early;
  assert.throws(() => reserve(task, ['phone'], {}, 'candidate'), /提前绑定/);
});

test('历史工件不替代正式验收，预发前移后仍分别报告缺键与路由不可用', async () => {
  const calls = [];
  const options = {
    fetchImpl: async () => Response.json({ sha: 'a'.repeat(40) }),
    request: async path => {
      calls.push(path);
      throw Error('Brain 端点不可用 (HTTP 404)');
    },
    discover: async () => ({ artifact_id: 123, checks: { login: true } }),
  };
  for (const refs of [{}, { api: 'original' }]) {
    const report = await replay(sha, ['api'], refs, options);
    const { api } = report.targets;
    assert.deepEqual(report.pending, ['api']);
    assert.equal(api.stage, 'merged');
    assert.equal(api.history.artifact_id, 123);
    assert.equal(api.live.sha, 'a'.repeat(40));
    assert.equal(api.formal.verified, false);
    assert.equal(api.formal.run_key, refs.api ? 'provided' : 'missing');
    assert.match(api.formal.reason, /端点不可用/);
  }
  assert.deepEqual(calls, ['/api/brain/acceptance/runs/_replay_route_probe', '/api/brain/acceptance/runs/original']);
});

test('缺少历史工件或验收原件时不伪造检查，不将缺键报告为路由失效', async () => {
  const report = await replay(sha, ['dashboard'], { dashboard: '../bad' }, {
    fetchImpl: async () => new Response(null, { status: 503 }),
    request: async path => {
      assert.equal(path, '/api/brain/acceptance/runs/_replay_route_probe');
      throw Error('Brain HTTP 404');
    },
    discover: async () => { throw Error('缺可信业务工件'); },
  });
  const { dashboard } = report.targets;
  assert.deepEqual(report.pending, ['dashboard']);
  assert.deepEqual(dashboard.history, { pending: '缺可信业务工件' });
  assert.equal(dashboard.formal.run_key, 'invalid');
  assert.equal(dashboard.formal.reason, 'Brain HTTP 404');
  assert.equal(dashboard.formal.original, 'not_requested');
});

const owner = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const reviewer = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const legacyMarker = names => 'workspace-staging-tasks/v1 ' + releaseContract(names).spec_sha;
function setup(names) {
  const task = {
    id: owner, tenant_id: 'default', claimed_by: 'dev', payload: { branch: 'cp-example' },
    result: {
      coding_pathway_selection: { acceptance: [criterion], intent: '验证预发\n' + legacyMarker(names), actor: 'dev' },
      ship_candidate: { task_id: owner, repo: REPO, actor: 'dev', pr_number: 42, head_sha: 'c'.repeat(40) },
    },
  };
  const child = { id: reviewer, parent_task_id: owner, tenant_id: 'default',
    claimed_by: 'verifier', status: 'completed', result: { verdict: 'PASS', independent_e2e: { verdict: 'PASS' } } };
  const pr = { number: 42, headRefOid: task.result.ship_candidate.head_sha, state: 'MERGED', isCrossRepository: false,
    headRefName: task.payload.branch, baseRefName: 'main', mergeCommit: { oid: sha } };
  const refs = { staging_task_id: owner, staging_acceptance_task_ids: { api: reviewer, dashboard: reviewer }, api: 'legacy' };
  const request = async path => {
    if (path === '/api/brain/tasks/' + owner) return task;
    assert.equal(path, '/api/brain/tasks/' + reviewer);
    return child;
  };
  const api = { target: 'api', sha, run_id: 11, run_attempt: 2 };
  const dashboard = { target: 'dashboard', sha, run_id: 12, run_attempt: 3 };
  const record = { staging: structuredClone({ api, dashboard }), artifact_id: 34, digest: 'sha256:' + 'c'.repeat(64) };
  const discover = async () => record;
  const staging = { api: async () => api, dashboard: async () => ({ api, dashboard }) };
  const check = () => inspect(sha, names, refs, request, staging, process.cwd(), { task, discover });
  return { task, child, refs, request, pr, check, record, discover };
}

test('历史预发合同只允许诊断，不能登记候选、补证或结单', () => {
  const { task } = setup(['api']);
  assert.equal(Object.hasOwn(stagingTask, 'taskContract'), false);
  assert.ok(reserve(task, ['api'], null, 'replay'));
  for (const mode of ['candidate', 'terminal']) {
    for (const names of [['api'], ['phone', 'api'], [], ['phone']]) {
      assert.throws(() => reserve(task, names, null, mode), /replay/);
    }
  }
  assert.throws(() => reserve(task, ['dashboard'], null, 'terminal'), /冻结预发合同/);
  const facts = { dod_evidence: { [criterion]: sha } };
  assert.throws(() => reserve(task, ['api'], facts, 'terminal'), /自行绑定/);
  task.result.coding_pathway_selection.intent += '\n' + legacyMarker(['api']);
  assert.throws(() => reserve(task, ['api'], null, 'candidate'), /冻结预发合同/);
});

test('自动检查全绿与自填独立报告不能补足缺格或未覆盖的业务', async () => {
  const names = ['api', 'dashboard'];
  const { task, child, check, record, refs } = setup(names);
  const { checks } = releaseContract(names);
  record.checks = { login: true, draft_write: true, independent_readback: true, safe_retry_and_cleanup: true,
    anonymous_denied: true, stale_version_rejected: true, outreach_settings_read: true, source_sync_state_read: true,
    topic_pacing_read: true, company_profile_navigation: true, cleanup_readback: true };
  const candidate = task.result.ship_candidate;
  for (const rows of [checks.slice(1), checks]) {
    const report = { verifier: reviewer, result: 'PASS', head_sha: candidate.head_sha, base_sha: 'a'.repeat(40),
      digest: record.digest, artifact_id: record.artifact_id, uncovered: ['跨租户写入'],
      checks: rows.map(row => ({ ...row, result: '通过', note: 'PASS' })) };
    refs.report = child.result.report = report;
    candidate.evidence = [report];
    const result = await check();
    assert.deepEqual(result.pending, names);
    for (const target of names) {
      assert.deepEqual(result.targets[target].formal.missing_checks, releaseContract([target]).checks);
    }
  }
});

test('同一业务工件仍缺独立逐格裁定，完成任务及自报 PASS 无效', async () => {
  const names = ['api', 'dashboard'];
  const { child, check, record, refs } = setup(names);
  const result = await check();
  assert.deepEqual(result.pending, names);
  for (const target of names) {
    const e = result.targets[target];
    assert.equal(e.history.artifact_id, record.artifact_id);
    assert.equal(e.formal.verified, false);
    assert.equal(e.formal.spec_sha, releaseContract(names).spec_sha);
    assert.deepEqual(e.formal.missing_checks, releaseContract([target]).checks);
    assert.match(e.pending, /缺可信签发者/);
  }
  record.staging.api.run_attempt++;
  for (const e of Object.values((await check()).targets)) assert.match(e.pending, /业务工件/);
  record.staging.api.run_attempt--;
  record.staging.dashboard.sha = 'a'.repeat(40);
  assert.match((await check()).targets.dashboard.pending, /业务工件/);
  child.tenant_id = 'other';
  assert.match((await check()).targets.api.pending, /租户/);
  child.tenant_id = 'default';
  child.claimed_by = 'dev';
  assert.match((await check()).targets.api.pending, /不独立/);
  child.parent_task_id = reviewer;
  assert.match((await check()).targets.api.pending, /不属于/);
  refs.staging_acceptance_task_ids.api = owner;
  assert.match((await check()).targets.api.pending, /相同/);
  refs.staging_acceptance_task_ids.api = { verdict: 'PASS' };
  assert.match((await check()).targets.api.pending, /UUID/);
});

test('按原单回放只查任务，拒绝错版或给未选择该合同的任务回放', async () => {
  const { task, refs, request, pr, discover } = setup(['api']);
  const check = () => replay(sha, ['api'], refs, { request, discover, prReader: () => pr,
    fetchImpl: async () => new Response(null, { status: 503 }) });
  const report = await check();
  assert.deepEqual(report.pending, ['api']);
  assert.equal(report.targets.api.formal.acceptance_task_id, reviewer);
  assert.equal(report.targets.api.history.artifact_id, 34);
  pr.mergeCommit.oid = 'd'.repeat(40);
  await assert.rejects(check, /合并版本/);
  task.result.coding_pathway_selection.intent = '旧任务';
  await assert.rejects(check, /原单未选择/);
});

test('历史合同不允许缺原单回退旧路由，不允许提前绑定部署验收', async () => {
  const { task, refs, request } = setup(['api']);
  delete refs.staging_task_id;
  await assert.rejects(replay(sha, ['api'], refs, { request }), /UUID/);
  task.result.ship_candidate.dod_evidence = { [criterion]: 'a'.repeat(64) };
  assert.throws(() => reserve(task, ['api'], null, 'terminal'), /提前绑定/);
  task.result.coding_pathway_selection.acceptance = [];
  assert.throws(() => reserve(task, ['api'], null, 'candidate'), /缺冻结部署/);
});
