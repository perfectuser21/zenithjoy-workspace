import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { history } from '../replay-history.mjs';
import { REPO } from '../acceptance-record.mjs';

const sha = 'a'.repeat(40);
const wrong = 'b'.repeat(40);

function fixture(change = () => {}) {
  const run = (id, workflow) => ({
    id, run_attempt: 1, status: 'completed', conclusion: 'success', event: 'push',
    repository: { id: 9, full_name: REPO }, head_repository: { id: 9, full_name: REPO },
    head_branch: 'main', head_sha: sha, path: '.github/workflows/' + workflow + '.yml',
  });
  const dashboard = run(1, 'deploy-dashboard-staging');
  const api = run(2, 'deploy-staging-hk');
  const trigger = { ...run(3, 'staging-business-verification'), event: 'workflow_run', display_title: 'Staging 1/1' };
  const item = {
    id: 4, name: 'dashboard-verification-3-1', expired: false,
    workflow_run: { id: 3, head_sha: sha, head_branch: 'main', repository_id: 9, head_repository_id: 9 },
  };
  const record = {
    schema: 1, target: 'dashboard', origin: 'https://staging-autopilot.zenjoymedia.media',
    staging: { dashboard: { sha, run_id: 1, run_attempt: 1 }, api: { sha, run_id: 2, run_attempt: 1 } },
    checks: { login: true, company_profile_navigation: true, draft_write: true, independent_readback: true, cleanup_readback: true },
  };
  change({ dashboard, api, trigger, item, record });
  const zip = execFileSync('python3', ['-I', '-c', `
import sys, zipfile
with zipfile.ZipFile(sys.stdout.buffer, 'w') as archive:
    archive.writestr('dashboard-business-verification.json', sys.stdin.buffer.read())
`], { input: JSON.stringify(record) });
  item.digest ??= 'sha256:' + createHash('sha256').update(zip).digest('hex');
  return path => {
    if (path === 'compare/' + sha + '...main') return { status: 'ahead' };
    if (path === 'actions/runs/3/artifacts?per_page=100') return { artifacts: [item], total_count: 1 };
    if (path === 'actions/artifacts/4/zip') return zip;
    const workflow = [dashboard, api, trigger].find(r => path.startsWith('actions/workflows/' + r.path.split('/').at(-1) + '/'));
    assert.ok(workflow && path.includes('head_sha=' + sha));
    return { workflow_runs: [workflow], total_count: 1 };
  };
}

test('只读回放核对 Dashboard 和后端部署、自动验收与原始工件', async () => {
  const report = await history(sha, 'dashboard', fixture());
  assert.equal(report.staging.dashboard.run_id, 1);
  assert.equal(report.staging.api.run_id, 2);
  assert.equal(report.verification.run_id, 3);
  assert.equal(report.artifact_id, 4);
  assert.equal(report.checks.cleanup_readback, true);
});

test('拒绝跨版本、错误尝试、非可信来源、过期、摘要或检查不符', async () => {
  for (const [change, reason] of [
    [({ dashboard }) => dashboard.head_sha = wrong, /版本/],
    [({ dashboard }) => dashboard.head_repository.full_name = 'fork/repo', /预发运行/],
    [({ trigger }) => trigger.run_attempt++, /验收运行/],
    [({ trigger }) => trigger.event = 'workflow_dispatch', /验收运行/],
    [({ trigger }) => trigger.display_title = 'Staging 1/2', /验收运行/],
    [({ item }) => item.workflow_run.head_sha = wrong, /可信业务工件/],
    [({ item }) => item.expired = true, /可信业务工件/],
    [({ item }) => item.digest = 'sha256:wrong', /摘要/],
    [({ record }) => record.staging.dashboard.sha = wrong, /业务工件版本/],
    [({ record }) => record.staging.dashboard.run_attempt++, /业务工件版本/],
    [({ record }) => delete record.checks.login, /业务工件版本/],
    [({ record }) => record.checks.extra = false, /业务工件版本/],
    [({ record }) => record.staging.api.sha = wrong, /配套 API/],
    [({ api }) => api.run_attempt++, /后端部署/],
  ]) await assert.rejects(history(sha, 'dashboard', fixture(change)), reason);
});
