import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { verifyStaging } from '../staging-evidence.mjs';
import { REPO } from '../acceptance-record.mjs';
import { sourceTarget, route, matchEvidence } from '../staging-trigger.mjs';

const repository = { full_name: REPO };
const sha = '0e592efa72f28e7e1e4094c30b54454e37356fe5';
const api = {
  id: 51890992824, run_attempt: 1, head_sha: sha, head_branch: 'main',
  status: 'completed', conclusion: 'success', path: '.github/workflows/deploy-staging-hk.yml',
  event: 'push', repository, head_repository: repository,
};
const dashboard = { ...api, id: 51890992840, path: '.github/workflows/deploy-dashboard-staging.yml' };
const completion = workflow_run => ({ action: 'completed', repository, workflow_run });
const coordinates = run => ({ sha, run_id: run.id, run_attempt: run.run_attempt });
const evidence = { api: coordinates(api), dashboard: coordinates(dashboard) };
const before = 'b'.repeat(40);
const impact = (kind = 'api', run = dashboard) => ({
  name: `staging-impact-${run.id}-${run.run_attempt}-${before}-${sha}-${kind}`,
  expired: false, workflow_run: { id: run.id, head_sha: sha },
});
const artifacts = (...items) => ({ total_count: items.length, artifacts: items });
const job = (run, patch = {}) => ({
  name: run.id === api.id ? '部署候选到 HK 常驻 staging :5201（不碰生产 :5200）' : 'deploy-staging-dashboard',
  head_sha: sha, head_branch: 'main', run_id: run.id, run_attempt: run.run_attempt,
  status: 'completed', conclusion: 'success', ...patch,
});
const jobs = (...items) => ({ total_count: items.length, jobs: items });
const history = (runs = []) => path => {
  const match = path.match(/\/runs\/(\d+)\/attempts\/(\d+)\/jobs\?per_page=100$/);
  if (match) return jobs(job({ id: Number(match[1]), run_attempt: Number(match[2]) }));
  if (path.endsWith(`/runs/${dashboard.id}/artifacts?per_page=100`)) return artifacts(impact());
  if (path.includes('/compare/')) return { status: 'ahead' };
  if (path.includes('deploy-dashboard-staging')) return { workflow_runs: [dashboard] };
  if (path.includes('deploy-staging-hk')) return { workflow_runs: [api] };
  assert.match(path, /staging-business-verification.yml/);
  return { workflow_runs: runs };
};

test('both staging completions choose the intended verifier and require their exact attempt', async () => {
  for (const [target, run] of Object.entries({ api, dashboard })) {
    assert.equal(sourceTarget(completion(run)), target);
    await route(run, target, history());
    matchEvidence(run, target, target === 'api' ? evidence.api : evidence, 51900000000, history());
    await assert.rejects(route({ ...run, run_attempt: 2 }, target, history()), /changed/);
    assert.throws(() => matchEvidence({ ...run, id: run.id - 1 }, target,
      target === 'api' ? evidence.api : evidence, 51900000000, history()), /changed/);
  }
});

test('a green run with a skipped deployment dispatches no verification and supplies no evidence', async () => {
  for (const [target, run] of Object.entries({ api, dashboard })) {
    const lookup = path => path.includes('/jobs?') ? jobs(job(run, { conclusion: 'skipped' })) : history()(path);
    assert.equal(await route(run, target, lookup), false);
    assert.throws(() => verifyStaging({ sha, targets: target, api: lookup }), /Skipped/);
    assert.throws(() => matchEvidence(run, target, target === 'api' ? evidence.api : evidence, 51900000000, lookup), /Skipped/);
    await assert.rejects(route({ ...run, event: 'workflow_dispatch' }, target, lookup), /changed/);
  }
});

test('job readback rejects missing, ambiguous, failed, mismatched and stale jobs', async () => {
  for (const page of [
    jobs(), jobs(job(api), job(api)), { ...jobs(job(api)), total_count: 2 },
    ...[{ name: 'staging-impact' }, { conclusion: 'failure' }, { run_id: dashboard.id }, { run_attempt: 2 },
      { head_sha: before }, { head_branch: 'other' }, { status: 'queued' }].map(patch => jobs(job(api, patch))),
  ]) {
    const lookup = path => path.includes('/jobs?') ? page : history()(path);
    await assert.rejects(route(api, 'api', lookup), /deployment job/);
    assert.throws(() => matchEvidence(api, 'api', evidence.api, 51900000000, lookup), /deployment job/);
  }
});

