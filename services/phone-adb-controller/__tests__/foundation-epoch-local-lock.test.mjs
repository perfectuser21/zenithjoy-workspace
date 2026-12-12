import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { readEpochLocalHandoff } from '../device-epoch-fence-admission.mjs';

function freshLock(t) {
  const task_id = '11111111-1111-4111-8111-111111111111';
  const run_id = '22222222-2222-4222-8222-222222222222';
  const serial = 'PHYSICAL-DEVICE-1';
  const owner = 'registered-' + run_id;
  const binding_sha256='a'.repeat(64);
  const root = fs.mkdtempSync(join(fs.realpathSync(tmpdir()), 'foundation-fresh-lock-'));
  t.after(() => fs.rmSync(root, { recursive:true, force:true }));
  const lockPath = join(root, serial+'.lock');
  const claim = join(root, 'standalone-claims', serial, owner);
  const marker = join(lockPath, 'standalone_review_required');
  fs.mkdirSync(lockPath, { mode:0o700 });
  fs.mkdirSync(dirname(claim), { recursive:true, mode:0o755 });
  fs.writeFileSync(join(lockPath, 'owner'), owner+'\n', { mode:0o644 });
  fs.writeFileSync(marker, owner+'\n', { mode:0o644 });
  fs.writeFileSync(claim, owner+'\n', { mode:0o600 });
  const foundationHost = { task_id, run_id, local_owner:owner, binding_sha256 };
  const frozen = { phone_scope:{serial}, files:{'registered-activity-binding.json':binding_sha256}, foundation_worker:{
    protocol:'commander-foundation-v1', task_id, run_id,
  }};
  return { claim, marker, owner, lockPath, frozen, foundationHost,
    read:(overrides={})=>readEpochLocalHandoff({ lockPath, frozen, record:{}, foundationHost, ...overrides }) };
}

test('accepts the exact Foundation run fresh-lock marker and its claim', t => {
  const f=freshLock(t);
  assert.deepEqual(f.read(), {activeOwner:f.owner+'\n',activeQuarantined:false});
  assert.throws(()=>f.read({foundationHost:undefined}),/EPOCH_LOCAL_HANDOFF/);
  assert.equal(f.read({foundationHost:{...f.foundationHost,task_id:f.foundationHost.run_id}}).activeQuarantined,true);
  assert.equal(f.read({foundationHost:{...f.foundationHost,binding_sha256:'b'.repeat(64)}}).activeQuarantined,true);
  assert.equal(f.read({frozen:{...f.frozen,files:{}}}).activeQuarantined,true);
});

test('fresh-lock proof rejects missing or altered ownership and quarantine signs', async t => {
  for(const [name,alter] of [
    ['wrong owner',f=>fs.writeFileSync(join(f.lockPath,'owner'),'other-run\n')],
    ['wrong marker',f=>fs.writeFileSync(f.marker,'other-run\n')],
    ['missing marker',f=>fs.unlinkSync(f.marker)],
    ['wrong claim',f=>fs.writeFileSync(f.claim,'other-run\n')],
    ['missing claim',f=>fs.unlinkSync(f.claim)],
    ['linked claim',f=>fs.linkSync(f.claim,f.claim+'.elsewhere')],
    ['symlink marker',f=>{fs.unlinkSync(f.marker);fs.symlinkSync(f.claim,f.marker);}],
    ['quarantined',f=>fs.writeFileSync(join(f.lockPath,'standalone_quarantined'),f.owner+'\n')],
    ['preflight quarantine',f=>fs.writeFileSync(join(f.lockPath,'preflight_quarantined'),f.owner+'\n')],
    ['epoch lost',f=>fs.writeFileSync(join(f.lockPath,'epoch_fence_lost'),f.owner+'\n')],
    ['other proof',f=>fs.writeFileSync(join(f.lockPath,'preflight_proof_required'),f.owner+'\n')],
  ]){
    await t.test(name,t=>{
      const fixture=freshLock(t);
      alter(fixture);
      assert.equal(fixture.read().activeQuarantined,true);
    });
  }
});
