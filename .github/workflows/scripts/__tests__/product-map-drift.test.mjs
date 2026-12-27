import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, writeFileSync, rmSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {resolve} from 'node:path';
import YAML from 'yaml';
import {createContractsFixture} from '../../../../scripts/product-map/__tests__/helpers/cli-fixture.js';

const workflow = YAML.parse(readFileSync(new URL('../../ci-l2-consistency.yml', import.meta.url), 'utf8'));
const command = workflow.jobs['product-map-contract'].steps.find(step => step.name === 'Check workflow contract drift').run;
function run(t, mutate) {
  const root = createContractsFixture();
  t.after(() => rmSync(root, {recursive: true, force: true}));
  if (mutate) mutate(root);
  return spawnSync('bash', ['-e', '-o', 'pipefail', '-c', command], {cwd: root, encoding: 'utf8'});
}
test('real L2 drift step accepts the checked-in matching contracts', t => {
  const result = run(t);
  assert.equal(result.status, 0, result.stdout + result.stderr);
});
test('real L2 step rejects stale contracts before generation can conceal drift', t => {
  const result = run(t, root => {
    const path = resolve(root, 'product-map/generated/contracts.json');
    const document = JSON.parse(readFileSync(path, 'utf8'));
    delete document.capabilities.douyin_video_processing;
    writeFileSync(path, JSON.stringify(document, null, 2) + '\n');
  });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout + result.stderr, /drift/i);
});
