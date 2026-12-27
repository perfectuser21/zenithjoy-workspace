import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, dirname} from 'node:path';
import {spawnSync} from 'node:child_process';
import YAML from 'yaml';
import {runCodeGate} from './helpers/run-code-gate.mjs';
import {phoneWorkflowStep,captureNodeArgs} from './helpers/phone-workflow-selection.mjs';
import {isPhoneDarwinTest} from '../../../../scripts/ci/native-phone-ci-selection.mjs';

const workflow = YAML.parse(readFileSync(new URL('../../ci-l3-code.yml', import.meta.url), 'utf8'));
const standaloneTests = ['scripts/delivery-audit.test.mjs', 'scripts/sessions/report-path.test.mjs'];
const globs = [
  'services/phone-adb-controller/__tests__/*.test.mjs',
  '.github/workflows/scripts/__tests__/*.test.mjs',
  'scripts/product-map/__tests__/leadgen-workflow-skill.test.js',
  'scripts/ci/__tests__/native-103-ci-contract.test.mjs',
  ...standaloneTests,
];
const original = 'node --test ' + globs.join(' ');
const epochKey='epoch-resume-darwin-test';
const privateNative=['private-session-native.test.mjs','resume-delayed-authority-native.test.mjs','diagnostic-recovery-native.integration.test.mjs'];
const continuationNative=['device-epoch-fence-stop-continuation-native.test.mjs','device-epoch-fence-continuation-native.integration.test.mjs'];
const epochNative=['adb-private-auth.test.mjs','adb-private-supervisor.test.mjs','device-epoch-fence-resume-native.integration.test.mjs'];
function command(w = workflow) {
  return phoneWorkflowStep(w).run;
}
function validate(w) {
  const job = w.jobs['phone-workflow-test'];
  assert.equal(job.if, "needs.changes.outputs.docs_only != 'true'");assert.equal(job.needs, 'changes');
  assert.equal(job['continue-on-error'], undefined);
  assert.equal(job['timeout-minutes'], 10);
  assert.deepEqual(job.strategy, {'fail-fast': false, matrix: {shard: [1, 2, 3]}});
  const step=phoneWorkflowStep(w);assert.equal(step.if,undefined);assert.equal(step['continue-on-error'],undefined);
  const actual=captureNodeArgs(command(w));
  assert.ok(!actual.some(arg => arg.startsWith('scripts/openclaw/')));
  assert.deepEqual(actual.filter(arg=>arg.startsWith('--')),['--test','--test-shard=1/3']);
  const baseline=captureNodeArgs('node --test --test-shard=1/3 '+globs.join(' '));
  const darwinOnly=/\/native-103-(transaction|public-executor|producers)\.test\.mjs$/;
  const officialNative=['official-child-capture.integration.test.mjs','official-cli-closure.test.mjs','official-cli-quarantine.test.mjs','official-recording-producer.test.mjs'];
  const nativeJob=w.jobs['public-code-phone-darwin-test'];
  assert.equal(nativeJob['runs-on'],'macos-latest');
  assert.equal(nativeJob['timeout-minutes'],15);
  assert.equal(nativeJob.if, "needs.changes.outputs.docs_only != 'true' && needs.changes.outputs.darwin_unrelated != 'true'");assert.equal(nativeJob.needs, 'changes');assert.equal(nativeJob['continue-on-error'],undefined);
  assert.ok(w.jobs['l3-passed'].needs.includes('public-code-phone-darwin-test'));
  const nativeStep=nativeJob.steps.find(step=>step.name==='Run official child native lifecycle without platform skips');
  assert.equal(nativeStep.if,undefined);assert.equal(nativeStep['continue-on-error'],undefined);
  for(const name of officialNative)assert.ok(nativeStep.run.includes('services/phone-adb-controller/__tests__/'+name),name+' must have actual required Darwin coverage');
  for(const name of epochNative)assert.ok(!nativeStep.run.includes(name),'new epoch suites must not consume the original Darwin budget');
  const epochJob=w.jobs[epochKey];assert.ok(epochJob,'epoch native coverage needs its own required job');
  assert.equal(epochJob.name,'Epoch Resume Darwin Test');assert.equal(epochJob['runs-on'],'macos-latest');assert.equal(epochJob['timeout-minutes'],10);
  assert.equal(epochJob.if, "needs.changes.outputs.docs_only != 'true' && needs.changes.outputs.darwin_unrelated != 'true' && needs.changes.outputs.epoch_unrelated != 'true'");assert.equal(epochJob.needs, 'changes');assert.equal(epochJob['continue-on-error'],undefined);
  assert.ok(w.jobs['l3-passed'].needs.includes(epochKey));
  const epochStep=epochJob.steps.at(-1);assert.equal(epochStep.if,undefined);assert.equal(epochStep['continue-on-error'],undefined);
  const setupEnd=nativeJob.steps.findIndex(step=>step.name==='Run both private loopback native regression files on Darwin');
  assert.deepEqual(epochJob.steps.slice(0,-1),nativeJob.steps.slice(0,setupEnd),'same checkout/skills/Node/npm/physical-Python preparation');
  assert.doesNotMatch(epochStep.run,/ffmpeg/);
  assert.deepEqual(captureNodeArgs(epochStep.run),['--test','--test-concurrency=1',...epochNative.map(name=>'services/phone-adb-controller/__tests__/'+name)]);
  assert.deepEqual(actual.filter(arg=>!arg.startsWith('--')).sort(),baseline.filter(arg=>!arg.startsWith('--')&&!darwinOnly.test(arg)&&!isPhoneDarwinTest(arg)&&![...officialNative,...epochNative,...continuationNative,...privateNative].includes(arg.split('/').at(-1))).sort(),'actual shell argv must preserve the complete original selector union and the new CI contract, with true Darwin tests kept in the required owned-PG job');
  const continuation=w.jobs['epoch-continuation-darwin-test'];assert.equal(continuation['runs-on'],'macos-latest');assert.equal(continuation['timeout-minutes'],10);assert.equal(continuation.if, "needs.changes.outputs.docs_only != 'true' && needs.changes.outputs.darwin_unrelated != 'true' && needs.changes.outputs.epoch_unrelated != 'true'");assert.equal(continuation.needs, 'changes');assert.equal(continuation['continue-on-error'],undefined);assert.deepEqual(continuation.steps.slice(0,-1),epochJob.steps.slice(0,-1));assert.deepEqual(captureNodeArgs(continuation.steps.at(-1).run),['--test','--test-concurrency=1',...continuationNative.map(name=>'services/phone-adb-controller/__tests__/'+name)]);assert.ok(w.jobs['l3-passed'].needs.includes('epoch-continuation-darwin-test'));
  const recoveryJob=w.jobs['epoch-private-recovery-darwin-test'];assert.equal(recoveryJob['runs-on'],'macos-latest');assert.equal(recoveryJob['timeout-minutes'],10);assert.equal(recoveryJob.if, "needs.changes.outputs.docs_only != 'true' && needs.changes.outputs.darwin_unrelated != 'true' && needs.changes.outputs.epoch_unrelated != 'true'");assert.equal(recoveryJob.needs, 'changes');assert.equal(recoveryJob['continue-on-error'],undefined);assert.deepEqual(recoveryJob.steps.slice(0,-1),epochJob.steps.slice(0,-1));assert.deepEqual(captureNodeArgs(recoveryJob.steps.at(-1).run),['--test','--test-concurrency=1',...privateNative.map(n=>'services/phone-adb-controller/__tests__/'+n)]);assert.ok(w.jobs['l3-passed'].needs.includes('epoch-private-recovery-darwin-test'));
  assert.ok(w.jobs['l3-passed'].needs.includes('phone-workflow-test'));
  const recovery=job.steps.find(s=>s.name==='Durable publish recovery core');
  assert.equal(recovery.run,'node --test services/listing-workflow/__tests__/*.test.mjs');
  assert.equal(recovery.if,'matrix.shard == 1');assert.equal(recovery['continue-on-error'],undefined);
}
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'phone-workflow-ci-shards-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  writeFileSync(join(root, 'package.json'), '{"type":"module"}');
  const files = [
    'services/phone-adb-controller/__tests__/one.test.mjs',
    'services/phone-adb-controller/__tests__/two.test.mjs',
    '.github/workflows/scripts/__tests__/one.test.mjs',
    '.github/workflows/scripts/__tests__/two.test.mjs',
    'scripts/product-map/__tests__/leadgen-workflow-skill.test.js',
    'scripts/ci/__tests__/native-103-ci-contract.test.mjs',
    ...standaloneTests,
  ];
  for (const file of files) {
    mkdirSync(dirname(join(root, file)), {recursive: true});
    writeFileSync(join(root, file), `import test from 'node:test';
import assert from 'node:assert/strict';import fs from 'node:fs';
test(${JSON.stringify(file)},()=>{fs.appendFileSync(process.env.SHARD_TRACE,${JSON.stringify(file + '\n')});
assert.notEqual(process.env.SHARD_FAIL,${JSON.stringify(file)});});\n`);
  }
  // Nested test runners must really execute all fixture files, not inherit the
  // parent runner's internal child mode.
  const env = {...process.env};
  delete env.NODE_TEST_CONTEXT;
  return {root, files, env};
}
function run(f, code, name, failed = '') {
  const trace = join(f.root, name + '.trace');
  const r = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', code], {
    cwd: f.root, env: {...f.env, SHARD_TRACE: trace, SHARD_FAIL: failed},
    encoding: 'utf8', timeout: 15000,
  });
  const rows = readFileSync(trace, 'utf8').trim().split('\n').filter(Boolean);
  assert.equal(r.signal, null, r.stdout + r.stderr);
  assert.equal(r.error, undefined, r.stdout + r.stderr);
  return {...r, rows};
}
function shardCommand(index) {
  return command().replaceAll('${{ matrix.shard }}', String(index));
}
function aggregate(result) { return runCodeGate(workflow,result); }

