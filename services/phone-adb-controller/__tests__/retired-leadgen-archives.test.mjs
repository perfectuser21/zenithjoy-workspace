import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

test('retired workflow archives cannot reintroduce the old business executors', () => {
  for (const directory of ['profiles', 'sources']) {
    for (const id of ['101', '101-lightweight', '101-single-check', '102', '103', '104']) {
      assert.equal(existsSync(new URL(`../leadgen-foundation/${directory}/${id}.json`, import.meta.url)), false);
    }
  }
});

test('shared speech recognition source remains available', () => {
  const source = JSON.parse(readFileSync(new URL('../leadgen-foundation/sources/asr.json', import.meta.url), 'utf8'));
  assert.ok(source && typeof source === 'object');
});

test('retired workflow maintenance cannot return in the deployment manifest', () => {
  const deploy = readFileSync(new URL('../deploy.sh', import.meta.url), 'utf8');
  for (const file of ["qualification-maintenance-adb-recovery.mjs", "qualification-maintenance-beforejudge.mjs", "qualification-maintenance-bytes.mjs", "qualification-maintenance-candidate.mjs", "qualification-maintenance-close.mjs", "qualification-maintenance-commander.mjs", "qualification-maintenance-device.py", "qualification-maintenance-domain.mjs", "qualification-maintenance-effects.mjs", "qualification-maintenance-host.py", "qualification-maintenance-journal.mjs", "qualification-maintenance-mmv.mjs", "qualification-maintenance-mmv.py", "qualification-maintenance-original.mjs", "qualification-maintenance-pg.mjs", "qualification-maintenance-processes.mjs", "qualification-maintenance-proof.mjs", "qualification-maintenance-role-diagnostics.py", "qualification-maintenance-runtime.mjs", "qualification-maintenance-service.mjs", "qualification-maintenance-transport.mjs", "qualification-maintenance.mjs"]) {
    assert.equal(existsSync(new URL(`../${file}`, import.meta.url)), false, file);
    assert.equal(deploy.includes(file), false, file);
  }
});

test('retired workflow host and qualification overlay stay removed', () => {
  for (const file of ['activity-host-tools.py', 'qualification-agent-overlay.mjs']) {
    assert.equal(existsSync(new URL(`../${file}`, import.meta.url)), false, file);
  }
});

test('retired discovery and phone actions are not deployed', () => {
  const deploy = readFileSync(new URL('../deploy.sh', import.meta.url), 'utf8');
  for (const file of ['leadgen-discovery-action.mjs', 'leadgen-phone-action.mjs']) {
    assert.equal(existsSync(new URL(`../${file}`, import.meta.url)), false, file);
    assert.equal(deploy.includes(file), false, file);
  }
});

test('retired workflow runner adapter is absent from source and deployment', () => {
  const file='leadgen-runner-adapter.mjs';
  assert.equal(existsSync(new URL(`../${file}`, import.meta.url)), false);
  assert.equal(readFileSync(new URL('../deploy.sh', import.meta.url), 'utf8').includes(file), false);
  assert.equal(existsSync(new URL('../activity-commander.mjs', import.meta.url)), false);
});

test('shared runtime does not import the retired lead-generation acceptance handler', () => {
  assert.equal(existsSync(new URL('../runtime-definition.mjs',import.meta.url)), false);
  assert.equal(existsSync(new URL('../control-acceptance-tools.mjs',import.meta.url)), false);
  assert.equal(readFileSync(new URL('../deploy.sh',import.meta.url),'utf8').includes('control-acceptance-tools.mjs'), false);
});

test('old workflow commander and fixed phone scopes cannot enter deployment', () => {
  const names=['activity-commander.mjs','activity-skill-executor.mjs','activity-skill-parent-loop.mjs','activity-skill-recovery.mjs','leadgen-skill-agent.mjs','leadgen-agent-tools.mjs','leadgen-agent-artifacts.mjs','commander-bounded-owner.mjs','commander-owner-state.mjs','commander-owner-reconcile.mjs','collection-phone-scope.mjs','discovery-phone-scope.mjs','public-code-preflight.mjs'];
  const deploy=readFileSync(new URL('../deploy.sh',import.meta.url),'utf8');
  for(const file of names) {
    assert.equal(existsSync(new URL(`../${file}`,import.meta.url)),false,file);
    assert.equal(deploy.includes(file),false,file);
  }
});

