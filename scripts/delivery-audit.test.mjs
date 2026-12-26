import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { audit } from './delivery-audit.mjs';

const script = fileURLToPath(new URL('./delivery-audit.mjs', import.meta.url));
const task = '12345678-1111-2222-3333-444444444444';
const run = { id: 55, run_attempt: 3, head_sha: 'a'.repeat(40), status: 'completed', conclusion: 'success' };
const cli = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });

test('子集保留未运行项，缺证与参数错误给出不同退出码', () => {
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
  assert.deepEqual(report.issues.map(i => i.ids), [['A', 'B', 'C', 'D', 'E']]);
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

test('部署运行和尝试号须精确匹配，工作流绿不能证明业务成功', async () => {
  for (const attempt of [2, 3]) {
    const report = await audit(['--only', 'C,E'], () => ({
      history: async () => [{ ...run, event: 'workflow_run', display_title: 'Staging 55/' + attempt }],
    }));
    assert.equal(report.checks[2].status, attempt === 3 ? '通过' : '缺证');
    assert.equal(report.checks[4].status, '缺证');
  }
});

test('历史持续失败不能被最近一次成功遮挡', async () => {
  const report = await audit(['--only', 'E'], () => ({
    history: async () => [run, ...[1,2].map(id => ({ ...run, id, conclusion: 'failure' }))],
  }));
  assert.equal(report.checks[4].status, '失败');
  assert.match(report.issues[0].reason, /1,2/);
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

test('原单交接必须与同一候选及空待验清单对应', async () => {
  const repo = 'perfectuser21/zenithjoy-workspace';
  const identity = { task_id: task, repo, pr_url: 'https://github.com/' + repo + '/pull/7', pr_number: 7, head_sha: run.head_sha };
  const result = {
    coding_pathway_selection: { acceptance: ['验证'], source_revision: 'b'.repeat(40) },
    ship_candidate: { ...identity, evidence: [{ sha256: 'a'.repeat(64), result: 'PASS' }], dod_evidence: { 验证: 'a'.repeat(64) } },
    ship_terminal: { ...identity, pr_state: 'MERGED', merge_sha: 'c'.repeat(40), pending_criteria: [] },
    handoff: { task_id: task, verdict: 'PASS', not_done: [] },
  };
  const check = async () => (await audit(['--only', 'A', '--task', task], () => ({
    brain: async () => ({ id: task, status: 'completed', result }),
  }))).checks[0].status;
  assert.equal(await check(), '通过');
  const evidence = result.ship_candidate.evidence[0];
  evidence.result = 'UNKNOWN';
  assert.equal(await check(), '缺证');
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
      history: async () => [run],
      brain: async path => {
        const target = path.split('/').at(-1);
        const contract = releaseContract([target]);
        const deployment = name => ({ target: name, sha: run.head_sha, run_id: run.id,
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
