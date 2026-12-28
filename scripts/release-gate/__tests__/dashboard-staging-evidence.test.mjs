import assert from 'node:assert/strict';
import test from 'node:test';
import { dashboardStagingEvidence } from '../dashboard-staging-evidence.mjs';

const dashboardSha = 'a'.repeat(40);
const apiSha = 'b'.repeat(40);
const repo = 'perfectuser21/zenithjoy-workspace';

function fixture({ frontend = dashboardSha, backend = apiSha, apiAttempt = 3, conclusion = 'success' } = {}) {
  return {
    sha: dashboardSha,
    fetchImpl: async url => new Response(JSON.stringify({ sha: url.endsWith('/api/version') ? backend : frontend })),
    api(path) {
      if (path.includes('/compare/')) return { status: 'ahead' };
      const dashboard = path.includes('/deploy-dashboard-staging.yml/') || path.includes('/runs/100/');
      const workflow = dashboard ? 'deploy-dashboard-staging.yml' : 'deploy-staging-hk.yml';
      const sha = dashboard ? dashboardSha : apiSha;
      if (path.includes('/jobs?')) return { total_count: 1, jobs: [{
        name: dashboard ? 'deploy-staging-dashboard' : '部署候选到 HK 常驻 staging :5201（不碰生产 :5200）',
        run_id: dashboard ? 100 : 200, run_attempt: dashboard ? 1 : apiAttempt,
        head_sha: sha, head_branch: 'main', status: 'completed', conclusion: 'success',
      }] };
      assert.match(path, new RegExp(`head_sha=${sha}`));
      return {
        workflow_runs: [{
          repository: { full_name: repo }, event: 'push', head_branch: 'main', head_sha: sha,
          path: `.github/workflows/${workflow}`, status: 'completed',
          conclusion: dashboard ? 'success' : conclusion,
          id: dashboard ? 100 : 200, run_attempt: dashboard ? 1 : apiAttempt,
        }],
      };
    },
  };
}

test('binds the candidate and the live companion API to their successful deployment attempts', async () => {
  assert.deepEqual(await dashboardStagingEvidence(fixture()), {
    dashboard: { target:'dashboard', sha:dashboardSha, run_id:100, run_attempt:1 },
    api: { target:'api', sha:apiSha, run_id:200, run_attempt:3 },
  });
});

test('rejects a stale candidate, an invalid API version and missing deployment attempts', async () => {
  await assert.rejects(dashboardStagingEvidence(fixture({ frontend: apiSha })), /expected/);
  await assert.rejects(dashboardStagingEvidence(fixture({ backend: 'unknown' })), /full SHA/);
  await assert.rejects(dashboardStagingEvidence(fixture({ apiAttempt: null })), /exact GitHub run and attempt/);
  await assert.rejects(dashboardStagingEvidence(fixture({ conclusion: 'failure' })), /未通过/);
});

test('主线大差异只取比较状态，仍核对两次部署并拒绝分叉和查询失败', async t => {
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'staging-compare-'));
  const old = process.env.PATH;
  t.after(() => {
    process.env.PATH = old;
    rmSync(dir, { recursive: true, force: true });
  });
  const { sha, fetchImpl, api } = fixture();
  const runs = {
    dashboard: api('/deploy-dashboard-staging.yml/?head_sha=' + dashboardSha),
    api: api('?head_sha=' + apiSha),
    100: api('/runs/100/jobs?'), 200: api('/runs/200/jobs?'),
  };
  function cli(status) {
    writeFileSync(join(dir, 'gh'), `#!/usr/bin/env node
const [, , cmd, path, ...options] = process.argv;
if (cmd !== 'api') process.exit(1);
let result;
if (path.includes('/compare/')) {
  const status = ${JSON.stringify(status)};
  if (!status) process.exit(1);
  result = { status };
  if (options.join(' ') !== '--jq {status}') result.files = ['x'.repeat(2 ** 21)];
} else {
  if (options.length) process.exit(1);
  const runs = ${JSON.stringify(runs)};
  const id = path.match(/runs\\/(\\d+)\\//)?.[1];
  result = runs[id || (path.includes('deploy-dashboard-staging.yml') ? 'dashboard' : 'api')];
}
console.log(JSON.stringify(result));
`, { mode: 0o755 });
  }
  process.env.PATH = dir + ':' + old;
  cli('ahead');
  assert.deepEqual(await dashboardStagingEvidence({ sha, fetchImpl }), await dashboardStagingEvidence(fixture()));
  cli('diverged');
  await assert.rejects(dashboardStagingEvidence({ sha, fetchImpl }), /不是main/);
  cli(null);
  await assert.rejects(dashboardStagingEvidence({ sha, fetchImpl }), /Command failed/);
});
