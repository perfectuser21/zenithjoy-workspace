import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import YAML from 'yaml';

const apiDir = fileURLToPath(new URL('../../', import.meta.url));
const manifest = createRequire(import.meta.url).resolve('vitest/package.json');
const vitest = resolve(dirname(manifest), JSON.parse(readFileSync(manifest, 'utf8')).bin.vitest);
const spec = 'tests/integration/acquisition-cancel-uuid-agent.integration.test.ts';
function selected(config) {
  const result = spawnSync(process.execPath, [vitest, 'list', '--config', config, '--filesOnly', '--passWithNoTests', spec], { cwd: apiDir, encoding: 'utf8', timeout: 30000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return result.stdout.split(/\r?\n/).filter(Boolean);
}

test('legacy config excludes cancellation contract while required real PostgreSQL config selects it', () => {
  assert.ok(!selected('vitest.integration.config.ts').includes(spec));
  assert.deepEqual(selected('vitest.business-pg.config.ts'), [spec]);
  const workflow = YAML.parse(readFileSync(new URL('../../../../.github/workflows/ci-l4-integration.yml', import.meta.url), 'utf8'));
  const job = workflow.jobs['api-integration-test'];
  const guard = job.steps.find(s => s.run?.includes('node --test tests/contracts/cancel-spec-selection.test.mjs'));
  assert.ok(guard, 'selection contract must run in the integration job');
  assert.equal(guard['continue-on-error'], undefined);
  assert.equal(guard.if, undefined);
  const step = job.steps.find(s => s.run?.includes('vitest.business-pg.config.ts'));
  assert.ok(step, 'business PG test must run in the integration job');
  assert.equal(step['continue-on-error'], undefined);
  assert.equal(step.if, undefined);
  assert.equal(job['continue-on-error'], undefined);
  assert.equal(step.env.BUSINESS_PG_DISPOSABLE, '1');
  assert.ok(workflow.jobs['integration-gate'].needs.includes('api-integration-test'));
});

test('shared PostgreSQL suites run one file at a time so cleanup cannot truncate another suite', async () => {
  const { createVitest } = await import('vitest/node');
  for (const suite of [
    'integration', 'pg-contracts', 'business-pg', 'consolidated-pg', 'collab-notes',
    'org-context', 'workbench-relations', 'workbench-rollup', 'workbench-rows', 'workbench-views',
  ]) {
    const config = resolve(apiDir, `vitest.${suite}.config.ts`);
    const runner = await createVitest('test', { root: apiDir, config, watch: false });
    try {
      assert.equal(runner.config.fileParallelism, false, suite);
      assert.equal(runner.config.maxWorkers, 1, suite);
    } finally {
      await runner.close();
    }
  }
});

test('both WeChat CI test commands use the built-in default reporter', () => {
  const workflow = YAML.parse(readFileSync(new URL('../../../../.github/workflows/wechat-cs-e2e.yml', import.meta.url), 'utf8'));
  const runs = Object.values(workflow.jobs).flatMap(job => job.steps ?? [])
    .filter(step => step['working-directory'] === 'apps/api' && step.run?.startsWith('npx vitest run'));
  assert.equal(runs.length, 2);
  const selectedFiles = new Set();
  for (const step of runs) {
    assert.equal(step['continue-on-error'], undefined);
    const files = step.run.match(/[\w./-]+\.test\.ts\b/g) ?? [];
    assert.ok(files.length, 'a reporter check must exercise an actual suite');
    for (const file of files) selectedFiles.add(file);
    const reporter = step.run.match(/--reporter=([\w-]+)/)?.[1];
    assert.equal(reporter, 'default');
  }
  assert.ok(selectedFiles.size >= 8, 'retain the eight WeChat suites across the two commands');
});