test('Phone and workflow CI keeps all required selectors in three independent ten-minute native shards', () => {
  validate(workflow);
});
test('resume/auth suites leave the actual Linux selector and remain required on Darwin',t=>{
  const f=fixture(t),names=epochNative;
  for(const name of names)writeFileSync(join(f.root,'services/phone-adb-controller/__tests__',name),'// Path inventory for selector-only capture; no native test body.\n');
  const actual=captureNodeArgs(command(),{cwd:f.root});
  for(const name of names)assert.ok(!actual.some(arg=>arg.endsWith('/'+name)),name+' must run in the required Darwin job instead of Linux');
  for(const name of names){const w=structuredClone(workflow),step=w.jobs[epochKey].steps.at(-1);step.run=step.run.replace('services/phone-adb-controller/__tests__/'+name,'');assert.throws(()=>validate(w),name+' may not be omitted');}
  for(const key of ['public-code-phone-darwin-test',epochKey])for(const change of [j=>{j['timeout-minutes']=11;},j=>{j.if='false';},j=>{j['continue-on-error']=true;}]){const w=structuredClone(workflow);change(w.jobs[key]);assert.throws(()=>validate(w));}
  const detached=structuredClone(workflow);detached.jobs['l3-passed'].needs=detached.jobs['l3-passed'].needs.filter(key=>key!==epochKey);assert.throws(()=>validate(detached));
});
test('the real aggregate rejects missing, skipped, failed and cancelled epoch Darwin coverage',()=>{
  assert.equal(runCodeGate(workflow, 'success').status, 0);
  for (const status of [null, 'skipped', 'failure', 'cancelled']) {
    const result = runCodeGate(workflow, 'success', { [epochKey]: status });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /epoch-resume-darwin-test/);
  }
});
test('actual matrix commands execute the original file union exactly once across all three shards', t => {
  const f = fixture(t), all = run(f, original, 'all');
  assert.equal(all.status, 0, all.stdout + all.stderr);
  assert.deepEqual(all.rows.slice().sort(), f.files.slice().sort());
  const previous = [1, 2].map(i => run(f, 'node --test --test-shard='+i+'/2 '+globs.join(' '), 'previous-'+i));
  for (const r of previous) assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(previous.flatMap(r=>r.rows).sort(),all.rows.slice().sort(),'the original two-shard union is the fixed baseline');
  const parts = [1, 2, 3].map(i => run(f, shardCommand(i), 'part-' + i));
  for (const r of parts) assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(parts.every(r => r.rows.length > 0));
  const combined = parts.flatMap(r => r.rows);
  assert.equal(new Set(combined).size, combined.length, 'a test file must never run in multiple shards');
  assert.deepEqual(combined.slice().sort(), all.rows.slice().sort(), 'no original file may be omitted');
});
test('a real fixture failure fails exactly one native shard and the unchanged L3 aggregate rejects it', t => {
  const f = fixture(t);
  for (const [index, failed] of [f.files[0], ...standaloneTests].entries()) {
    const results = [1, 2, 3].map(i => run(f, shardCommand(i), `failed-${index}-${i}`, failed));
    assert.deepEqual(results.map(r => r.status).sort(), [0, 0, 1], failed);
  }
  assert.equal(aggregate('success').status, 0);
  for (const status of ['failure', 'cancelled', 'skipped']) assert.equal(aggregate(status).status, 1, status);
});
test('missing or duplicate shards, filters, larger timeout and detached aggregate remain rejected', () => {
  for (const mutate of [
    j => {j.strategy.matrix.shard = [1];},
    j => {j.strategy.matrix.shard = [1, 1];},
    j => {j.strategy['fail-fast'] = true;},
    j => {j['timeout-minutes'] = 11;},
    j => {j.if = 'false';},
    j => {j.steps.find(s => s.name===phoneWorkflowStep(workflow).name).run = original;},
    j => {j.steps.find(s => s.name===phoneWorkflowStep(workflow).name).run += ' --test-name-pattern=one';},
    j => {j.steps.find(s => s.name===phoneWorkflowStep(workflow).name).run += ' --test-skip-pattern=two';},
  ]) {
    const w = structuredClone(workflow);
    // Shape mutations also remain meaningful before the RED implementation.
    w.jobs['phone-workflow-test'].strategy ??= {'fail-fast': false, matrix: {shard: [1, 2, 3]}};
    mutate(w.jobs['phone-workflow-test']);
    assert.throws(() => validate(w));
  }
  const w = structuredClone(workflow);
  w.jobs['l3-passed'].needs = w.jobs['l3-passed'].needs.filter(n => n !== 'phone-workflow-test');
  assert.throws(() => validate(w));
});

