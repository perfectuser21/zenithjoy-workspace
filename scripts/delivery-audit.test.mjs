import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { audit } from './delivery-audit.mjs';

const script = fileURLToPath(new URL('./delivery-audit.mjs', import.meta.url));
const task = '12345678-1111-2222-3333-444444444444';
const repo = 'perfectuser21/zenithjoy-workspace';
const run = { id: 55, run_attempt: 3, head_sha: 'a'.repeat(40), status: 'completed', conclusion: 'success' };
const cli = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });

test('子集保留未运行项，缺证与参数错误给出不同退出码', () => {
  const help = cli('--help');
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--task UUID/);
  assert.equal(cli('--task', 'invalid', '--task', task).status, 2);
  const out = cli('--only', 'A', '--json');
  assert.equal(out.status, 1);
  assert.deepEqual(JSON.parse(out.stdout).checks.map(r => r.status), ['缺证', ...Array(4).fill('未运行')]);
  const bad = cli('--task', 'private-secret');
  assert.equal(bad.status, 2);
  assert.doesNotMatch(bad.stderr, /private-secret/);
  assert.equal(cli('--concurrency', '0').status, 2);
});

test('查询并行且最多两项，异常隔离、去重、脱敏', async () => {
  let running = 0, peak = 0;
  const query = async () => {
    peak = Math.max(++running, peak);
    await delay(10);
    running--;
    throw Error('secret');
  };
  const report = await audit(['--task', task, '--concurrency', '2'], () => ({ gh: query, brain: query, history: query }));
  assert.equal(peak, 2);
  assert.ok(report.issues.some(i => i.ids.join() === 'A,B,C,D'));
  assert.ok(report.issues.some(i => i.ids.join() === 'E' && i.reason.includes('phone-account-patrol')));
  assert.doesNotMatch(JSON.stringify(report), /secret/);
});

test('超时释放槽位，下一项仍保留已知失败', async () => {
  const report = await audit(['--only', 'A,D', '--task', task, '--concurrency', '1', '--timeout-ms', '40'], signal => ({
    brain: () => delay(5000, null, { signal }),
    gh: async () => ({ workflows: [{ path: '.github/workflows/deploy-staff-hub-staging.yml', state: 'active' }] }),
    run: async () => 'HEAD:apps/api/src/routes/knowledge.ts',
  }));
  assert.equal(report.issues[0].reason, '查询超时');
  assert.equal(report.checks[3].status, '失败');
});

test('多单共享并发上限，去重、隔离故障并只执行一轮 B-E', async () => {
  const tasks = ['a','b','c'].map(letter => letter + task.slice(1));
  const seen = [];
  let active = 0, peak = 0, shared = 0;
  const extra = tasks[0].toUpperCase();
  const sharedQuery = async () => { shared++; throw Error(); };
  const { checks, issues } = await audit(['--concurrency', '2', ...[...tasks, extra].flatMap(id => ['--task', id])],
    () => ({
      gh: sharedQuery, history: sharedQuery,
      brain: async path => {
        seen.push(path);
        peak = Math.max(peak, ++active);
        await delay(10);
        active--;
        if (path.endsWith(tasks[1])) throw Error('secret');
        return { id: path.split('/').at(-1), status: 'failed' };
      },
    }));
  assert.equal(peak, 2);
  assert.equal(shared, 9);
  assert.deepEqual(seen, tasks.map(id => 'tasks/' + id));
  assert.deepEqual(checks.map(row => row.task ?? row.id), [...tasks, 'B', 'C', 'D', 'E']);
  assert.deepEqual(checks.slice(0, 3).map(row => row.status), ['失败', '缺证', '失败']);
  assert.ok(issues.some(i => i.ids.includes('A/' + tasks[1])));
});

test('相同标题需核对工作流来源、工件、部署 SHA、运行号和尝试，不能替代业务原件', async () => {
  const repository = { full_name: repo };
  const workflow = (name, id) => ({ ...run, id, repository, head_repository: repository,
    path: '.github/workflows/' + name + '.yml', head_branch: 'main', event: 'push' });
  const verify = (id, source) => ({ ...workflow('staging-business-verification', id), run_attempt: 1,
    event: 'workflow_run', display_title: 'Staging ' + source + '/3', head_sha: 'b'.repeat(40) });
  const api = verify(71, 55);
  const dashboard = verify(72, 56);
  const stage = { sha: run.head_sha, run_id: 55, run_attempt: 3 };
  const apiChecks = { anonymous_denied: true, login: true, outreach_settings_read: true, source_sync_state_read: true,
    topic_pacing_read: true, draft_write: true, independent_readback: true, stale_version_rejected: true, safe_retry_and_cleanup: true };
  const dashboardChecks = { login: true, company_profile_navigation: true, draft_write: true,
    independent_readback: true, cleanup_readback: true };
  let downloads = 0;
  const check = async (source = {}, observed = {}, item = {}, checks = undefined) => {
    const report = await audit(['--only', 'C,E', '--concurrency', '1'], () => ({
      history: async name => name === 'staging-business-verification' ? [{ ...api, ...source }, dashboard] :
        [workflow(name, name === 'deploy-staging-hk' ? 55 : 56)],
      gh: async path => {
        const id = Number(path.split('/')[2]);
        if (path.includes('/jobs?')) return deployedJobs(id);
        return { total_count: 1, artifacts: [{ id, expired: false, workflow_run: { id, head_sha: api.head_sha },
          name: (id === 71 ? 'hz-api' : 'dashboard') + '-verification-' + id + '-1', ...item }] };
      },
      artifact: async ({ id }) => {
        if (++downloads === 1) throw Object.assign(Error(), { status: 502 });
        return id === 71 ? { schema: 1, checks: checks ?? apiChecks, target: 'api', staging: { api: { ...stage, ...observed } } } :
          { schema: 1, checks: dashboardChecks, target: 'dashboard', staging: { dashboard: { ...stage, run_id: 56 } } };
      },
    }));
    assert.equal(report.checks[4].status, '缺证');
    return report.checks[2].status;
  };
  assert.equal(await check(), '通过');
  assert.equal(downloads, 3);
  assert.equal(await check({}, {}, {}, { login: true }), '缺证');
  assert.equal(await check({}, {}, {}, { ...apiChecks, draft_write: false }), '缺证');
  for (const source of [{ display_title: 'Staging 55/2' }, { head_repository: { full_name: 'other/repo' } },
    { path: '.github/workflows/other.yml' }, { event: 'push' }, { run_attempt: 2 }]) {
    assert.equal(await check(source), '缺证');
  }
  for (const observed of [{ sha: api.head_sha }, { run_id: 56 }, { run_attempt: 2 }]) {
    assert.equal(await check({}, observed), '缺证');
  }
  assert.equal(await check({}, {}, { expired: true }), '缺证');
  assert.equal(await check({}, {}, { workflow_run: { id: 71, head_sha: run.head_sha } }), '缺证');
});

