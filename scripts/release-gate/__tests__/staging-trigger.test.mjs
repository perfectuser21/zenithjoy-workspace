import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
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
const history = (runs = []) => path => {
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