// Listing recovery is independent of Phone and Workflow's file sharding. Run its full
// failure semantics once, inside the already required matrix aggregate.
function validateRecovery(w) {
  const steps = w.jobs['phone-workflow-test'].steps.filter(s => s.run?.includes('services/listing-workflow/__tests__/*.test.mjs'));
  assert.equal(steps.length, 1);
  assert.equal(steps[0].run, 'node --test services/listing-workflow/__tests__/*.test.mjs');
  assert.equal(steps[0].if, 'matrix.shard == 1');
  assert.equal(steps[0]['continue-on-error'], undefined);
  assert.ok(w.jobs['l3-passed'].needs.includes('phone-workflow-test'));
}
test('durable recovery runs its complete suite once and remains required', () => {
  validateRecovery(workflow);
  for (const mutate of [
    w => {delete w.jobs['phone-workflow-test'].steps.find(s => s.name === 'Durable publish recovery core').if;},
    w => {w.jobs['phone-workflow-test'].steps.find(s => s.name === 'Durable publish recovery core')['continue-on-error'] = true;},
    w => {w.jobs['l3-passed'].needs = w.jobs['l3-passed'].needs.filter(n => n !== 'phone-workflow-test');},
  ]) {
    const w = structuredClone(workflow); mutate(w); assert.throws(() => validateRecovery(w));
  }
});