test('历史持续失败不能被最近一次成功遮挡', async () => {
  const report = await audit(['--only', 'E'], () => ({
    history: async () => [run, ...[1,2].map(id => ({ ...run, id, conclusion: 'failure' }))],
  }));
  assert.equal(report.checks[4].status, '失败');
  assert.match(report.issues[0].reason, /1,2/);
});

const gateNames = ['L1 Process', 'L2 Consistency', 'L3 Code', 'L4 E2E', 'L4 Runtime', 'Integration',
  'Core Regression', 'Android CI', 'Line02 Lead', 'Orphan E2E', 'Smoke Glob', 'WeChat CS']
  .map(name => name + ' Gate Passed').concat('Skill source ownership', 'Smoke Glob Runner');

test('CI 区分工作流缺证原因，成功工作流中条件跳过的作业不算跳过整次运行', async () => {
  const sample = { ...run, workflow_id: 12, event: 'pull_request', jobs: [{ conclusion: 'skipped' }],
    run_started_at: '2026-12-01T01:02:03Z', updated_at: '2026-12-01T01:02:11Z' };
  const check = rows => audit(['--only', 'B'], () => ({
    gh: async path => path.endsWith('protection') ? { required_status_checks: { contexts: gateNames } } :
      { workflow_runs: [sample, ...rows.map((row, i) => ({ ...sample, id: 61 + i, workflow_id: 21 + i, ...row }))] },
  }));
  assert.equal((await check([])).checks[1].status, '通过');
  const report = await check([
    { conclusion: 'cancelled' }, { conclusion: 'skipped' }, { status: 'in_progress', conclusion: null },
    { status: 'private-status' }, { conclusion: 'private-result' }, { updated_at: 'private-date' },
  ]);
  assert.equal(report.checks[1].status, '缺证');
  assert.deepEqual(report.issues.map(i => i.reason), [
    'PR 工作流运行 61 已取消', 'PR 工作流运行 62 已跳过', 'PR 工作流运行 63 进行中',
    'PR 工作流运行 64 状态未知', 'PR 工作流运行 65 结果未知或不可用', 'PR 工作流运行 66 耗时无效',
  ]);
  assert.doesNotMatch(JSON.stringify(report), /private-/);
});

test('CI 按工作流和提交查重，报告运行窗口与失败编号', async () => {
  const sample = { ...run, workflow_id: 12, event: 'pull_request',
    run_started_at: '2026-12-01T01:02:03Z', updated_at: '2026-12-01T01:02:11Z' };
  const report = await audit(['--only', 'B'], () => ({
    gh: async path => path.endsWith('protection') ? { required_status_checks: { contexts: [] } } :
      { workflow_runs: [sample, { ...sample, id: 56, conclusion: 'failure' }] },
  }));
  assert.match(report.checks[1].evidence.join(' '), /8秒/);
  assert.ok(report.issues.some(i => /重复.*55.*56/.test(i.reason)));
  assert.ok(report.issues.some(i => /异常运行 56/.test(i.reason)));
});

