import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import YAML from 'yaml';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {gates,checkGate} from '../required-gate.mjs';
import {PHONE_DARWIN_SUITES} from '../native-phone-ci-selection.mjs';

test('required Darwin job retains owned Postgres, peer identity and generic device coverage',()=>{
 const doc=YAML.parse(readFileSync(new URL('../../../.github/workflows/ci-l3-code.yml',import.meta.url),'utf8'));
 const job=doc.jobs['native-103-darwin-test'];
 assert.ok(job);assert.equal(job['runs-on'],'macos-latest');
 const commands=job.steps.filter(s=>s.run).map(s=>s.run).join('\n');
 assert.match(commands,/brew install postgresql@17/);assert.match(commands,/scripts\/ci\/native-103-darwin-tests\.mjs/);
 assert.ok(doc.jobs['l3-passed'].needs.includes('native-103-darwin-test'));assert.ok(gates.code.always.includes('native-103-darwin-test'));
 const needs={changes:{result:'success',outputs:Object.fromEntries(gates.code.routes.map(k=>[k,'false']))},...Object.fromEntries(gates.code.always.map(k=>[k,{result:'success'}]))};
 assert.doesNotThrow(()=>checkGate('code',needs));needs['native-103-darwin-test']={result:'skipped'};assert.throws(()=>checkGate('code',needs),/native-103-darwin-test=skipped/);
 const lifecycle=readFileSync(new URL('../native-103-darwin-tests.mjs',import.meta.url),'utf8');
 assert.match(lifecycle,/managed-records-pg-smoke\.sh/);assert.match(lifecycle,/database-and-identity/);assert.match(lifecycle,/phone-lock-clean-bootstrap\.test\.py/);
 assert.match(lifecycle,/ZJ_NATIVE_103_PG_FIXTURE/);assert.doesNotMatch(lifecycle,/15532|brew services|process\.kill\(/);
 for(const suite of ['managed-adb-client.test.mjs','adb-existing-route.test.mjs','central-device-lease.test.mjs','phone-lock-lifecycle.test.mjs']) assert.ok(PHONE_DARWIN_SUITES.includes(suite),suite);
});

test('generic host and device regressions require an owned hosted Darwin job',()=>{
 const doc=YAML.parse(readFileSync(new URL('../../../.github/workflows/ci-l3-code.yml',import.meta.url),'utf8'));
 const key='public-code-phone-darwin-test',job=doc.jobs[key];assert.ok(job,'Linux platform skips do not cover the public Code native boundary');
 assert.equal(job['runs-on'],'macos-latest');assert.equal(job['timeout-minutes'],15);
 const commands=job.steps.filter(s=>s.run).map(s=>s.run).join('\n');
 for(const name of ['native-operation-coverage.test.mjs','native-asr.test.mjs','native-record-evidence.test.mjs','native-external-record.test.mjs'])assert.ok(commands.includes('services/phone-adb-controller/__tests__/'+name),name);
 assert.match(commands,/process\.platform.*darwin/);assert.match(commands,/PREFLIGHT_TEST_PYTHON_BIN/);
 assert.ok(doc.jobs['l3-passed'].needs.includes(key));assert.ok(gates.code.always.includes(key));
 const needs={changes:{result:'success',outputs:Object.fromEntries(gates.code.routes.map(k=>[k,'false']))},...Object.fromEntries(gates.code.always.map(k=>[k,{result:'success'}]))};
 assert.doesNotThrow(()=>checkGate('code',needs));needs[key]={result:'skipped'};assert.throws(()=>checkGate('code',needs),/public-code-phone-darwin-test=skipped/);
 assert.equal(doc.jobs['collection-phone-darwin-test']['timeout-minutes'],10,'existing Darwin budget remains unchanged');
});

test('both device Darwin shards retain generic kernel coverage and fail the required aggregate on any shard failure',()=>{
 const doc=YAML.parse(readFileSync(new URL('../../../.github/workflows/ci-l3-code.yml',import.meta.url),'utf8'));
 const key='collection-phone-darwin-test',job=doc.jobs[key],matrix=job.strategy?.matrix?.include;
 assert.equal(job.strategy?.['fail-fast'],false,'one shard failure must not cancel the other evidence');
 assert.equal(matrix?.length,2,'split the aggregate workload without increasing the original job budget');
 const expected=['managed-adb-client','central-device-lease','native-operation-coverage','phone-epoch-producer','collection-leaf-returned','collection-leaf-scope','proxy-version-deadline','adb-host-terminal','native-operation-ipc','native-operation-identity','native-operation-races','search-entry-deadline'].map(n=>'services/phone-adb-controller/__tests__/'+n+'.test.mjs');
 const actual=matrix.flatMap(row=>row.suites.trim().split(/\s+/));assert.equal(new Set(actual).size,actual.length);assert.deepEqual(actual.toSorted(),expected.toSorted());
 assert.deepEqual(matrix.map(row=>row.shard).toSorted(),[0,1]);assert.equal(job['timeout-minutes'],10);assert.equal(job['runs-on'],'macos-latest');
 const kernel=job.steps.find(s=>s.name==='Require real Darwin kernel tests').run;
 assert.match(kernel,/node --test --test-concurrency=1 \$\{\{ matrix\.suites \}\}/);
 const nofork=job.steps.find(s=>s.name==='Diagnose pinned preflight Python startup without credentials or phone').run;assert.match(nofork,/deny process-fork/);assert.match(nofork,/PHYSICAL_TEST_PYTHON_NOFORK_UNVERIFIED/);
 for(const name of ['phone-lock-clean-bootstrap.test.py'])assert.ok(kernel.includes(name));
 assert.ok(job.name.includes('${{ matrix.shard }}'));assert.ok(doc.jobs['l3-passed'].needs.includes(key));assert.ok(gates.code.always.includes(key));
 for(const result of ['failure','cancelled','skipped','missing']){
  const needs={changes:{result:'success',outputs:Object.fromEntries(gates.code.routes.map(k=>[k,'false']))},...Object.fromEntries(gates.code.always.map(k=>[k,{result:'success'}])),[key]:{result}};
  assert.throws(()=>checkGate('code',needs),/collection-phone-darwin-test/);
 }
});

test('both required Darwin shards cover all generic suites without old business executors',()=>{
 const doc=YAML.parse(readFileSync(new URL('../../../.github/workflows/ci-l3-code.yml',import.meta.url),'utf8'));
 const key='native-103-darwin-test',job=doc.jobs[key],groups=job.strategy?.matrix?.shard;
 assert.deepEqual(groups,['remaining','public101']);assert.equal(job.strategy['fail-fast'],false);assert.equal(job['timeout-minutes'],20);assert.equal(job['runs-on'],'macos-latest');
 const step=job.steps.find(s=>s.name==='Run native 103 public executor and real transaction failure paths');
 assert.equal(step.env.NATIVE_103_DARWIN_SHARD,'${{ matrix.shard }}');assert.match(step.run,/native-103-ci-lifecycle\.test\.mjs/);
 const cwd=fileURLToPath(new URL('../../../',import.meta.url)),list=group=>{
  const r=spawnSync(process.execPath,['scripts/ci/native-103-darwin-tests.mjs','--list-suites',group],{cwd,encoding:'utf8'});
  assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);
 };
 const one=list('public101'),remaining=list('remaining'),union=[...remaining,...one];
 assert.ok(one.length>0);assert.ok(remaining.length>0);assert.equal(new Set(union).size,union.length);assert.deepEqual(union.toSorted(),list('all').toSorted());
 for(const suite of [...PHONE_DARWIN_SUITES,'native-business-no-legacy.test.mjs','native-action-reservation-dispatch.test.mjs','native-asr.test.mjs','pure-skill-workflow.test.mjs'])assert.ok(union.includes(suite),suite);
 assert.ok(union.every(name=>!/^native-(103-|phone-public-executor)/.test(name)),'旧专用执行器不再跑入 CI');
 const bad=spawnSync(process.execPath,['scripts/ci/native-103-darwin-tests.mjs','--list-suites','missing'],{cwd,encoding:'utf8'});assert.notEqual(bad.status,0);
 const lifecycle=readFileSync(new URL('../native-103-darwin-tests.mjs',import.meta.url),'utf8');assert.match(lifecycle,/--test-concurrency=1/);assert.match(lifecycle,/selectedSuites\.map/);assert.match(lifecycle,/mkdtempSync/);assert.match(lifecycle,/CREATE DATABASE cecelia_scratch/);assert.match(lifecycle,/pg\.kill\('SIGTERM'\)/);
 assert.ok(job.name.includes('${{ matrix.shard }}'));assert.ok(doc.jobs['l3-passed'].needs.includes(key));assert.ok(gates.code.always.includes(key));
 for(const result of ['failure','cancelled','skipped','missing']){
  const needs={changes:{result:'success',outputs:Object.fromEntries(gates.code.routes.map(k=>[k,'false']))},...Object.fromEntries(gates.code.always.map(k=>[k,{result:'success'}])),[key]:{result}};
  assert.throws(()=>checkGate('code',needs),/native-103-darwin-test/);
 }
});