test('retired lead-generation activity broker cannot be deployed', () => {
  const deploy=readFileSync(new URL('../deploy.sh',import.meta.url),'utf8');
  for(const file of ['activity-skill-broker-client.mjs','activity-skill-broker.mjs','activity-skill-primary-broker.mjs','activity-skill-tool.mjs']) {
    assert.equal(existsSync(new URL(`../${file}`,import.meta.url)),false,file);
    assert.equal(deploy.includes(file),false,file);
  }
});

test('retired legacy preflight and reopen executors do not ship', () => {
  const deploy=readFileSync(new URL('../deploy.sh',import.meta.url),'utf8');
  for(const file of ['maintenance-reopen-host.py','maintenance-reopen-gate.py','maintenance-reopen-proof.py','native-preflight-quarantine-review.mjs','native-preflight-quarantine-evidence.mjs','native-preflight-quarantine-lock.py']) {
    assert.equal(existsSync(new URL(`../${file}`,import.meta.url)),false,file);
    assert.equal(deploy.includes(file),false,file);
  }
  const source=readFileSync(new URL('../device-epoch-fence-controller.mjs',import.meta.url),'utf8');
  assert.equal(source.includes('leadgen-handlers.mjs'),false);
  assert.match(source,/FENCE_LEGACY_ROUTE_RETIRED/);
});

test('retired legacy device route fails closed while shared device services remain importable', async () => {
  const legacy=await import('../device-epoch-fence-controller.mjs');
  assert.throws(()=>legacy.verifyLegacyControllerSource('/unused'),/FENCE_LEGACY_ROUTE_RETIRED/);
  const shared=await import('../device-epoch-fence-central.mjs');
  assert.ok(Object.keys(shared).length>0);
});

test('retired lead-generation actions are absent from source and deployment', () => {
  const deploy=readFileSync(new URL('../deploy.sh',import.meta.url),'utf8');
  for(const file of ['leadgen-video-action.mjs','leadgen-scoring-handler.mjs','leadgen-discovery.mjs','leadgen-outreach.mjs']) {
    assert.equal(existsSync(new URL(`../${file}`,import.meta.url)),false,file);
    assert.equal(deploy.includes(file),false,file);
  }
});

test('retired foundation assembly and collection stop sources are absent', () => {
  for(const file of ['freeze.mjs','context.mjs','collection-stop.mjs'])
    assert.equal(existsSync(new URL(`../leadgen-foundation/${file}`,import.meta.url)),false,file);
});

test('retired per-video 102 executor is absent from source and deployment', () => {
  const file='process-queued-video.sh';
  assert.equal(existsSync(new URL(`../${file}`,import.meta.url)),false);
  assert.equal(readFileSync(new URL('../deploy.sh',import.meta.url),'utf8').includes(file),false);
});

test('retired scoring execution and incident-specific recovery are absent', () => {
  const deploy=readFileSync(new URL('../deploy.sh',import.meta.url),'utf8');
  for(const file of ['registered-activity/scoring-data.mjs','leadgen-agent-score.js','leadgen-response-recovery.js','leadgen-legacy-score-recovery.js']) {
    assert.equal(existsSync(new URL(`../${file}`,import.meta.url)),false,file);
    assert.equal(deploy.includes(file),false,file);
  }
});

test('retired workflow-specific partial and incident recovery scripts stay absent', () => {
  const deploy=readFileSync(new URL('../deploy.sh',import.meta.url),'utf8');
  for(const file of ['qualification-quarantine-recovery-102n.js','qualification-quarantine-recovery-102n-authority.js','single-video-recovery.js','single-video-recovery-authority.js','single-video-recovery-0353.js','single-video-recovery-0353-authority.js','producer-pending-claim.js','leadgen-comment-admission.js','leadgen-comment-admission-authority.js']) {
    assert.equal(existsSync(new URL(`../${file}`,import.meta.url)),false,file);
    assert.equal(deploy.includes(file),false,file);
  }
});

test('shared digest-only modules do not depend on the old workflow runtime', () => {
  for(const file of ['epoch-source-compatibility.mjs','public-preflight-route.mjs'])
    assert.equal(existsSync(new URL(`../${file}`,import.meta.url)),false,file);
  for(const file of ['maintenance-install-backend.mjs','qualification-maintenance-database.mjs','qualification-maintenance-authority.mjs','bilibili-verify-worker.mjs']) {
    const source=readFileSync(new URL(`../${file}`,import.meta.url),'utf8');
    assert.equal(source.includes("from './runtime-definition.mjs'"),false,file);
    assert.ok(source.includes("from './canonical-json.mjs'"),file);
  }
});