// Execute the actual matrix's two Node steps against independent local suites.
// Trace individual recovery cases, not just a declaration or a job name.
function recoveryFixture(t) {
  const f = fixture(t);
  f.recoveryCases = [];
  for (const name of ['coordinator', 'reconcile', 'cleanup']) {
    const file = 'services/listing-workflow/__tests__/' + name + '.test.mjs';
    const cases = ['normal', 'lost-response'].map(scenario => file + '#' + scenario);
    f.recoveryCases.push(...cases);
    mkdirSync(dirname(join(f.root, file)), {recursive: true});
    writeFileSync(join(f.root, file),
      "import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';\n" +
      cases.map(id => 'test(' + JSON.stringify(id) + ',()=>{' +
        'fs.appendFileSync(process.env.SHARD_TRACE,' + JSON.stringify(id + '\n') + ');' +
        'assert.notEqual(process.env.SHARD_FAIL,' + JSON.stringify(id) + ');});').join('\n'));
  }
  return f;
}
function matrixExecutions(f, w, name, failed = '') {
  const job = w.jobs['phone-workflow-test'];
  return job.strategy.matrix.shard.map(shard => {
    const scripts = job.steps
      .filter(step => step===phoneWorkflowStep(w)||step.run?.startsWith('node --test'))
      .filter(step => step.if === undefined ||
        Function('matrix', 'return (' + step.if + ')')({shard}))
      .map(step => step.run.replaceAll('$' + '{{ matrix.shard }}', String(shard)));
    return {...run(f, scripts.join('\n'), name + '-' + shard, failed), shard};
  });
}
function assertRecoveryExecution(f, parts) {
  assert.deepEqual(parts.map(p => p.shard), [1, 2, 3]);
  const recovered = parts.map(p => p.rows.filter(row => row.startsWith('services/listing-workflow/')));
  assert.deepEqual(recovered[0].slice().sort(), f.recoveryCases.slice().sort(),
    'shard 1 must execute every recovery case exactly once');
  assert.deepEqual(recovered[1], [], 'shard 2 must not repeat recovery');
  assert.deepEqual(recovered[2], [], 'shard 3 must not repeat recovery');
  const all = recovered.flat();
  assert.equal(new Set(all).size, all.length, 'recovery cases must never repeat');
  assert.deepEqual(all.slice().sort(), f.recoveryCases.slice().sort(), 'no recovery case may disappear');
}
test('actual three-leg workflow executes the complete recovery suite only on shard 1', t => {
  const f = recoveryFixture(t), parts = matrixExecutions(f, workflow, 'recovery-once');
  for (const p of parts) assert.equal(p.status, 0, p.stdout + p.stderr);
  assertRecoveryExecution(f, parts);
});
test('a real recovery failure fails shard 1 and the required YAML aggregate', t => {
  const f = recoveryFixture(t), parts = matrixExecutions(f, workflow, 'recovery-failure', f.recoveryCases[0]);
  assert.deepEqual(parts.map(p => p.status), [1, 0, 0]);
  assertRecoveryExecution(f, parts);
  assert.equal(aggregate(parts.some(p => p.status !== 0) ? 'failure' : 'success').status, 1);
});
for (const [name, mutate] of [
  ['missing recovery step', job => {job.steps = job.steps.filter(step => step.name !== 'Durable publish recovery core');}],
  ['wrong recovery shard', job => {job.steps.find(step => step.name === 'Durable publish recovery core').if = 'matrix.shard == 2';}],
  ['duplicate recovery step', job => {job.steps.push(structuredClone(job.steps.find(step => step.name === 'Durable publish recovery core')));}],
  ['unconditional repeated recovery', job => {delete job.steps.find(step => step.name === 'Durable publish recovery core').if;}],
]) {
  test('real matrix traces reject ' + name, t => {
    const f = recoveryFixture(t), w = structuredClone(workflow);
    mutate(w.jobs['phone-workflow-test']);
    assert.throws(() => validateRecovery(w));
    const parts = matrixExecutions(f, w, name.replaceAll(' ', '-'));
    for (const p of parts) assert.equal(p.status, 0, p.stdout + p.stderr);
    assert.throws(() => assertRecoveryExecution(f, parts));
  });
}

test('media smoke retains the three active Node groups and refuses the retired bridge', () => {
  const smoke = readFileSync(new URL('../smoke/media-extra-contracts-smoke.sh', import.meta.url), 'utf8');
  const groups = [...smoke.matchAll(/media-extra-node-contracts\.mjs" (\S+)/g)].map(match => match[1]);
  assert.deepEqual(groups, ['prototype', 'ime', 'locator-operator']);
  const run = spawnSync(process.execPath, ['.github/workflows/scripts/smoke/helpers/media-extra-node-contracts.mjs', 'bridge'], {
    encoding: 'utf8',
  });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /Unknown media contract/);
});