test('skipped API is harmless for a solo Dashboard push but cannot satisfy a shared deployment', async () => {
  const lookup = kind => path => {
    if (path.includes(`/runs/${api.id}/attempts/`)) return jobs(job(api, { conclusion: 'skipped' }));
    if (path.includes('/artifacts')) return artifacts(impact(kind));
    return history()(path);
  };
  assert.equal(await route(dashboard, 'dashboard', lookup('solo')), true);
  matchEvidence(dashboard, 'dashboard', { ...evidence, api: { sha: before, run_id: 42 } }, 51900000000, lookup('solo'));
  assert.throws(() => matchEvidence(dashboard, 'dashboard', evidence, 51900000000, lookup('solo')), /Skipped API/);
  await assert.rejects(route(dashboard, 'dashboard', lookup('api')), /Missing paired/);
  assert.throws(() => matchEvidence(dashboard, 'dashboard', evidence, 51900000000, lookup('api')), /Missing paired/);
});

test('foreign, incomplete, failed and unrelated deployments cannot enter protected jobs', () => {
  for (const patch of [
    { head_repository: { full_name: 'a/fork' } }, { repository: null }, { head_branch: 'feature' },
    { event: 'pull_request' }, { status: 'in_progress' }, { conclusion: 'failure' },
    { path: '.github/workflows/other.yml' }, { run_attempt: null }, { head_sha: sha.slice(0, 7) },
  ]) assert.throws(() => sourceTarget(completion({ ...api, ...patch })));
  assert.throws(() => sourceTarget({ ...completion(api), action: 'requested' }));
});

test('Dashboard waits outside the lock for a paired API deploy and rejects drift inside the lock', async () => {
  let waits = 0;
  await route(dashboard, 'dashboard', path => path.includes('deploy-staging-hk') && waits === 0
    ? { workflow_runs: [{ ...api, status: 'in_progress' }] } : history()(path), async () => { waits++; });
  assert.equal(waits, 1);
  assert.throws(() => matchEvidence(dashboard, 'dashboard', {
    ...evidence, api: { ...evidence.api, run_attempt: 2 },
  }, 51900000000, history()), /changed/);
  await assert.rejects(route(dashboard, 'dashboard', path => path.includes('deploy-staging-hk')
    ? { workflow_runs: [{ ...api, conclusion: 'failure' }] } : history()(path)), /未通过/);
});

test('a delayed API listing cannot downgrade a shared push to Dashboard-only', async () => {
  let waits = 0;
  const missing = path => {
    if (path.includes('deploy-staging-hk')) return { workflow_runs: [] };
    if (path.includes('/commits/')) return { files: [{ filename: 'apps/dashboard/index.ts' }] };
    return history()(path);
  };
  await route(dashboard, 'dashboard', path => waits ? history()(path) : missing(path), async () => { waits++; });
  assert.equal(waits, 1);
  assert.throws(() => matchEvidence(dashboard, 'dashboard', evidence, 51900000000, missing), /Missing paired/);
  await assert.rejects(route(dashboard, 'dashboard', missing, async () => {
    assert.ok(++waits < 100, 'unbounded polling');
  }), /timed out/i);
});

test('independent Dashboard pushes and dispatches can use the live API', async () => {
  for (const event of ['push', 'workflow_dispatch']) {
    const run = { ...dashboard, event };
    const lookup = path => {
      if (path.includes('deploy-dashboard-staging')) return { workflow_runs: [run] };
      if (path.includes('deploy-staging-hk')) return { workflow_runs: [] };
      if (path.includes('/artifacts')) {
        assert.equal(event, 'push');
        return artifacts(impact('solo'));
      }
      return history()(path);
    };
    await route(run, 'dashboard', lookup, () => assert.fail('unexpected wait'));
    matchEvidence(run, 'dashboard', { ...evidence, api: { sha: 'a'.repeat(40) } }, 51900000000, lookup);
  }
});

test('the first automatic run owns the attempt, including when the duplicate obtains the lock first', () => {
  const lookup = history([{ id: 51900000000, display_title: 'Staging 51890992824/1' }]);
  assert.throws(() => matchEvidence(api, 'api', evidence.api, 51900000001, lookup), /Duplicate/);
  matchEvidence(api, 'api', evidence.api, 51900000000, lookup);
  matchEvidence(dashboard, 'dashboard', evidence, 51900000001, lookup);
});

const workflow = name => JSON.parse(execFileSync('python3', [
  '-c', 'import sys,json,yaml; d=yaml.safe_load(open(sys.argv[1])); d["on"]=d.pop(True,d.get("on")); print(json.dumps(d))',
  fileURLToPath(new URL(`../../../.github/workflows/${name}.yml`, import.meta.url)),
]));
const dispatch = workflow('staging-business-verification');
const group = 'zenithjoy-hk-dashboard-business-verification';

