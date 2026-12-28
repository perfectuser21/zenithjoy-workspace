import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { matchesGlob } from 'node:path';
import test from 'node:test';
import { affected } from '../../release-gate/replay.mjs';

const workflows = ['deploy-staging-hk', 'deploy-dashboard-staging'].map(name => {
  const file = `.github/workflows/${name}.yml`;
  const workflow = JSON.parse(execFileSync('python3', ['-c', `
import json, sys, yaml
print(json.dumps(yaml.load(open(sys.argv[1]), Loader=yaml.BaseLoader)))
`, file]));
  test(`${name} keeps staging restricted to main`, () => {
    assert.deepEqual(workflow.on.push.branches, ['main']);
    assert.deepEqual(workflow.concurrency, { group: name, 'cancel-in-progress': 'false', queue: 'max' });
    const plan = workflow.jobs['staging-impact'];
    assert.equal(plan.if, "github.ref == 'refs/heads/main'");
    assert.deepEqual(plan.permissions, { contents: 'read' });
    assert.equal(plan.steps[0].with['fetch-depth'], '0');
    assert.equal(plan.steps[0].with.ref, '${{ github.sha }}');
    assert.equal(plan.steps[1].run, 'node scripts/release-gate/staging-trigger.mjs plan ' +
      (name === 'deploy-staging-hk' ? 'api' : 'dashboard'));
    const job = workflow.jobs[name === 'deploy-staging-hk' ? name : 'deploy-staging-dashboard'];
    assert.equal(job.needs, 'staging-impact');
    assert.equal(job.if, "github.ref == 'refs/heads/main' && needs.staging-impact.outputs.deploy != 'false'");
    assert.equal(job.environment, 'creative-canvas-staging');
  });
  return { name, paths: workflow.on.push.paths };
});

const packages = 'scripts/security/picomatch-remediation/packages';
const cases = [
  [['deploy-staging-hk', 'deploy-dashboard-staging'], [
    'package-lock.json', 'package.json', 'tsconfig.base.json',
    'apps/api/package.json', 'apps/dashboard/package.json', 'apps/geoai/package.json', 'apps/docs/package.json',
    `${packages}/picomatch-4.0.7.patched.tgz`,
  ]],
  [['deploy-staging-hk'], [
    'apps/api/Dockerfile',
    'scripts/deploy/staging-cos-delivery.py', 'scripts/deploy/hz-api-candidate.py',
    'scripts/deploy/staging-ci-migration-proof.sh', 'scripts/deploy/staging-image-identity.py',
    'scripts/deploy/staging-measure-archive.py', 'scripts/deploy/video-tools-release.mjs',
    'deploy/docker-compose.staging-api.yml', 'scripts/deploy/hk-api-staging.sh',
    '.github/workflows/deploy-staging-hk.yml', '.github/workflows/scripts/payment-public-check.mjs',
    '.github/workflows/scripts/smoke/payment-smoke.sh',
  ]],
  [['deploy-dashboard-staging'], [
    '.github/workflows/deploy-dashboard-staging.yml', 'deploy/docker-compose.staging.yml',
    'apps/dashboard/src/App.tsx', 'deploy/nginx.staging.conf',
    'scripts/deploy/hk-dashboard-staging.sh', '.github/workflows/scripts/smoke/staging-smoke.sh',
  ]],
  [[], [
    'apps/geoai/src/components/Comments.astro', 'README.md', 'apps/geoai/nested/package.json', 'scripts/release-gate/replay.mjs',
    `${packages}/picomatch-4.0.7.upstream.tgz`, 'product-map/product-map.yaml',
    'product-map/generated/product-map.json', 'product-map/generated/contracts.json', 'product-map/generated/product-map.md',
  ]],
];

const targets = { 'deploy-staging-hk': 'api', 'deploy-dashboard-staging': 'dashboard' };

for (const { name, paths } of workflows) {
  test(`${name} 每条预发路径都有验收对照用例`, () => {
    const samples = cases.flatMap(([, files]) => files);
    for (const pattern of paths) {
      assert.ok(samples.some(file => matchesGlob(file, pattern)), pattern);
    }
  });
}

for (const [expected, files] of cases) {
  for (const file of files) {
    test(`main push changing only ${file}`, () => {
      const selected = workflows.filter(({ paths }) => paths.some(pattern => matchesGlob(file, pattern)));
      assert.deepEqual(selected.map(({ name }) => name), expected);
      assert.deepEqual(affected([file]), expected.map(name => targets[name]));
      assert.deepEqual(affected([file], { push: true }), expected.map(name => targets[name]));
    });
  }
}