test('generic headless worker smoke uses pinned public Brain source and stays in the required aggregate',()=>{
 const doc=YAML.parse(readFileSync(new URL('../../../.github/workflows/ci-l3-code.yml',import.meta.url),'utf8'));
 const job=doc.jobs['openclaw-scripts-test'];
 const checkout=job.steps.find(s=>s.name==='Checkout pinned generic Brain worker for smoke');
 assert.equal(checkout.if,'matrix.shard == 1');assert.equal(checkout.uses,'actions/checkout@v4');
 assert.equal(checkout.with.repository,'perfectuser21/cecelia');assert.equal(checkout.with.ref,'324480f3d0c714d73a3231e46854d68785772a7b');
 assert.equal(checkout.with['persist-credentials'],false);assert.equal(checkout.with.path,'.ci-generic-brain');
 const step=job.steps.find(s=>s.name==='Generic headless Workflow launch smoke (controlled Codex fixture)');
 assert.equal(step.if,'matrix.shard == 1');assert.match(step.run,/agent-first-leadgen-smoke\.sh/);
 assert.ok(doc.jobs['l3-passed'].needs.includes('openclaw-scripts-test'));assert.ok(gates.code.always.includes('openclaw-scripts-test'));
 const source=readFileSync(new URL('../../../.github/workflows/scripts/smoke/agent-first-leadgen-smoke.sh',import.meta.url),'utf8');
 assert.match(source,/codex-workflow-parent\.node\.mjs/);assert.match(source,/EXPECTED_BRAIN_REVISION/);assert.doesNotMatch(source,/leadgen-workflow\.mjs|leadgen-agent-tools\.test/);
});
