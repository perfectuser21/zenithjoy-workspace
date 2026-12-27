import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { history } from '../replay-history.mjs';
import { REPO } from '../acceptance-record.mjs';

const sha = 'a'.repeat(40);
const wrong = 'b'.repeat(40);
const newer = 'c'.repeat(40);

function fixture(change = () => {}) {
  const run = (id, workflow) => ({
    id, created_at: '2026-12-26T01:02:03Z', run_attempt: 1, status: 'completed', conclusion: 'success', event: 'push',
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
    archive.writestr(sys.argv[1], sys.stdin.buffer.read())
`, (record.target === 'api' ? 'hz-api' : 'dashboard') + '-business-verification.json'], { input: JSON.stringify(record) });
  item.digest ??= 'sha256:' + createHash('sha256').update(zip).digest('hex');
  return path => {
    if (path === `compare/${sha}...${wrong}`) return { status: 'diverged' };
    if ([`compare/${sha}...main`, `compare/${sha}...${newer}`, `compare/${newer}...main`].includes(path)) return { status: 'ahead' };
    if (path === 'actions/runs/3/artifacts?per_page=100') return { artifacts: [item], total_count: 1 };
    if (path === 'actions/artifacts/4/zip') return zip;
    const workflow = [dashboard, api, trigger].find(r => path.startsWith('actions/workflows/' + r.path.split('/').at(-1) + '/'));
    if (workflow === trigger) {
      const query = new URLSearchParams(path.split('?')[1]);
      assert.equal(query.get('event'), 'workflow_run');
      assert.equal(query.get('created'), '>=' + dashboard.created_at);
      assert.equal(query.has('head_sha'), false);
    }
    if (workflow !== trigger) assert.ok(workflow && path.includes('head_sha=' + sha));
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
  assert.deepEqual(report.missing_observations, ['business_observations']);
  assert.equal(report.observations, undefined);
});

test('main 前移后按标题跨页发现验收，工件归属执行版本，业务仍绑定原部署', async () => {
  const request = fixture(({ trigger, item }) => {
    trigger.head_sha = newer;
    item.workflow_run.head_sha = newer;
  });
  const report = await history(sha, 'dashboard', path => {
    const result = request(path);
    if (!path.includes('event=workflow_run')) return result;
    const page = new URLSearchParams(path.split('?')[1]).get('page');
    return { total_count: 101, workflow_runs: page === '1' ? Array.from({ length: 100 }, (_, i) => ({ id: 10 + i })) : result.workflow_runs };
  });
  assert.equal(report.verification.sha, newer);
  assert.equal(report.staging.dashboard.sha, sha);
  await assert.rejects(history(sha, 'dashboard', path => {
    const result = request(path);
    return path.includes('event=workflow_run') ? { ...result, total_count: 2 } : result;
  }), /运行清单不完整/);
});

test('拒绝跨版本、错误尝试、非可信来源、过期、摘要或检查不符', async () => {
  for (const [change, reason] of [
    [({ dashboard }) => dashboard.head_sha = wrong, /版本/],
    [({ dashboard }) => dashboard.head_repository.full_name = 'fork/repo', /预发运行/],
    [({ trigger }) => trigger.head_sha = wrong, /后继历史/],
    [({ trigger }) => trigger.head_sha = newer, /可信业务工件/],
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

function measured(target, change = () => {}) {
  return fixture(({ trigger, item, record }) => {
    const baseline = { version: 0, subject: 'a'.repeat(64), owner: 'b'.repeat(64) };
    const saved = { ...baseline, version: 1, owner: 'c'.repeat(64) };
    const draft = { baseline, saved, restored: { ...baseline, version: 2 } };
    const versions = { api: sha };
    const observations = {
      draft, anonymous_status: 401, session_status: 200,
      topics: { total: 3, list: 'd'.repeat(64), detail: 'd'.repeat(64) },
    };
    if (target === 'api') {
      trigger.display_title = 'Staging 2/1';
      item.name = 'hz-api-verification-3-1';
      delete record.staging.dashboard;
      record.checks = { anonymous_denied: true, login: true, outreach_settings_read: true, source_sync_state_read: true,
        topic_pacing_read: true, draft_write: true, independent_readback: true, stale_version_rejected: true, safe_retry_and_cleanup: true };
      Object.assign(observations, { conflict_status: 409, daily_limit: 0, source_count: 0, outreach: null });
      draft.after_conflict = { ...saved };
    } else {
      versions.dashboard = sha;
      observations.ui = { version: 1, summary_owner: saved.owner, detail_owner: saved.owner };
    }
    Object.assign(observations, { before: versions, after: { ...versions } });
    Object.assign(record, { schema: 2, target, observations });
    change(observations, record);
  });
}

test('按实际工件回放实测值，选题空列表单独报告缺证', async () => {
  for (const target of ['api', 'dashboard']) {
    const report = await history(sha, target, measured(target));
    assert.equal(report.observations.draft.saved.version, 1);
    assert.deepEqual(report.missing_observations, []);
    const empty = await history(sha, target, measured(target, o => o.topics = { total: 0 }));
    assert.deepEqual(empty.missing_observations, ['topic_list_detail']);
  }
});

test('所有 checks 为真也拒绝缺项、轮次不符、观测矛盾或夹带明文', async () => {
  for (const change of [
    (_, r) => delete r.observations,
    (_, r) => r.staging.api.run_attempt++,
    (_, r) => r.checks.additional = true,
    o => o.before.api = wrong,
    o => o.after.dashboard = wrong,
    o => o.session_status = true,
    o => o.anonymous_status = 200,
    o => o.draft.saved.subject = 'e'.repeat(64),
    o => o.draft.saved.owner = o.draft.baseline.owner,
    o => o.draft.restored.owner = o.draft.saved.owner,
    o => o.draft.restored.version++,
    o => o.draft.saved.raw = 'private',
    o => o.ui.summary_owner = o.draft.baseline.owner,
    o => o.ui.detail_owner = true,
    o => o.ui.version++,
    o => o.topics.detail = 'e'.repeat(64),
    o => o.topics = { total: 1, list: true, detail: true },
    o => o.topics.total = 0,
    o => delete o.topics.detail,
  ]) await assert.rejects(history(sha, 'dashboard', measured('dashboard', change)), /业务工件|后端部署|观测|读回/);
  for (const change of [
    o => o.draft.after_conflict.version++,
    o => o.conflict_status = 200,
    o => o.daily_limit = true,
    o => o.source_count++,
    o => delete o.outreach,
  ]) await assert.rejects(history(sha, 'api', measured('api', change)), /观测/);
});
