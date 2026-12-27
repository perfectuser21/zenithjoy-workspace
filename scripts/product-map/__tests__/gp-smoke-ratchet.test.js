import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { parse } from 'yaml';

const workflow = new URL('../../../.github/workflows/ci-l2-consistency.yml', import.meta.url);
const gate = parse(readFileSync(workflow, 'utf8')).jobs['l2-passed'];

test('L2 requires successful workflow contracts even if the job was skipped', () => {
  const job = 'product-map-contract';
  assert.ok(gate.needs.includes(job));
  assert.equal(gate.if, 'always()');
  for (const result of ['success', 'failure', 'cancelled', 'skipped']) {
    const script = gate.steps[0].run.replace(/\$\{\{ needs\.([\w-]+)\.result \}\}/g,
      (_, id) => id === job ? result : 'success');
    const run = spawnSync('bash', ['-e', '-c', script], { encoding: 'utf8' });
    assert.equal(run.status, result === 'success' ? 0 : 1, run.stdout + run.stderr);
  }
});