test('原生有头原单按同版独立报告和实际合并记录核对代码交付', async () => {
  const pr_url = 'https://github.com/' + repo + '/pull/7';
  const head_sha = run.head_sha;
  const report = { verifier: 'reviewer', path: '/report.md', command: 'node --test',
    head_sha, base_sha: 'b'.repeat(40), result: 'PASS+NOTES' };
  const payload = { repo: 'zenithjoy-workspace', branch: 'cp-one', base_sha: 'd'.repeat(40),
    work_kind: 'coding_mutation', headed_manual: 'true', routing_receipt_id: task };
  const result = { actor: 'owner', pr_url, head_sha, facts: ['复现并修复'], evidence: [report] };
  const record = { id: task, status: 'completed', claimed_by: null, task_type: 'dev',
    executor_kind: 'headed-session', payload, result };
  const pr = { number: 7, html_url: pr_url, merged: true, merge_commit_sha: 'c'.repeat(40),
    base: { ref: 'main', repo: { full_name: repo }, sha: report.base_sha },
    head: { ref: payload.branch, repo: { full_name: repo }, sha: head_sha } };
  const check = async (patch = {}, pull = {}) => (await audit(['--only', 'A', '--task', task], () => ({
    brain: async () => ({ ...record, ...patch }),
    gh: async path => path === 'pulls/7' ? { ...pr, ...pull } :
      path === 'git/commits/' + pr.merge_commit_sha ? { parents: [{ sha: report.base_sha }] } : null,
  }))).checks[0].status;
  assert.equal(await check(), '通过');
  const handoff = { task_id: task, verdict: 'PASS', not_done: [] };
  assert.equal(await check({ result: { ...result, handoff } }), '通过');
  for (const invalid of [null, {}, { ...handoff, task_id: 'other' }, { ...handoff, verdict: 'UNKNOWN' },
    { ...handoff, not_done: undefined }, { ...handoff, not_done: ['待验'] }]) {
    assert.equal(await check({ result: { ...result, handoff: invalid } }), '缺证');
  }
  assert.equal(await check({ result: { ...result, handoff: { ...handoff, verdict: 'FAIL' } } }), '失败');
  assert.equal(await check({ result: { ...result, handoff, ship_candidate: null } }), '缺证');
  assert.equal(await check({ claimed_by: 'owner', result: { ...result, coding_pathway_selection: { actor: 'owner' } } }), '通过');
  for (const patch of [{ status: 'in_progress' }, { claimed_by: 'other' }, { pr_url: 'other' },
    { executor_kind: 'bridge' }, { payload: { ...payload, director_request: true } },
    { payload: { ...payload, registered_coding: true } }, { payload: { ...payload, routing_receipt_id: null } }]) {
    assert.equal(await check(patch), '缺证');
  }
  for (const patch of [{ ship_candidate: null }, { ship_terminal: { pending_criteria: ['缺'] } },
    { coding_pathway_verification: {} }, { coding_pathway_selection: { actor: 'other' } },
    { facts: [] }, { facts: [' '] }, { evidence: [] }, { pr_url: pr_url + '?other' }]) {
    assert.equal(await check({ result: { ...result, ...patch } }), '缺证');
  }
  for (const patch of [{ verifier: ' owner ' }, { path: '' }, { command: ' ' },
    { base_sha: payload.base_sha }, { head_sha: report.base_sha }, { result: 'UNKNOWN' }]) {
    assert.equal(await check({ result: { ...result, evidence: [{ ...report, ...patch }] } }), '缺证');
  }
  for (const pull of [{ merged: false }, { head: { ...pr.head, ref: 'other' } },
    { head: { ...pr.head, repo: { full_name: 'fork' } } }, { base: { ...pr.base, ref: 'other' } }]) {
    assert.equal(await check({}, pull), '缺证');
  }
  assert.equal(await check({ result: { ...result, evidence: [report, { ...report, result: 'FAIL' }] } }), '失败');
});

