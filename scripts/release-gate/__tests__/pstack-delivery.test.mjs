import test from 'node:test';
import assert from 'node:assert/strict';
import { affected, criterion, inspect, replay, reserve } from '../../pstack-delivery.mjs';
import { REPO, releaseContract } from '../acceptance-record.mjs';

const sha = 'f'.repeat(40);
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
  assert.equal(reserve(task, [], {}, true), false);
  assert.throws(() => reserve(task, ['phone'], {}, true), /缺冻结/);
  acceptance.push(criterion);
  assert.equal(reserve(task, ['phone'], {}, true), true);
  const early = { dod_evidence: { [criterion]: sha } };
  for (const candidate of [true, false]) {
    assert.throws(() => reserve(task, ['phone'], early, candidate), /自行绑定/);
  }
  task.result.ship_candidate = early;
  assert.throws(() => reserve(task, ['phone'], {}, true), /提前绑定/);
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