test('shared frozen snapshot readers do not depend on old workflow runtime', () => {
  assert.equal(existsSync(new URL('../collection-acceptance-probe.mjs',import.meta.url)),false);
  for(const file of ['foundation-epoch-run.mjs']) {
    const source=readFileSync(new URL(`../${file}`,import.meta.url),'utf8');
    assert.equal(source.includes("from './runtime-definition.mjs'"),false,file);
    assert.ok(source.includes("from './canonical-json.mjs'"),file);
  }
});

test('shared frozen snapshot reader retains digest and tamper checks', async t => {
  const {mkdtempSync,writeFileSync,rmSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {digest,readFrozen}=await import('../canonical-json.mjs');
  const dir=mkdtempSync(join(tmpdir(),'frozen-snapshot-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  writeFileSync(join(dir,'item.txt'),'original');
  const body={files:{'item.txt':digest('original')}};
  writeFileSync(join(dir,'run-definition.json'),JSON.stringify({...body,snapshot_sha256:digest(body)}));
  assert.deepEqual(readFrozen(dir).files,body.files);
  writeFileSync(join(dir,'item.txt'),'changed');
  assert.throws(()=>readFrozen(dir),/冻结文件digest不符/);
});

test('generic ADB address parsing does not import the old workflow runtime', () => {
  for(const file of ['native-phone-adb-read.mjs','native-phone-command-source.mjs']) {
    const source=readFileSync(new URL(`../${file}`,import.meta.url),'utf8');
    assert.equal(source.includes('runtime-definition.mjs'),false,file);
    assert.ok(source.includes('canonical-json.mjs'),file);
  }
});

test('retired workflow-specific preflight, PG adapter and budget helper stay absent', () => {
  const deploy=readFileSync(new URL('../deploy.sh',import.meta.url),'utf8');
  for(const file of ['public-domain-pg.mjs','public-code-preflight-io.mjs','workflow-101-manifest-budget.mjs','raw-turn-budget.mjs']) {
    assert.equal(existsSync(new URL(`../${file}`,import.meta.url)),false,file);
    assert.equal(deploy.includes(file),false,file);
  }
});

test('retired workflow-only public authority and producer admission are absent', () => {
  const deploy=readFileSync(new URL('../deploy.sh',import.meta.url),'utf8');
  for(const file of ['skill-public-authority.mjs','public-domain-upstream.mjs','phone-operation-admission.mjs','phone-scope-admission.mjs']) {
    assert.equal(existsSync(new URL(`../${file}`,import.meta.url)),false,file);
    assert.equal(deploy.includes(file),false,file);
  }
});

test('retired 101 and 102 preflight scope does not return through the generic receipt runtime', () => {
  const file='preflight-control-scope.mjs';
  assert.equal(existsSync(new URL(`../${file}`,import.meta.url)),false);
  assert.equal(readFileSync(new URL('../deploy.sh',import.meta.url),'utf8').includes(file),false);
  assert.equal(existsSync(new URL('../runtime-receipts.mjs',import.meta.url)),false);
});

test('retired Douyin UI macros and hard-coded visual execution layer stay absent', () => {
  const deploy=readFileSync(new URL('../deploy.sh',import.meta.url),'utf8');
  for(const file of ['native-phone-search-macros.mjs','native-phone-search-step.py','native-phone-link-macros.mjs','native-phone-link-step.py','native-phone-ui.mjs','native-phone-ui-step.py','native-phone-vision.mjs','native-phone-vision-step.py','native-phone-local-producer.mjs']) {
    assert.equal(existsSync(new URL(`../${file}`,import.meta.url)),false,file);
    assert.equal(deploy.includes(file),false,file);
  }
});

test('retired preset profile-card UI scripts stay absent', () => {
  const deploy=readFileSync(new URL('../deploy.sh',import.meta.url),'utf8');
  for(const file of ['profile-card-link.sh','profile-card-link.py','profile-card-link-evidence.js']) {
    assert.equal(existsSync(new URL(`../${file}`,import.meta.url)),false,file);
    assert.equal(deploy.includes(file),false,file);
  }
});