test('原单交接必须与同一候选及空待验清单对应', async t => {
  const identity = { actor: 'owner', task_id: task, repo, pr_url: 'https://github.com/' + repo + '/pull/7', pr_number: 7, head_sha: run.head_sha };
  const result = {
    coding_pathway_selection: { actor: identity.actor, acceptance: ['验证'], source_revision: 'b'.repeat(40) },
    ship_candidate: { ...identity, branch: 'cp-one', evidence: [{ sha256: 'a'.repeat(64), result: 'PASS' }], dod_evidence: { 验证: 'a'.repeat(64) } },
    ship_terminal: { ...identity, pr_state: 'MERGED', merge_sha: 'c'.repeat(40), pending_criteria: [] },
    handoff: { task_id: task, verdict: 'PASS', not_done: [] },
  };
  const pr = { number: 7, html_url: identity.pr_url, merged_at: '2026-12-01T01:00:00Z', base: { sha: 'b'.repeat(40), ref: 'main', repo: { full_name: repo } },
    head: { ref: 'cp-one', repo: { full_name: repo }, sha: identity.head_sha }, merged: true, merge_commit_sha: 'c'.repeat(40) };
  const runs = gateNames.map(name => ({ name, app: { id: 15368 }, head_sha: identity.head_sha,
    conclusion: 'success', completed_at: '2026-12-01T00:59:00Z' }));
  const payload = { repo, branch: 'cp-one' };
  const path = 'commits/' + identity.head_sha + '/check-runs?per_page=100';
  const single = { total_count: runs.length, check_runs: runs };
  const pages = new Map([[path, single]]);
  const inspect = (changes = {}) => audit(['--only', 'A', '--task', task], () => ({
    brain: async () => ({ id: task, status: 'completed', payload, result }),
    gh: async url => url === 'pulls/7' ? { ...pr, ...changes } : pages.get(url),
  }));
  const check = async changes => (await inspect(changes)).checks[0].status;
  assert.equal(await check(), '通过');
  payload.repo = 'other/repo';
  assert.equal(await check(), '缺证');
  payload.repo = repo;
  const evidence = result.ship_candidate.evidence[0];
  for (const changes of [{ number: 8 }, { html_url: 'other' }, { merged: false }, { merge_commit_sha: run.head_sha },
    { head: { ...pr.head, sha: 'd'.repeat(40) } }, { base: { ...pr.base, ref: 'dev' } }]) {
    assert.equal(await check(changes), '缺证');
  }
  const criterion = '同 HEAD 原生 CI、独立验证、按保护合并后读回 main 和原单交接';
  const candidate = result.ship_candidate;
  candidate.dod_evidence[criterion] = evidence.sha256;
  candidate.dod_evidence['  '] = evidence.sha256;
  for (const invalid of [['  '], ['验证', '验证'], ['验证', ' 验证 ']]) {
    result.coding_pathway_selection.acceptance = invalid;
    assert.equal(await check(), '缺证');
  }
  result.coding_pathway_selection.acceptance = [criterion];
  const receipt = 'MERGED ' + pr.merge_commit_sha + '，14/14';
  evidence.result = receipt;
  assert.equal(await check(), '缺证');
  candidate.evidence.push({ sha256: 'e'.repeat(64), verifier: 'reviewer', result: 'PASS+NOTES',
    head_sha: identity.head_sha, base_sha: pr.base.sha });
  candidate.dod_evidence['独立验证'] = 'e'.repeat(64);
  result.coding_pathway_selection.acceptance.push('独立验证');
  assert.equal(await check(), '通过');
  await t.test('候选省略分支时仍须核对原单和 PR', async () => {
    delete candidate.branch;
    assert.equal(await check({ head: { ...pr.head, ref: 'other' } }), '缺证');
    assert.equal(await check(), '通过');
    for (const branch of ['other', '', null]) {
      candidate.branch = branch;
      assert.equal(await check(), '缺证');
    }
    candidate.branch = payload.branch;
  });
  await t.test('105 条检查须完整读取且跨页门禁唯一', async () => {
    const all = [...Array(91).fill({ name: 'other' }), ...runs].map((r, i) => ({ ...r, id: i + 1 }));
    const last = all.slice(100);
    pages.set(path, { total_count: 105, check_runs: all.slice(0, 100) });
    const next = path + '&page=2';
    for (const page of [
      { total_count: 104, check_runs: last },
      { total_count: 105, check_runs: last.slice(1) },
      { total_count: 105, check_runs: [{ ...last[0], id: 1 }, ...last.slice(1)] },
      { total_count: 105, check_runs: [{ ...last[0], conclusion: 'failure' }, ...last.slice(1)] },
    ]) {
      pages.set(next, page);
      assert.equal(await check(), '缺证');
    }
    pages.set(next, { total_count: 105, check_runs: last });
    assert.equal(await check(), '通过');
    all[0] = { ...last[0], id: 1 };
    pages.set(path, { total_count: 105, check_runs: all.slice(0, 100) });
    assert.equal(await check(), '缺证');
    pages.set(path, single);
  });
  candidate.actor = '';
  assert.equal(await check(), '缺证');
  candidate.actor = 'reviewer';
  assert.equal(await check(), '缺证');
  candidate.actor = identity.actor;
  runs[0].conclusion = 'failure';
  assert.equal(await check(), '缺证');
  evidence.result = 'PASS';
  assert.equal(await check(), '缺证');
  runs[0].conclusion = 'success';
  assert.equal(await check(), '通过');
  evidence.result = receipt;
  runs[0].head_sha = pr.base.sha;
  assert.equal(await check(), '缺证');
  runs[0].head_sha = identity.head_sha;
  assert.equal(await check({ merged: false }), '缺证');
  for (const invalid of [receipt + ' other', receipt.replace('14/14', '13/14'), receipt.replace(pr.merge_commit_sha, run.head_sha)]) {
    evidence.result = invalid;
    assert.equal(await check(), '缺证');
  }
  result.coding_pathway_selection.acceptance = ['验证'];
  evidence.result = receipt;
  assert.equal(await check(), '缺证');
  candidate.evidence.push({ ...evidence, head_sha: 'd'.repeat(40), result: 'PASS' });
  evidence.result = 'PASS';
  assert.equal(await check(), '缺证');
  assert.match((await inspect()).issues[0].reason, /HEAD 不符 1/);
  candidate.evidence.pop();
  evidence.result = '七个门禁测试文件全部通过';
  result.coding_pathway_selection.acceptance.push('未绑定');
  const report = await inspect();
  assert.equal(report.checks[0].status, '缺证');
  assert.match(report.issues[0].reason, /result 非标准 1/);
  assert.match(report.issues[1].reason, /缺验收项绑定证据 2/);
  result.coding_pathway_selection.acceptance.pop();
  evidence.result = ' FAIL ';
  assert.equal(await check(), '失败');
  evidence.result = 'PASS';
  result.ship_terminal.pending_criteria.push('验证');
  assert.equal(await check(), '缺证');
  result.ship_terminal.pending_criteria = [];
  result.ship_terminal.pr_number++;
  assert.equal(await check(), '缺证');
});

test('业务原件与 API、Dashboard 部署尝试逐一核对', async () => {
  const { releaseContract, REPO } = await import('./release-gate/acceptance-record.mjs');
  for (const stale of ['none', 'api', 'dashboard']) {
    const report = await audit(['--only', 'E', '--api-run', 'api', '--dashboard-run', 'dashboard'], () => ({
      ...observedSources(),
      brain: async path => {
        const target = path.split('/').at(-1);
        const contract = releaseContract([target]);
        const deployment = name => ({ target: name, sha: run.head_sha, run_id: name === 'dashboard' ? 56 : run.id,
          run_attempt: target === stale && name === target ? 2 : 3 });
        const detail = { source_repo: REPO, environment: 'staging', release_targets: [target],
          spec_sha: contract.spec_sha, gate_verdict: '绿', backend_sha: run.head_sha, backend_sha_src2: run.head_sha,
          frontend_sha: run.head_sha, frontend_sha_src2: run.head_sha, version_sources: { backend: deployment('api'),
            frontends: [{ target: 'dashboard', deployment: deployment('dashboard') }] } };
        return {
          run: { id: 1, gp_id: 7, status: 'adjudicated', run_key: target, detail },
          checks: contract.checks.map(c => ({ ...c, run_id: 1, result: '通过', note: '测试样本' })),
        };
      },
    }));
    assert.equal(report.checks[4].status, stale === 'none' ? '通过' : '失败');
    if (stale !== 'none') assert.ok(report.issues.some(i => i.reason.startsWith(stale)));
  }
});

