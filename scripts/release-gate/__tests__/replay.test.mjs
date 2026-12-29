import test from 'node:test';
import assert from 'node:assert/strict';
import { affected, inspect, replay } from '../replay.mjs';
import { REPO, releaseContract } from '../acceptance-record.mjs';

const sha = 'f'.repeat(40);

test('文档、CI、测试不要求部署；混合改动覆盖所有目标', () => {
  assert.deepEqual(affected(['docs/a.md', 'scripts/ci/build.mjs', '.github/workflows/ci.yml',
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
    assert.match(api.formal.reason, refs.api ? /端点不可用/ : /缺 Brain 验收 run_key/);
  }
  assert.deepEqual(calls, ['/api/brain/acceptance/runs/original']);
});

test('普通回放只展示同次 API、Dashboard 及配套后端的业务工件', async () => {
  const api = { sha, run_id: 11, run_attempt: 2 };
  const dashboard = { sha, run_id: 12, run_attempt: 3 };
  const stagingApi = path => {
    if (path.includes('/compare/')) return { status: 'identical' };
    if (path.includes('/artifacts?')) return { artifacts: [{
      id: 1, name: 'hk-api-candidate-11-2', expired: false, workflow_run: { id: 11, head_sha: sha },
    }] };
    const frontend = path.includes('deploy-dashboard-staging.yml') || path.includes('/runs/12/');
    const { run_id, run_attempt } = frontend ? dashboard : api;
    const run = { run_attempt, head_sha: sha, head_branch: 'main', status: 'completed', conclusion: 'success' };
    if (path.includes('/jobs?')) return { total_count: 1, jobs: [{
      ...run, run_id, name: frontend ? 'deploy-staging-dashboard' : '部署候选到 HK 常驻 staging :5201（不碰生产 :5200）',
    }] };
    return { workflow_runs: [{ ...run, id: run_id, repository: { full_name: REPO }, event: 'push',
      path: '.github/workflows/' + (frontend ? 'deploy-dashboard-staging.yml' : 'deploy-staging-hk.yml') }] };
  };
  for (const target of ['api', 'dashboard']) {
    const staging = target === 'api' ? { api } : { api, dashboard };
    const check = async saved => {
      const report = await replay(sha, [target], {}, {
        stagingApi, fetchImpl: async () => Response.json({ sha }),
        request: async () => { throw Error('Brain HTTP 404'); },
        discover: async () => ({ staging: saved, artifact_id: 34, observations: { topics: { total: 2 } } }),
      });
      const evidence = report.targets[target];
      assert.deepEqual(report.pending, [target]);
      assert.equal(evidence.stage, 'deployed');
      assert.equal(evidence.formal.verified, false);
      return evidence.history;
    };
    assert.equal((await check(staging)).observations.topics.total, 2);
    for (const name of Object.keys(staging)) {
      for (const change of [{ run_attempt: 1 }, { run_id: 33 }, { sha: 'b'.repeat(40) }]) {
        const rejected = await check({ ...staging, [name]: { ...staging[name], ...change } });
        assert.deepEqual(rejected, { pending: '业务工件与预发版本、运行或尝试不符' });
      }
    }
  }
});

test('缺少历史工件或验收原件时不伪造检查，不将缺键报告为路由失效', async () => {
  const calls = [];
  const report = await replay(sha, ['dashboard'], { dashboard: '../bad' }, {
    fetchImpl: async () => new Response(null, { status: 503 }),
    request: async path => {
      calls.push(path);
      throw Error('Brain HTTP 404');
    },
    discover: async () => { throw Error('缺可信业务工件'); },
  });
  const { dashboard } = report.targets;
  assert.deepEqual(report.pending, ['dashboard']);
  assert.deepEqual(dashboard.history, { pending: '缺可信业务工件' });
  assert.equal(dashboard.formal.run_key, 'invalid');
  assert.deepEqual(calls, []);
  assert.match(dashboard.formal.reason, /run_key 无效/);
  assert.equal(dashboard.formal.original, 'not_requested');
});

test('已退役的预发任务参数在任何读取前拒绝，不能回落到有效 run_key', async () => {
  const id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  const names = ['api', 'dashboard'];
  const keys = { api: 'original', dashboard: 'original' };
  const calls = [];
  const read = async (...args) => calls.push(args);
  const staging = { api: read, dashboard: read };
  const retired = /预发任务回放已退役/;
  for (const refs of [
    { staging_task_id: id }, { staging_acceptance_task_ids: { api: id } },
    { ...keys, staging_task_id: id, staging_acceptance_task_ids: { dashboard: id } },
    { ...keys, staging_task_id: null }, { ...keys, staging_acceptance_task_ids: undefined },
  ]) {
    await assert.rejects(replay(sha, names, refs, {
      request: read, fetchImpl: read, stagingApi: read, discover: read,
    }), retired);
    await assert.rejects(inspect(sha, names, refs, read, staging), retired);
  }
  await assert.rejects(inspect(sha, names, keys, read, staging, undefined, { task: { id } }), retired);
  assert.deepEqual(calls, []);
});
