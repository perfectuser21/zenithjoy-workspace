import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createContractsFixture } from './helpers/cli-fixture.js';

test('workflow npm commands leave historical API snapshots untouched', t => {
  const root = createContractsFixture();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const snapshot = resolve(root, 'product-map/generated/product-map.json');
  const bytes = 'unreadable historical snapshot';
  writeFileSync(snapshot, bytes);
  for (const command of ['validate', 'generate', 'check']) {
    const result = spawnSync('npm', ['run', 'workflow-contracts:' + command], { cwd: root, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(readFileSync(snapshot, 'utf8'), bytes);
  }
});