test('文件名含 test 或无法安全展示时仍统计消费者线索', async () => {
  const report = await audit(['--only', 'D'], () => ({
    gh: async () => ({ workflows: ['deploy-staff-hub-staging', 'promote-staff-hub-prod-hk'].map(name => ({
      path: '.github/workflows/' + name + '.yml', state: 'disabled_manually',
    })) }),
    run: async () => 'HEAD:apps/api/src/latest.ts\0HEAD:apps/api/src/业务.ts\0',
  }));
  assert.equal(report.checks[3].status, '缺证');
  assert.match(report.checks[3].evidence.join(' '), /消费者线索 2/);
});

test('静态说明仅匹配已核实的行，同文件新增调用仍缺证', async () => {
  const paths = ['env-registry.ts', 'routes/knowledge.ts', 'services/staff-health.ts'].map(p => 'HEAD:apps/api/src/' + p);
  const check = extra => audit(['--only', 'D'], () => ({
    gh: serviceSource(),
    run: async (file, args) => {
      if (args[0] === 'grep') return paths.join('\0') + '\0';
      const output = spawnSync(file, args, { encoding: 'utf8' });
      assert.equal(output.status, 0);
      return output.stdout + extra;
    },
  }));
  const row = (await check('')).checks[3];
  assert.equal(row.status, '通过');
  assert.match(row.evidence.join(' '), /静态说明 3/);
  assert.match(row.evidence.join(' '), /消费者线索 0/);
  const changed = await check('\nfetch("http://staff-hub:9444/private")');
  assert.equal(changed.checks[3].status, '缺证');
  assert.doesNotMatch(JSON.stringify(changed), /private/);
});

test('历史查询超时后仍保留巡检范围、真实失败与缺失的 run_key', async () => {
  const report = await audit(['--only', 'E', '--timeout-ms', '800', '--concurrency', '1'], signal => ({
    history: async name => {
      if (name === 'staging-business-verification') return delay(5000, [], { signal });
      if (name === 'session-health-check') return [{ ...run, conclusion: 'failure' }];
      return [run];
    },
  }));
  const row = report.checks[4];
  assert.equal(row.status, '失败');
  assert.match(row.evidence.join(' '), /phone-account-patrol.*合同测试.*在线/);
  assert.ok(report.issues.some(i => /staging-business-verification.*超时/.test(i.reason)));
  assert.equal(report.issues.filter(i => i.reason.includes('run_key')).length, 2);
});

test('API 原件 404 不遮挡 Dashboard，查询共享并发上限且不泄露原件', async () => {
  const calls = [];
  let active = 0, peak = 0;
  async function query(value) {
    peak = Math.max(peak, ++active);
    await delay(5);
    active--;
    return value;
  }
  const report = await audit(['--only', 'E', '--api-run', 'private-api', '--dashboard-run', 'private-ui',
    '--concurrency', '1'], () => ({
    history: () => query([run]),
    brain: async path => {
      calls.push(path);
      await query();
      if (path.endsWith('private-api')) throw Object.assign(Error(path), { status: 404 });
      return {};
    },
  }));
  assert.equal(peak, 1);
  assert.equal(calls.length, 2);
  assert.ok(report.issues.some(i => /api.*404/.test(i.reason)));
  assert.ok(report.issues.some(i => /dashboard.*失败/.test(i.reason)));
  assert.equal(report.checks[4].status, '失败');
  assert.doesNotMatch(JSON.stringify(report), /private-/);
});

test('A-E 短暂故障只重试当前读取，恢复后仍核对真实结果且不超过槽位', async () => {
  const attempts = new Map();
  let active = 0, peak = 0;
  async function read(key, value) {
    const attempt = (attempts.get(key) ?? 0) + 1;
    attempts.set(key, attempt);
    peak = Math.max(++active, peak);
    await delay(5);
    active--;
    if (attempt === 1) throw Object.assign(Error('private'), { cause: { code: 'ECONNRESET' } });
    return value;
  }
  const report = await audit(['--task', task, '--concurrency', '2'], () => ({
    brain: path => read(path, { id: task, status: 'failed' }),
    gh: path => read(path, { required_status_checks: { contexts: [] }, workflow_runs: [],
      workflows: [{ path: '.github/workflows/deploy-staff-hub-staging.yml', state: 'active' }] }),
    history: name => read(name, [{ ...run, conclusion: 'failure' }]),
    run: async () => '',
  }));
  assert.equal(peak, 2);
  assert.deepEqual(report.checks.map(row => row.status), Array(5).fill('失败'));
  assert.equal(attempts.size, 10);
  for (const [key, count] of attempts) assert.equal(count, ['staging-business-verification', 'deploy-staging-hk', 'deploy-dashboard-staging'].includes(key) ? 3 : 2, key);
  assert.doesNotMatch(JSON.stringify(report), /private/);
});

