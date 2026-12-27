import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createContractsFixture } from './helpers/cli-fixture.js';

test('workflow contract CLI does not recreate or overwrite retired classification snapshots', t => {
  const root = createContractsFixture();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const snapshot = resolve(root, 'product-map/generated/product-map.json');
  for (const previous of [null, 'unreadable historical snapshot']) {
    if (previous !== null) writeFileSync(snapshot, previous);
    for (const command of ['validate', 'generate', 'check']) {
      const result = spawnSync(process.execPath, ['scripts/product-map/cli.mjs', command], { cwd: root, encoding: 'utf8' });
      assert.equal(result.status, 0, result.stdout + result.stderr);
      if (previous === null) assert.equal(existsSync(snapshot), false);
      else assert.equal(readFileSync(snapshot, 'utf8'), previous);
    }
  }
});