for (const [target, prefix, deployment] of [
  ['api', 'hz-api', 'deploy-staging-hk'],
  ['dashboard', 'dashboard', 'deploy-dashboard-staging'],
]) {
  test(`${target} uses the protected verifier and queues behind shared tenant work`, () => {
    const caller = dispatch.jobs[target];
    assert.equal(caller.uses, `./.github/workflows/${prefix}-release-verification.yml`);
    assert.equal(caller.with.sha, '${{ github.event.workflow_run.head_sha }}');
    assert.equal(caller.needs, 'source');
    assert.equal(caller.if, `needs.source.outputs.target == '${target}'`);
    assert.ok(dispatch.on.workflow_run.workflows.includes(workflow(deployment).name));
    assert.equal(caller['continue-on-error'], undefined);
    const job = workflow(`${prefix}-release-verification`).jobs.verification;
    assert.deepEqual(job.concurrency, { group, 'cancel-in-progress': false, queue: 'max' });
    const guard = job.steps.findIndex(s => s.run?.includes(`staging-trigger.mjs ${target} `));
    assert.ok(guard > job.steps.findIndex(s => s.id === 'stage'));
    assert.equal(job.steps[guard].if, "github.event_name == 'workflow_run'");
    assert.ok(guard < job.steps.findIndex(s => s.env?.STAGING_ACCEPTANCE_PASSWORD));
  });
}

test('a new deployment attempt needs its own evidence even when the SHA is unchanged', async () => {
  const rerun = { ...api, run_attempt: 2 };
  const current = path => path.includes('deploy-staging-hk') ? { workflow_runs: [rerun] } : history()(path);
  await assert.rejects(route(api, 'api', current), /changed/);
  await route(rerun, 'api', current);
  assert.throws(() => matchEvidence(rerun, 'api', evidence.api, 51900000000, current), /changed/);
  matchEvidence(rerun, 'api', coordinates(rerun), 51900000000, current);
});

test('both guards require unique live impact evidence for this deployment attempt', async () => {
  const rerun = { ...dashboard, run_attempt: 2 };
  const solo = impact('solo', rerun);
  for (const page of [
    artifacts(), artifacts(impact()), artifacts({ ...solo, expired: true }),
    artifacts({ ...solo, workflow_run: { id: dashboard.id, head_sha: before } }),
    artifacts({ ...solo, name: solo.name.replace(before, '0'.repeat(40)) }),
    artifacts(solo, impact('api', rerun)), { ...artifacts(solo), total_count: 2 },
  ]) {
    const lookup = path => {
      if (path.includes('/artifacts')) return page;
      if (path.includes('deploy-dashboard')) return { workflow_runs: [rerun] };
      return history()(path);
    };
    await assert.rejects(route(rerun, 'dashboard', lookup), /impact/i);
    assert.throws(() => matchEvidence(rerun, 'dashboard',
      { ...evidence, dashboard: coordinates(rerun) }, 51900000000, lookup), /impact/i);
  }
});

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'staging-impact-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'cp-01010000-push-fixture');
  function commit(path, content = path) {
    mkdirSync(join(cwd, path, '..'), { recursive: true });
    writeFileSync(join(cwd, path), content);
    git('add', path);
    git('-c', 'user.email=test@example.org', '-c', 'user.name=test', 'commit', '-qm', path);
    return git('rev-parse', 'HEAD');
  }
  function invoke(target, before, after, { payload, env, mode = 'plan' } = {}) {
    const event = join(cwd, 'event.json');
    const output = join(cwd, 'output');
    const ref = 'refs/heads/main';
    const run = target === 'api' ? api : dashboard;
    writeFileSync(event, JSON.stringify({ before, after, ref, repository, ...payload }));
    writeFileSync(output, '');
    const args = mode === 'plan' ? ['plan', target] : ['impact'];
    execFileSync(process.execPath, [fileURLToPath(new URL('../staging-trigger.mjs', import.meta.url)), ...args], {
      cwd, stdio: 'pipe', env: { PATH: process.env.PATH, GITHUB_EVENT_PATH: event, GITHUB_OUTPUT: output,
        GITHUB_EVENT_NAME: 'push', GITHUB_SHA: after, GITHUB_RUN_ID: '123', GITHUB_RUN_ATTEMPT: '2',
        GITHUB_REF: ref, GITHUB_REPOSITORY: REPO, GITHUB_WORKFLOW_REF: `${REPO}/${run.path}@${ref}`,
        GITHUB_WORKFLOW_SHA: after, ...env },
    });
    return readFileSync(output, 'utf8').trim();
  }
  return { commit, invoke };
}