test('持续故障最多三次，权限、原件缺失、格式和本地命令错误均不重试', async () => {
  for (const status of [503, 401, 403, 404, 0]) {
    let attempts = 0;
    const report = await audit(['--only', 'A', '--task', task], () => ({
      brain: async () => {
        attempts++;
        throw status ? Object.assign(Error('private'), { status }) : new SyntaxError('private');
      },
    }));
    assert.equal(attempts, status === 503 ? 3 : 1);
    assert.equal(report.checks[0].status, '缺证');
    assert.doesNotMatch(JSON.stringify(report), /private/);
  }
  let local = 0;
  await audit(['--only', 'D'], () => ({
    gh: async () => ({ workflows: [] }),
    run: async () => { local++; throw Object.assign(Error(), { code: 'ETIMEDOUT' }); },
  }));
  assert.equal(local, 1);
});

test('退避计入每项总超时和 E 分时，耗尽后不重放，下一来源照常核对', async () => {
  let attempts = 0;
  const temporary = async () => { attempts++; throw Object.assign(Error(), { status: 429 }); };
  const report = await audit(['--only', 'A,E', '--task', task, '--timeout-ms', '50'], () => ({
    brain: temporary,
    history: async name => name === 'staging-business-verification' ? temporary() : [{ ...run, conclusion: 'failure' }],
  }));
  assert.equal(attempts, 2);
  assert.equal(report.issues.filter(i => i.reason.includes('超时')).length, 2);
  assert.equal(report.checks[4].status, '失败');
});

