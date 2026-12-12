import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadContractsFromDisk, validateContracts } from '../../../scripts/product-map/contracts-lib.mjs';
import { planFor } from '../../../scripts/product-map/wf-plan.mjs';

const workflows = {
  douyin_video_discovery: ['preflight', 'collect_videos', 'cleanup'],
  douyin_video_processing: ['preflight', 'dedup', 'qualification', 'collection', 'cleanup'],
  douyin_comment_scoring: ['scoring', 'mark_leads'],
  douyin_lead_outreach: ['preflight', 'send_dm', 'write_back', 'cleanup'],
};

test('四流程仍归同一智能获客能力，但Foundation必须走原API而非旧wf-plan', () => {
  const ctx = loadContractsFromDisk();
  assert.deepEqual(validateContracts(ctx), []);
  for (const [key, slots] of Object.entries(workflows)) {
    const doc = ctx.contracts[key];
    assert.ok(doc, `缺正式契约: ${key}`);
    assert.equal(doc.capability, 'keyword_acquisition');
    assert.equal(doc.brain_workflow_key, key);
    const plan = planFor(ctx, key);
    assert.equal(doc.runtime.kind,'commander-foundation-v1');
    assert.deepEqual(doc.activities.map(a=>a.key||a.ref.split('.').at(-1)),slots);
    assert.equal(plan.ok,false);
    assert.match(plan.errors.join('\n'),/FOUNDATION_API_ONLY/);
    assert.deepEqual(plan.activities,[]);
    assert.equal(plan.env,undefined,'拒绝不得附可执行旧runner');
  }
});