test('deployment records the whole push even when the last commit only touches Dashboard', t => {
  const { commit, invoke } = fixture(t);
  const start = commit('README.md');
  const middle = commit('apps/api/main.ts');
  const after = commit('apps/dashboard/index.ts');
  for (const [base, kind] of [[start, 'api'], [middle, 'solo']]) {
    assert.equal(invoke('dashboard', base, after, { mode: 'impact' }), `name=staging-impact-123-2-${base}-${after}-${kind}`);
  }
});

test('only a verified push of offline commands avoids both deploys, and mixed inputs keep the right targets', t => {
  const { commit, invoke } = fixture(t);
  const start = commit('package.json', JSON.stringify({ scripts: { 'product-map:check': 'node scripts/product-map/cli.mjs check' } }));
  const offline = commit('package.json', '{"scripts":{}}');
  for (const target of ['api', 'dashboard']) {
    assert.equal(invoke(target, start, offline), 'deploy=false');
    assert.equal(invoke(target, start, offline, { env: { GITHUB_EVENT_NAME: 'workflow_dispatch' } }), 'deploy=true');
  }
  for (const patch of [
    { env: { GITHUB_WORKFLOW_SHA: start } }, { env: { GITHUB_REPOSITORY: 'a/fork' } },
    { env: { GITHUB_WORKFLOW_REF: `${REPO}/${api.path}@refs/heads/main` } },
    { env: { GITHUB_REF: 'refs/heads/other' } }, { payload: { repository: { full_name: 'a/fork' } } },
    { payload: { before: '0'.repeat(40) } }, { payload: { before: sha } }, { payload: { before: start.slice(0, 7) } },
    { payload: { after: start } }, { payload: { forced: true } },
  ]) assert.equal(invoke('dashboard', start, offline, patch), 'deploy=true');
  assert.equal(invoke('dashboard', start, offline, { mode: 'impact', env: { GITHUB_WORKFLOW_SHA: start } }),
    'name=staging-impact-123-2-unknown');
  const mixed = commit('apps/dashboard/src/main.ts');
  assert.equal(invoke('dashboard', start, offline), 'deploy=true');
  assert.equal(invoke('dashboard', start, mixed), 'deploy=true');
  assert.equal(invoke('api', start, mixed), 'deploy=false');
  assert.equal(invoke('dashboard', start, mixed, { mode: 'impact' }), `name=staging-impact-123-2-${start}-${mixed}-solo`);
  const locked = commit('package-lock.json');
  for (const target of ['api', 'dashboard']) assert.equal(invoke(target, start, locked), 'deploy=true');
  assert.equal(invoke('dashboard', start, locked, { mode: 'impact' }), `name=staging-impact-123-2-${start}-${locked}-api`);
});

test('Dashboard publishes only the impact marker for push attempts', () => {
  const { steps } = workflow('deploy-dashboard-staging').jobs['deploy-staging-dashboard'];
  assert.equal(steps.find(step => step.uses?.startsWith('actions/checkout@')).with['fetch-depth'], 0);
  const record = steps.find(step => step.id === 'impact');
  const upload = steps.find(step => step.with?.name === '${{ steps.impact.outputs.name }}');
  assert.match(record.run, /staging-trigger\.mjs impact/);
  assert.equal(record.if, "github.event_name == 'push'");
  assert.equal(upload.if, record.if);
  assert.equal(upload.with.path, '${{ runner.temp }}/staging-impact.txt');
});

test('API tests outside the image skip staging only for a verified push without build inputs', t => {
  const { commit, invoke } = fixture(t);
  const start = commit('README.md');
  const tests = commit('apps/api/tests/ws1/wechat-rpa-handler.test.ts');
  assert.equal(invoke('api', start, tests), 'deploy=false');
  assert.equal(invoke('api', start, tests, { payload: { forced: true } }), 'deploy=true');
  assert.equal(invoke('api', start, tests, { env: { GITHUB_EVENT_NAME: 'workflow_dispatch' } }), 'deploy=true');
  const dashboardChange = commit('apps/dashboard/src/main.ts');
  assert.equal(invoke('dashboard', start, dashboardChange, { mode: 'impact' }),
    `name=staging-impact-123-2-${start}-${dashboardChange}-solo`);
  const source = commit('apps/api/src/index.ts');
  const last = commit('apps/api/tests/another.test.ts');
  assert.equal(invoke('api', dashboardChange, last), 'deploy=true');
  assert.equal(invoke('api', source, last), 'deploy=false');
  assert.equal(invoke('api', source, commit('package-lock.json')), 'deploy=true');
});
