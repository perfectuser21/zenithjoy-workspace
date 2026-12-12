import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {loadContractsFromDisk} from '../contracts-lib.mjs';
import {planFor} from '../wf-plan.mjs';

test('Foundation workflows do not generate legacy runner plans or step manifests', () => {
  const ctx=loadContractsFromDisk();
  const foundations=Object.entries(ctx.contracts).filter(([,contract])=>contract.runtime?.kind==='commander-foundation-v1');
  assert.ok(foundations.length>0);
  for(const [key] of foundations) for(const suffix of ['.plan','.steps.json']) {
    assert.equal(existsSync(new URL(`../../../services/phone-adb-controller/plans/${key}${suffix}`,import.meta.url)),false,key+suffix);
  }
  assert.equal(ctx.contracts.keyword_acquisition.lifecycle,'retired');
  assert.equal(existsSync(new URL('../../../services/phone-adb-controller/plans/keyword_acquisition.plan',import.meta.url)),false);
  assert.deepEqual(planFor(ctx,'keyword_acquisition').errors,['RETIRED_WORKFLOW_PLAN']);
});