test('gh api 识别 HTTP 瞬断，权限拒绝立即停，错误内容不外泄', t => {
  const dir = mkdtempSync(join(tmpdir(), 'audit-gh-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'gh'), `#!/bin/sh
echo "$1 $2" >> "$LOG"
if [ "$(wc -l < "$LOG")" -eq 1 ]; then
  echo 'gh: private (HTTP 502)' >&2
else
  echo 'gh: private (HTTP 403)' >&2
fi
exit 1
`, { mode: 0o700 });
  const log = join(dir, 'calls');
  const out = spawnSync(process.execPath, [script, '--only', 'D', '--json'], {
    encoding: 'utf8', env: { PATH: dir + ':/usr/bin:/bin', LOG: log },
  });
  assert.equal(out.status, 1);
  assert.equal(JSON.parse(out.stdout).checks[3].status, '缺证');
  assert.doesNotMatch(out.stdout + out.stderr, /private/);
  assert.equal(readFileSync(log, 'utf8'), ('api repos/' + repo + '/actions/workflows?per_page=100\n').repeat(2));
});

test('Pilot 只在更新的 main 成功运行覆盖全部失败任务时报告当前恢复', async () => {
  const pilot = 'pilot-release-verification';
  const current = { ...run, run_number: 8, workflow_id: 12, repository: { full_name: repo },
    head_repository: { full_name: repo }, path: '.github/workflows/' + pilot + '.yml',
    event: 'push', head_branch: 'main', run_started_at: '2026-12-02T01:02:03Z' };
  const previous = { ...current, head_sha: 'b'.repeat(40), id: 42, run_number: 7, run_attempt: 1,
    conclusion: 'failure', updated_at: '2026-12-01T01:02:03Z' };
  const jobs = r => ({ total_count: 2, jobs: ['commander','pilot'].map((name, id) => ({
    id: id + 1, run_id: r.id, run_attempt: r.run_attempt, head_sha: r.head_sha, name,
    status: 'completed', conclusion: r.conclusion,
  })) });
  async function report(change = () => {}) {
    const latest = jobs(current), history = jobs(previous), old = { ...previous };
    const branch = { name: 'main', commit: { sha: current.head_sha } };
    change(latest, history, old, branch);
    const result = await audit(['--only', 'E'], () => ({
      history: async name => name === pilot ? [current, old] : [run],
      gh: async path => ({
        'branches/main': branch,
        'actions/runs/55/attempts/3/jobs?per_page=100': latest,
        'actions/runs/42/attempts/1/jobs?per_page=100': history,
      })[path],
    }));
    assert.match(result.checks[4].evidence.join(' '), /session-health-check/);
    return result.checks[4];
  }
  const recovered = await report();
  assert.equal(recovered.status, '缺证');
  assert.match(recovered.evidence.join(' '), /历史失败 42\/1.*当前 main 同目标已恢复 55\/3.*旧版本/);
  for (const change of [
    (_latest, _history, _old, branch) => { branch.commit.sha = 'c'.repeat(40); },
    (_latest, _history, _old, branch) => { delete branch.commit; },
    (_latest, _history, _old, branch) => { branch.name = 'other'; },
    latest => {
      latest.total_count = 101;
      for (let id = 3; id <= 101; id++) latest.jobs.push({ ...latest.jobs[0], id, name: 'job-' + id });
    },
    latest => { latest.jobs[0].name = 'other'; },
    latest => { latest.jobs[0].conclusion = 'skipped'; },
    latest => { latest.jobs[0].conclusion = 'unknown'; },
    latest => { latest.jobs[0].run_attempt = 2; },
    latest => { latest.jobs[0].head_sha = previous.head_sha; },
    latest => { latest.jobs[0].run_id = 42; },
    (_, history) => { history.jobs[0].name = 'pilot'; },
    (_, history) => { history.total_count++; },
    (_, history, old) => { old.updated_at = current.run_started_at; },
    (_, history, old) => { old.workflow_id++; },
    (_, history, old) => { old.head_branch = 'other'; },
  ]) {
    const unresolved = await report(change);
    assert.equal(unresolved.status, '失败');
    assert.doesNotMatch(unresolved.evidence.join(' '), /已恢复/);
  }
});

function serviceSource(override, activate) {
  const disabled = ['deploy-staff-hub-staging', 'promote-staff-hub-prod-hk', 'agent-line-module-build-pr',
    'ci-line-modules-build', 'lint-feature-has-smoke', 'ci-l4-playwright', 'e2e-line04-cs-work-stats',
    'e2e-acquisition-config-validation', 'cleanup-merged-artifacts', 'pilot-ubuntu-diagnostic'];
  const workflows = [...disabled, 'hangzhou-api-release', 'zenithjoy-dashboard-production', 'e2e-windows',
    'agent-installpack', 'phone-review-reopen', 'deploy-staging-hk', 'deploy-dashboard-staging', 'e2e-staff-acceptance-windows',
    'e2e-staff-line-health-windows'].map(name => ({ path: '.github/workflows/' + name + '.yml',
    state: disabled.includes(name) && name !== activate ? 'disabled_manually' : 'active' }));
  return async query => {
    if (query.startsWith('actions/')) return { workflows, total_count: workflows.length };
    const path = query.slice('contents/'.length).split('?')[0];
    const event = path.includes('deploy-') ? '{ push: { branches: [main] } }' : path.includes('e2e-staff') ? 'pull_request' : 'workflow_dispatch';
    const text = path.includes('hangzhou-api-release') && override ? override : 'on: ' + event;
    return { path, encoding: 'base64', content: Buffer.from(text).toString('base64') };
  };
}

test('工作流停用、仅手动和仍活动分开核验，复启或增加自动事件告警', async () => {
  const inspect = async (...args) => (await audit(['--only','D'], () => ({
    gh: serviceSource(...args), run: async () => '',
  }))).checks[3];
  assert.match((await inspect()).evidence.join(' '), /停用.*仅手动.*仍活动/);
  for (const name of ['deploy-staff-hub-staging', 'cleanup-merged-artifacts', 'pilot-ubuntu-diagnostic']) {
    assert.equal((await inspect(null, name)).status, '失败');
  }
  for (const file of ['on: [workflow_dispatch, push]', 'on:\n  workflow_dispatch:\n  schedule: [{ cron: "* * * * *" }]']) {
    assert.equal((await inspect(file)).status, '失败');
  }
  assert.equal((await inspect('name: missing')).status, '缺证');
});

test('仅由唯一同仓同 PR 的最终 HEAD 同工作流成功解除旧阻塞，保留追溯', async () => {
  const repository = { full_name: repo };
  const sample = { ...run, event: 'pull_request', workflow_id: 10, path: '.github/workflows/code.yml',
    repository, head_repository: repository, head_branch: 'feature', pull_requests: [], run_number: 100,
    created_at: '2026-12-26T00:01:00Z', run_started_at: '2026-12-26T00:02:00Z', updated_at: '2026-12-26T00:03:00Z' };
  const current = { ...sample, id: 56, run_number: 101, head_sha: 'b'.repeat(40),
    created_at: '2026-12-26T00:04:00Z', run_started_at: '2026-12-26T00:05:00Z', updated_at: '2026-12-26T00:06:00Z' };
  const pr = { number: 2930, head: { ref: 'feature', sha: current.head_sha, repo: repository },
    base: { ref: 'main', repo: repository }, state: 'closed', created_at: '2026-12-26T00:00:00Z',
    merged_at: '2026-12-26T00:07:00Z' };
  const check = async (old = {}, next = {}, rows = [pr]) => (await audit(['--only','B'], () => ({
    gh: async path => path.endsWith('protection') ? { required_status_checks: { contexts: gateNames } } :
      path.startsWith('pulls?') ? rows : { workflow_runs: [{ ...current, ...next }, { ...sample, conclusion: 'failure', ...old }] },
  }))).checks[1];
  for (const conclusion of ['failure','cancelled','timed_out']) {
    const row = await check({ conclusion });
    assert.equal(row.status, '通过');
    assert.match(row.evidence.join(' '), /#2930.*55\/3.*已恢复.*56\/3/);
  }
  for (const args of [[{}, {}, []], [{}, {}, [pr, pr]], [{ pull_requests: [{ number: 2929 }] }],
    [{}, { head_sha: 'c'.repeat(40) }], [{}, { workflow_id: 20 }], [{}, { path: '.github/workflows/other.yml' }],
    [{}, { head_repository: { full_name: 'fork/repo' } }], [{}, { updated_at: '2026-12-26T01:00:00Z' }],
    [{}, { created_at: sample.created_at }], [{}, { conclusion: 'skipped' }], [{}, { run_number: 99 }], [{}, { head_branch: 'other' }]]) {
    const row = await check(...args);
    assert.equal(row.status, '失败');
    assert.doesNotMatch(row.evidence.join(' '), /已恢复/);
  }
});

function observedSources(change = () => {}) {
  const repository = { full_name: repo };
  const workflow = (name, id) => ({ ...run, id, repository, head_repository: repository, head_branch: 'main',
    event: 'push', path: '.github/workflows/' + name + '.yml' });
  const api = workflow('deploy-staging-hk', 55);
  const dashboard = workflow('deploy-dashboard-staging', 56);
  const verifies = [api, dashboard].map(source => ({ ...workflow('staging-business-verification', source.id + 10),
    run_attempt: 1, event: 'workflow_run', display_title: 'Staging ' + source.id + '/3' }));
  return {
    history: async name => name === 'staging-business-verification' ? verifies :
      [name === 'deploy-staging-hk' ? api : name === 'deploy-dashboard-staging' ? dashboard : run],
    gh: async path => {
      const id = Number(path.split('/')[2]);
      if (path.includes('/jobs?')) return deployedJobs(id);
      return { total_count: 1, artifacts: [{ id, expired: false, workflow_run: { id, head_sha: run.head_sha },
        name: (id === 65 ? 'hz-api' : 'dashboard') + '-verification-' + id + '-1' }] };
    },
    artifact: async ({ id }) => {
      const isApi = id === 65;
      const before = isApi ? { api: run.head_sha } : { api: run.head_sha, dashboard: run.head_sha };
      const baseline = { version: 1, subject: 'a'.repeat(64), owner: 'b'.repeat(64) };
      const saved = { ...baseline, version: 2, owner: 'c'.repeat(64) };
      const draft = { baseline, saved, restored: { ...baseline, version: 3 }, ...(isApi && { after_conflict: saved }) };
      const stage = { sha: run.head_sha, run_id: api.id, run_attempt: 3 };
      const record = { schema: 2, origin: 'https://staging-autopilot.zenjoymedia.media', target: isApi ? 'api' : 'dashboard',
        staging: { api: stage, ...(!isApi && { dashboard: { ...stage, run_id: dashboard.id } }) },
        checks: { login: true, draft_write: true, independent_readback: true, ...(isApi ?
          { anonymous_denied: true, outreach_settings_read: true, source_sync_state_read: true, topic_pacing_read: true,
            stale_version_rejected: true, safe_retry_and_cleanup: true } : { company_profile_navigation: true, cleanup_readback: true }) },
        observations: { before, after: before, anonymous_status: 401, session_status: 200, draft,
          topics: { total: 1, list: baseline.owner, detail: baseline.owner },
          ...(isApi ? { conflict_status: 409, daily_limit: 2, source_count: 0, outreach: null } :
            { ui: { version: 2, summary_owner: saved.owner, detail_owner: saved.owner } }) } };
      change(record);
      return record;
    },
  };
}

test('缺正式裁定仍查部署与实测，账号健康故障单列且不推算账号数', async () => {
  const sources = observedSources(record => { record.observations.topics = { total: 0 }; });
  const report = await audit(['--only', 'E'], () => ({ ...sources,
    history: name => name === 'session-health-check' ? [{ ...run, conclusion: 'failure' }] : sources.history(name),
  }));
  assert.equal(report.checks[4].status, '失败');
  assert.match(report.checks[4].evidence.join(' '), /api 预发部署.*实测已核对.*账号巡检 失败 代码交付 缺证/);
  assert.match(JSON.stringify(report.issues), /topic_list_detail.*--api-run.*--dashboard-run/);
  const invalid = await audit(['--only', 'E'], () => observedSources(r => { r.observations.draft.saved.version++; }));
  assert.equal(invalid.checks[4].status, '失败');
});

test('旧工件和配套 API 尝试不符时不能认定实测通过', async () => {
  for (const change of [r => { r.schema = 1; }, r => { r.staging.api.run_attempt++; }]) {
    const report = await audit(['--only', 'E'], () => observedSources(change));
    assert.equal(report.checks[4].status, '缺证');
    assert.doesNotMatch(report.checks[4].evidence.join(' '), /实测已核对|正式裁定通过/);
    assert.ok(report.issues.some(i => /dashboard.*(business_observations|配套 API)/.test(i.reason)));
  }
});

function deployedJobs(id) {
  return { total_count: 1, jobs: [{
    id: id * 10, run_id: id, run_attempt: 3, head_sha: run.head_sha, head_branch: 'main',
    status: 'completed', conclusion: 'success',
    name: id === 55 ? '部署候选到 HK 常驻 staging :5201（不碰生产 :5200）' : 'deploy-staging-dashboard',
  }] };
}

test('C 和 E 只越过同版同轮次、分流明确且未执行部署的 push', async () => {
  const inspect = async (change = () => {}) => {
    const src = observedSources();
    const [old] = await src.history('deploy-staging-hk');
    const next = { ...old, id: 70, head_sha: 'c'.repeat(40) };
    const job = { ...deployedJobs(55).jobs[0], run_id: next.id, head_sha: next.head_sha, conclusion: 'skipped' };
    const page = { total_count: 2, jobs: [job, { ...job, id: 999, name: 'staging-impact', conclusion: 'success' }] };
    change(next, page);
    const result = await audit(['--only', 'C,E'], () => ({
      ...src, history: name => name === 'deploy-staging-hk' ? [next, old] : src.history(name),
      gh: path => path === 'actions/runs/70/attempts/3/jobs?per_page=100' ? page : src.gh(path),
    }));
    return [result.checks[2], result.checks[4]];
  };
  const [c, e] = await inspect();
  assert.equal(c.status, '通过');
  assert.equal(e.status, '缺证');
  for (const row of [c, e]) assert.match(row.evidence.join(' '), /分流跳过.*70\/3.*55\/3/);
  for (const mutate of [
    r => { r.event = 'workflow_dispatch'; }, r => { r.status = 'in_progress'; },
    r => { r.conclusion = 'failure'; }, r => { r.head_branch = 'other'; },
    (_, p) => { p.total_count++; }, (_, p) => { p.jobs[1].conclusion = 'failure'; },
    (_, p) => { p.jobs[1].name = 'other'; }, (_, p) => { p.jobs[0].head_sha = run.head_sha; },
    (_, p) => { p.jobs[0].run_attempt++; }, (_, p) => { p.jobs[1].run_id++; },
    (_, p) => { p.jobs[1].head_branch = 'wrong'; }, (_, p) => { p.jobs[0].conclusion = 'success'; },
  ]) {
    for (const row of await inspect(mutate)) {
      assert.notEqual(row.status, '通过');
      assert.doesNotMatch(row.evidence.join(' '), /api 验收工件/);
    }
  }
});
