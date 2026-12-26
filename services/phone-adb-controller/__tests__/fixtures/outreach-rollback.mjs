import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {parse} from 'yaml';

export function outreachRollback() {
  const root = new URL('../../../../', import.meta.url);
  const pin = new URL('product-map/contracts/variants/douyin_lead_outreach.rollback.json', root);
  const {revision} = JSON.parse(readFileSync(pin));
  assert.match(revision, /^[a-f0-9]{40}$/);
  const raw = execFileSync('git', ['--no-replace-objects', 'show', revision + ':product-map/contracts/douyin_lead_outreach.yaml'],
    {cwd: root, encoding: 'utf8'});
  const doc = parse(raw);
  assert.equal(doc.contract_key, 'douyin_lead_outreach');
  assert.deepEqual(doc.activities.map(a => a.key), ['preflight', 'send_dm', 'write_back', 'cleanup']);
  return doc;
}
