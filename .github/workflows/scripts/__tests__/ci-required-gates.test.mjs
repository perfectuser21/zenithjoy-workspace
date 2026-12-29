import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync, cpSync, symlinkSync, renameSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { parse } from 'yaml';
import { AUTHORING_FILES } from '../../../../scripts/ci/authoring-source-version.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const profiles = [
  { name: 'code', file: 'ci-l3-code.yml', gate: 'l3-passed', routes: ['dashboard', 'api', 'ci', 'agent_modules', 'docs_only', 'darwin_unrelated', 'epoch_unrelated', 'staging_only'], always: ['security', 'phone-workflow-test', 'collection-phone-darwin-test', 'public-code-phone-darwin-test', 'epoch-resume-darwin-test', 'epoch-continuation-darwin-test', 'epoch-private-recovery-darwin-test', 'native-103-darwin-test', 'api-scripts-test'] },
  { name: 'runtime', file: 'ci-l4-runtime.yml', gate: 'l4-passed', routes: ['dashboard', 'api', 'agent', 'ci', 'staff_hub', 'staff_eval'], always: [] },
  { name: 'integration', file: 'ci-l4-integration.yml', gate: 'integration-gate', routes: ['api'], always: [] },
];
function workflow(p) {
  const source = process.env.CI_GATE_TEST_BASELINE
    ? git(root, ['show', `${process.env.CI_GATE_TEST_BASELINE}:.github/workflows/${p.file}`])
    : readFileSync(join(root, '.github/workflows', p.file), 'utf8');
  return parse(source);
}
function temp(fn) { const dir = mkdtempSync(join(tmpdir(), 'ci-gate-')); try { return fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); } }
function contextValue(expression, context) {
  if (expression === 'toJSON(needs)') return JSON.stringify(context.needs);
  return expression.split('.').reduce((v, k) => v?.[k], context) ?? '';
}
function render(value, context) { return value.replace(/\$\{\{\s*(.*?)\s*\}\}/g, (_, expression) => contextValue(expression, context)); }
function runStep(step, context, cwd, extraEnv = {}) {
  const env = { ...process.env, ...extraEnv };
  for (const [key, value] of Object.entries(step.env ?? {})) env[key] = render(String(value), context);
  return spawnSync('bash', ['--noprofile', '--norc', '-e', '-o', 'pipefail', '-c', render(step.run, context)], { cwd, env, encoding: 'utf8' });
}
function gate(p, { result = 'success', outputs = Object.fromEntries(p.routes.map(k => [k, 'false'])), jobs = {}, absentJobs = [], workflowOverride, eventName = 'pull_request', ref = 'refs/heads/main' } = {}) {
  const w = workflowOverride ?? workflow(p);
  const needs = Object.fromEntries(w.jobs[p.gate].needs.map(k => [k, { result: p.always.includes(k) ? 'success' : 'skipped' }]));
  needs.changes = { result, outputs };
  for (const [key, value] of Object.entries(jobs)) needs[key] = { result: value };
  for (const key of absentJobs) delete needs[key];
  const step = w.jobs[p.gate].steps.find(s => s.env?.GATE_NEEDS);
  return runStep(step, { needs }, root, { GITHUB_EVENT_NAME: eventName, GITHUB_REF: ref });
}
function git(cwd, args, input) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', input, env: { ...process.env, GIT_AUTHOR_NAME: 'CI fixture', GIT_AUTHOR_EMAIL: 'ci@example.test', GIT_COMMITTER_NAME: 'CI fixture', GIT_COMMITTER_EMAIL: 'ci@example.test' } });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}
function fixture(dir, path, before = () => {}, after = () => {}) {
  git(dir, ['init', '-q']);
  git(dir, ['config', 'core.filemode', 'true']);
  writeFileSync(join(dir, 'README.md'), 'baseline\n');
  before();
  git(dir, ['add', '.']);
  const base = git(dir, ['commit-tree', git(dir, ['write-tree']), '-m', 'base']);
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), 'changed\n');
  after();
  git(dir, ['add', '.']);
  const head = git(dir, ['commit-tree', git(dir, ['write-tree']), '-p', base, '-m', 'head']);
  git(dir, ['update-ref', 'refs/remotes/origin/main', base]);
  git(dir, ['update-ref', 'refs/heads/change', head]);
  git(dir, ['symbolic-ref', 'HEAD', 'refs/heads/change']);
  if (existsSync(join(root, 'scripts/ci'))) {
    mkdirSync(join(dir, 'scripts/ci'), { recursive: true });
    cpSync(join(root, 'scripts/ci'), join(dir, 'scripts/ci'), { recursive: true });
  }
  return { base, head };
}
function detect(p, dir, eventName, event, baseRef = 'main') {
  const output = join(dir, 'outputs');
  writeFileSync(output, '');
  const eventPath = join(dir, 'event.json');
  writeFileSync(eventPath, JSON.stringify(event));
  const step = workflow(p).jobs.changes.steps.find(s => s.id === 'filter');
  const result = runStep(step, { github: { event_name: eventName, event, base_ref: baseRef } }, dir, { GITHUB_EVENT_NAME: eventName, GITHUB_EVENT_PATH: eventPath, GITHUB_OUTPUT: output });
  result.outputs = Object.fromEntries(readFileSync(output, 'utf8').trim().split('\n').filter(Boolean).map(line => line.split('=')));
  return result;
}
for (const p of profiles) {
  test(`${p.name}: a valid empty diff can skip only conditional jobs`, () => assert.equal(gate(p).status, 0));
  for (const result of ['failure', 'cancelled', 'skipped', '']) {
    test(`${p.name}: changes ${result || 'empty'} must close the gate`, () => assert.notEqual(gate(p, { result }).status, 0));
  }
  for (const job of workflow(p).jobs[p.gate].needs.filter(key => workflow(p).jobs[key]?.if)) {
    if (p.always.includes(job)) continue;
    for (const result of ['failure', 'cancelled']) {
      test(`${p.name}: unselected ${job} ${result} still rejects the gate`, () => {
        assert.notEqual(gate(p, { jobs: { [job]: result } }).status, 0);
      });
    }
    test(`${p.name}: unselected ${job} may be skipped or absent`, () => {
      assert.equal(gate(p, { jobs: { [job]: 'skipped' } }).status, 0);
      assert.equal(gate(p, { absentJobs: [job] }).status, 0);
    });
  }
  for (const route of p.routes) {
    for (const invalid of [undefined, '', 'TRUE', 'unexpected']) {
      test(`${p.name}: reject ${route} output ${String(invalid)}`, () => {
        const outputs = Object.fromEntries(p.routes.map(k => [k, 'false']));
        if (invalid === undefined) delete outputs[route]; else outputs[route] = invalid;
        assert.notEqual(gate(p, { outputs }).status, 0);
      });
    }
  }
  for (const route of p.routes.filter(route => !['docs_only', 'darwin_unrelated', 'epoch_unrelated', 'staging_only'].includes(route))) {
    test(`${p.name}: ${route} selection agrees with real workflow job conditions`, () => {
      const outputs = Object.fromEntries(p.routes.map(k => [k, k === route ? 'true' : 'false']));
      if (p.name === 'runtime' && ['ci', 'staff_hub'].includes(route)) outputs.staff_eval = 'true';
      const jobs = selectedJobs(p, outputs);
      assert.equal(gate(p, { outputs, jobs }).status, 0, JSON.stringify(jobs));
      for (const [key, result] of Object.entries(jobs)) {
        if (result === 'success') assert.notEqual(gate(p, { outputs, jobs: { ...jobs, [key]: 'failure' } }).status, 0, key);
      }
    });
  }
  test(`${p.name}: selected jobs must all succeed`, () => {
    const w = workflow(p);
    const outputs = Object.fromEntries(p.routes.map(k => [k, String(!['docs_only', 'darwin_unrelated', 'epoch_unrelated', 'staging_only'].includes(k))]));
    const jobs = Object.fromEntries(w.jobs[p.gate].needs.filter(k => k !== 'changes').map(k => [k, 'success']));
    assert.equal(gate(p, { outputs, jobs }).status, 0);
    for (const job of Object.keys(jobs)) for (const result of ['failure', 'cancelled', 'skipped', '']) {
      assert.notEqual(gate(p, { outputs, jobs: { ...jobs, [job]: result } }).status, 0, `${job}=${result}`);
    }
  });
  for (const [path, route] of [
    ['apps/api/src/a.ts', 'api'], ['package-lock.json', 'api'], ['package.json', 'api'], ['.npmrc', 'api'], ['.skills-source.json', 'api'], ['apps/creator/package.json', 'api'], ['.github/workflows/' + p.file, 'api'], ['scripts/ci/detect-changes.mjs', 'api'],
    ...(p.name !== 'integration' ? [['package-lock.json', 'dashboard'], ['apps/creator/package.json', 'dashboard']] : []),
    ...(p.name === 'code' ? [['services/agent/package-lock.json', 'agent_modules'], ['services/agent/package.json', 'agent_modules'], ['services/agent/tsconfig.build.json', 'agent_modules']] : []),
    ...(p.name === 'runtime' ? [
      ['sprints/07032332-line02-account-role-unify/e2e-verify.ps1', 'dashboard'],
      ['sprints/07032333-line02-lead-human-handoff/e2e-verify.ps1', 'dashboard'],
      ['sprints/07281207-staff-line-health-dashboard/e2e-verify.ps1', 'dashboard'],
    ] : []),
    ...(p.name === 'runtime' ? [['apps/staff-hub/src/pages/HomePage.tsx', 'staff_hub'], ['package-lock.json', 'staff_hub'], ['services/agent/package-lock.json', 'agent'], ['apps/api/src/services/walking-skeleton.service.ts', 'agent']] : []),
  ]) {
    for (const eventName of ['push', 'pull_request', 'merge_group']) {
      test(`${p.name}: ${eventName} routes real diff ${path} -> ${route}`, () => temp(dir => {
        const { base, head } = fixture(dir, path);
        const event = { before: base, after: head, pull_request: { base: { sha: base }, head: { sha: head } }, merge_group: { base_sha: base, head_sha: head } };
        const result = detect(p, dir, eventName, event, eventName === 'merge_group' ? '' : 'main');
        assert.equal(result.status, 0, result.stderr);
        assert.equal(result.outputs[route], 'true', `${JSON.stringify(result.outputs)}\n${result.stderr}`);
        if (p.name === 'runtime' && ['staff_hub', 'api'].includes(route)) assert.equal(result.outputs.staff_eval, 'true');
        for (const routeName of p.routes) assert.match(result.outputs[routeName] ?? '', /^(true|false)$/);
      }));
    }
  }
  test(`${p.name}: valid PR commits without a merge base fail closed`, () => temp(dir => {
    const { base } = fixture(dir, 'apps/api/src/a.ts');
    const unrelated = git(dir, ['commit-tree', git(dir, ['write-tree']), '-m', 'unrelated root']);
    const result = detect(p, dir, 'pull_request', { pull_request: { base: { sha: base }, head: { sha: unrelated } } });
    assert.notEqual(result.status, 0, result.stdout);
  }));
  for (const eventName of ['push', 'pull_request', 'merge_group']) {
    test(`${p.name}: ${eventName} no diff stays false`, () => temp(dir => {
      const { base, head } = fixture(dir, 'apps/api/src/a.ts');
      // The event SHAs are authoritative even when checkout HEAD has extra changes.
      const result = detect(p, dir, eventName, { before: base, after: base, pull_request: { base: { sha: base }, head: { sha: base } }, merge_group: { base_sha: base, head_sha: base } });
      assert.equal(result.status, 0, result.stderr);
      for (const route of p.routes) assert.equal(result.outputs[route], 'false');
    }));
    for (const invalid of ['', '0'.repeat(40), 'f'.repeat(40), 'HEAD']) {
      test(`${p.name}: ${eventName} invalid/missing head ${invalid} fails closed`, () => temp(dir => {
        const { base } = fixture(dir, 'apps/api/src/a.ts');
        const result = detect(p, dir, eventName, { before: base, after: invalid, pull_request: { base: { sha: base }, head: { sha: invalid } }, merge_group: { base_sha: base, head_sha: invalid } });
        assert.notEqual(result.status, 0, `${result.stdout}\n${result.stderr}`);
      }));
    }
  }
  for (const eventName of ['push', 'pull_request', 'merge_group']) {
    for (const invalid of ['', '0'.repeat(40), 'f'.repeat(40), 'HEAD']) {
      if (eventName === 'push' && invalid === '0'.repeat(40)) continue;
      test(`${p.name}: ${eventName} invalid/missing base ${invalid} fails closed`, () => temp(dir => {
        const { head } = fixture(dir, 'apps/api/src/a.ts');
        const result = detect(p, dir, eventName, { before: invalid, after: head, pull_request: { base: { sha: invalid }, head: { sha: head } }, merge_group: { base_sha: invalid, head_sha: head } });
        assert.notEqual(result.status, 0, `${result.stdout}\n${result.stderr}`);
      }));
    }
  }
  test(`${p.name}: new branch push populates every route`, () => temp(dir => {
    const { head } = fixture(dir, 'apps/api/src/a.ts');
    const result = detect(p, dir, 'push', { before: '0'.repeat(40), after: head });
    assert.equal(result.status, 0, result.stderr);
    for (const route of p.routes) assert.equal(result.outputs[route], String(!['docs_only', 'darwin_unrelated', 'epoch_unrelated', 'staging_only'].includes(route)));
  }));
  test(`${p.name}: neighboring paths do not select API`, () => temp(dir => {
    const { base, head } = fixture(dir, 'apps/api-old/src/a.ts');
    const result = detect(p, dir, 'push', { before: base, after: head });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.outputs.api, 'false');
  }));
}

// Execute the actual required YAML shell; optional success alone is not this edge.
const runtime = profiles.find(p => p.name === 'runtime');
const runtimeContracts = {
  'dashboard-operations-ui': ['dashboard', 'ci'],
  'staff-skill-eval-ui': ['staff_eval'],
};
function selectedJobs(profile, outputs) {
  const w = workflow(profile), needs = { changes: { outputs } };
  return Object.fromEntries(w.jobs[profile.gate].needs.filter(k => k !== 'changes').map(k => {
    const condition = w.jobs[k]?.if;
    return [k, !condition || Function('needs', 'return (' + condition + ')')(needs) ? 'success' : 'skipped'];
  }));
}
for (const [job, routes] of Object.entries(runtimeContracts)) {
  for (const route of routes) {
    test('runtime consumer: '+route+' requires '+job+' success through actual YAML', () => {
      const outputs = Object.fromEntries(runtime.routes.map(k => [k, k === route ? 'true' : 'false']));
      if (route === 'ci') outputs.staff_eval = 'true';
      const jobs = {...selectedJobs(runtime, outputs), [job]:'success'};
      assert.equal(gate(runtime,{outputs,jobs}).status,0);
      for (const result of ['skipped','failure','cancelled','']) {
        const r=gate(runtime,{outputs,jobs:{...jobs,[job]:result}});
        assert.notEqual(r.status,0,job+'='+result+' was accepted for '+route);
      }
      assert.notEqual(gate(runtime,{outputs,jobs,absentJobs:[job]}).status,0,job+' missing was accepted for '+route);
    });
  }
  test('runtime consumer: unrelated changes can skip '+job+'; detection failure closes gate', () => {
    const outputs = Object.fromEntries(runtime.routes.map(k => [k,'false']));
    assert.equal(gate(runtime,{outputs,jobs:{[job]:'skipped'}}).status,0);
    for(const result of ['failure','cancelled','skipped'])assert.notEqual(gate(runtime,{outputs,jobs:{[job]:'skipped'},result}).status,0);
  });
}
test('runtime consumers have reusable workflows and required needs edges, retaining manual entry', () => {
  const w=workflow(runtime);
  assert.equal(w.jobs.changes.outputs.staff_eval, '${{ steps.filter.outputs.staff_eval }}');
  const files={
    'dashboard-operations-ui':'e2e-dashboard-operations-windows.yml',
    'staff-skill-eval-ui':'e2e-staff-skill-eval.yml',
  };
  for(const [job,file] of Object.entries(files)){
    assert.ok(w.jobs[runtime.gate].needs.includes(job),job);
    assert.equal(w.jobs[job].uses,'./.github/workflows/'+file);
    assert.equal(w.jobs[job].needs,'changes');
    const called=parse(readFileSync(join(root,'.github/workflows',file),'utf8'));
    assert.ok(Object.hasOwn(called.on,'workflow_call'),file);
    assert.ok(Object.hasOwn(called.on,'workflow_dispatch'),file);
    assert.ok(!Object.hasOwn(called.on,'pull_request'),file);
    assert.ok(!Object.hasOwn(called.on,'push'),file);
  }
});
for (const [job,routes] of Object.entries(runtimeContracts)) {
  test('runtime consumer: removing real YAML admission reproduces skipped '+job+' false green', () => {
    const outputs=Object.fromEntries(runtime.routes.map(k=>[k,k===routes[0]?'true':'false']));
    const jobs={...selectedJobs(runtime, outputs),[job]:'skipped'};
    assert.notEqual(gate(runtime,{outputs,jobs}).status,0);
    const mutated=structuredClone(workflow(runtime));
    mutated.jobs[runtime.gate].steps.find(s=>s.run).run='node scripts/ci/required-gate.mjs runtime';
    assert.equal(gate(runtime,{outputs,jobs,workflowOverride:mutated}).status,0,
      'control must expose the original missing-UI-admission bug');
  });
}


test('Windows agent verification is manual and candidate downloads need a version', () => {
  const called=parse(readFileSync(join(root,'.github/workflows/agent-qr-windows-verify.yml'),'utf8'));
  assert.deepEqual(Object.keys(called.on),['workflow_dispatch']);
  assert.equal(called.jobs['unit-tests-windows'].if,undefined);
  assert.equal(called.on.workflow_dispatch.inputs.version.required,false);
  assert.equal(called.on.workflow_dispatch.inputs.version.type,'string');
  const condition=called.jobs['sandbox-install'].if;
  const selected=(event,inputs={})=>Boolean(Function('github','inputs','return ('+condition+')')({event_name:event},inputs));
  for(const event of ['pull_request','push','merge_group','workflow_call']){
    assert.equal(selected(event),false,event+' must not download candidate files');
    assert.equal(selected(event,{version:'1.2.3'}),false,event+' must stay files-only manual');
  }
  assert.equal(selected('workflow_dispatch'),false,'manual checks without a version must not download');
  assert.equal(selected('workflow_dispatch',{version:'1.2.3'}),true);
  const jobs = workflow(runtime).jobs;
  for(const job of ['agent-windows-contracts','windows-process-cleanup']){
    assert.ok(!(job in jobs));
    assert.ok(!jobs[runtime.gate].needs.includes(job));
  }
  const cleanup = called.jobs['windows-process-cleanup'];
  assert.equal(cleanup['runs-on'],'windows-latest');
  assert.ok(cleanup.steps.some(step=>step.run?.includes('line02-process-job.test.ps1')));
  const desktop = called.jobs['desktop-contracts'].steps.map(step=>step.run).join('\n');
  for(const name of ['agent-client-encapsulation','agent-core-self-upgrade','agent-form']){
    const file = name+'-smoke.sh';
    assert.ok(desktop.includes('scripts/manual/'+file));
    assert.ok(existsSync(join(root,'.github/workflows/scripts/manual',file)));
    assert.ok(!existsSync(join(root,'.github/workflows/scripts/smoke',file)));
    assert.ok(!JSON.stringify(jobs).includes(file));
  }
});

test('epoch native Darwin required gate拒绝missing/skipped/failure/cancelled，成功才可准入',async()=>{const {checkGate,gates}=await import('../../../../scripts/ci/required-gate.mjs');const needs={changes:{result:'success',outputs:Object.fromEntries(gates.code.routes.map(k=>[k,'false']))},...Object.fromEntries(gates.code.always.map(k=>[k,{result:'success'}])),'epoch-resume-darwin-test':{result:'success'}};assert.doesNotThrow(()=>checkGate('code',needs));for(const state of [undefined,'skipped','failure','cancelled']){const bad=structuredClone(needs);if(state===undefined)delete bad['epoch-resume-darwin-test'];else bad['epoch-resume-darwin-test'].result=state;assert.throws(()=>checkGate('code',bad),/epoch-resume-darwin-test/);}});

test('stop-only continuation独立Darwin必须成功，missing/skipped/failure/cancelled均拒绝',async()=>{const {checkGate,gates}=await import('../../../../scripts/ci/required-gate.mjs');assert.ok(gates.code.always.includes('epoch-continuation-darwin-test'));const needs={changes:{result:'success',outputs:Object.fromEntries(gates.code.routes.map(k=>[k,'false']))},...Object.fromEntries(gates.code.always.map(k=>[k,{result:'success'}]))};assert.doesNotThrow(()=>checkGate('code',needs));for(const state of [undefined,'skipped','failure','cancelled']){const bad=structuredClone(needs);if(state===undefined)delete bad['epoch-continuation-darwin-test'];else bad['epoch-continuation-darwin-test'].result=state;assert.throws(()=>checkGate('code',bad),/epoch-continuation-darwin-test/);}});

test('private session诊断恢复独立原生门必须成功且不接受缺失或跳过',async()=>{const {checkGate,gates}=await import('../../../../scripts/ci/required-gate.mjs');const key='epoch-private-recovery-darwin-test';assert.ok(gates.code.always.includes(key));const needs={changes:{result:'success',outputs:Object.fromEntries(gates.code.routes.map(k=>[k,'false']))},...Object.fromEntries(gates.code.always.map(k=>[k,{result:'success'}]))};assert.doesNotThrow(()=>checkGate('code',needs));for(const status of [undefined,'skipped','failure','cancelled']){const bad=structuredClone(needs);if(status===undefined)delete bad[key];else bad[key].result=status;assert.throws(()=>checkGate('code',bad),/epoch-private-recovery-darwin-test/);}});

const code = profiles.find(p => p.name === 'code');
const docsPath = 'docs/android-rpa-execution-modes.md';
const sourceBefore = '{\n  "version": "1.0.3",\n  "runtime": { "version": "2.0.0" }\n}\n';
const sourceAfter = sourceBefore.replace('1.0.3', '1.0.4');
const write = (dir, path, bytes) => {
  const file = join(dir, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, bytes);
};
const docsEligible = [
  ['standalone prose edit', () => {}, true],
  ['the five L2 version headers progress', dir => {
    for (const path of AUTHORING_FILES) write(dir, path, sourceAfter);
  }, true],
];
const docsIneligible = [
  ['document added', () => {}, false, dir => rmSync(join(dir, docsPath))],
  ['document removed', dir => rmSync(join(dir, docsPath))],
  ['document renamed', dir => renameSync(join(dir, docsPath), join(dir, 'docs/renamed.md'))],
  ['document symlinked', dir => {
    rmSync(join(dir, docsPath));
    symlinkSync('../README.md', join(dir, docsPath));
  }],
  ['document mode changed', dir => chmodSync(join(dir, docsPath), 0o755)],
  ['other markdown file', dir => write(dir, 'docs/unreviewed.md', 'new\n')],
  ['CI changed', dir => write(dir, '.github/workflows/producer.yml', 'new\n')],
  ['runtime producer changed', dir => write(dir, 'services/phone-adb-controller/public-domain-profile.mjs', 'new\n')],
  ['generated Markdown changed', dir => write(dir, 'product-map/generated/product-map.md', 'new\n')],
  ['version headers without the document', dir => {
    write(dir, docsPath, 'previous prose\n');
    for (const path of AUTHORING_FILES) write(dir, path, sourceAfter);
  }],
  ['partial version headers', dir => write(dir, AUTHORING_FILES[0], sourceAfter)],
  ['all headers changed together with a nested version', dir => {
    for (const path of AUTHORING_FILES) write(dir, path, sourceAfter);
    write(dir, AUTHORING_FILES[4], sourceAfter.replace('2.0.0', '2.0.1'));
  }],
  ['all headers changed together with one whitespace byte', dir => {
    for (const path of AUTHORING_FILES) write(dir, path, sourceAfter);
    write(dir, AUTHORING_FILES[4], sourceAfter.replace('"runtime": ', '"runtime":  '));
  }],
  ['version regressed', dir => {
    for (const path of AUTHORING_FILES) write(dir, path, sourceAfter);
    write(dir, AUTHORING_FILES[4], sourceAfter.replace('1.0.4', '1.0.2'));
  }],
  ['noncanonical version', dir => {
    for (const path of AUTHORING_FILES) write(dir, path, sourceAfter);
    write(dir, AUTHORING_FILES[4], sourceAfter.replace('1.0.4', '1.0.04'));
  }],
  ['version changed into a symlink', dir => {
    for (const path of AUTHORING_FILES) write(dir, path, sourceAfter);
    rmSync(join(dir, AUTHORING_FILES[4]));
    symlinkSync('single.json', join(dir, AUTHORING_FILES[4]));
  }],
];
for (const [scenario, change, eligible = false, omitDoc] of [...docsEligible, ...docsIneligible]) {
  test('code routing: ' + scenario, () => temp(dir => {
    const { base, head } = fixture(dir, docsPath, () => {
      write(dir, docsPath, 'previous prose\n');
      for (const path of AUTHORING_FILES) write(dir, path, sourceBefore);
      omitDoc?.(dir);
    }, () => change(dir));
    const output = detect(code, dir, 'pull_request', { pull_request: { base: { sha: base }, head: { sha: head } } });
    assert.equal(output.status, 0, output.stderr);
    assert.equal(output.outputs.docs_only, String(eligible));
    if (eligible) {
      const jobs = Object.fromEntries(code.always.map(job => [job, 'success']));
      for (const job of code.always.filter(job => !['security', 'api-scripts-test'].includes(job))) {
        const jobConfig = workflow(code).jobs[job];
        assert.equal(jobConfig.needs, 'changes');
        assert.equal(Function('needs', 'return (' + jobConfig.if + ')')({ changes: { outputs: output.outputs } }), false, job);
        jobs[job] = 'skipped';
      }
      assert.equal(gate(code, { outputs: output.outputs, jobs }).status, 0);
      for (const [job, result] of Object.entries(jobs)) {
        for (const failure of ['failure', 'cancelled', ...(result === 'success' ? ['skipped'] : [])]) {
          assert.notEqual(gate(code, { outputs: output.outputs, jobs: { ...jobs, [job]: failure } }).status, 0, job + '=' + failure);
        }
        assert.notEqual(gate(code, { outputs: output.outputs, jobs, absentJobs: [job] }).status, 0, job + ' missing');
      }
      for (const eventName of ['push', 'merge_group']) {
        assert.notEqual(gate(code, { outputs: output.outputs, jobs, eventName, ref: 'refs/heads/other' }).status, 0);
      }
      const incompatible = { ...output.outputs, ci: 'true' };
      assert.notEqual(gate(code, { outputs: incompatible, jobs }).status, 0);
    } else {
      const heavy = 'phone-workflow-test';
      assert.equal(gate(code, { outputs: output.outputs, jobs: { [heavy]: 'skipped' } }).status, 1);
    }
  }));
}

const stagingDoc = 'scripts/release-gate/staging-task.md';
for (const files of [['AGENTS.md'], [stagingDoc], ['AGENTS.md', stagingDoc], [docsPath]]) {
  test('code routing: reviewed prose only on PR and main push ' + files.join(', '), () => temp(dir => {
    const diff = fixture(dir, files[0], () => {
      for (const file of files) write(dir, file, 'before');
    }, () => {
      for (const file of files) write(dir, file, 'after');
    });
    for (const eventName of ['pull_request', 'push']) {
      const outputs = routeDiff(dir, diff, eventName, code);
      assert.deepEqual(code.routes.filter(key => outputs[key] === 'true'), ['docs_only']);
      const jobs = selectedJobs(code, outputs);
      for (const job of code.always) {
        assert.equal(jobs[job], ['security', 'api-scripts-test'].includes(job) ? 'success' : 'skipped', job);
      }
      const options = { outputs, jobs, eventName };
      assert.equal(gate(code, options).status, 0);
      if (eventName === 'push') {
        assert.notEqual(gate(code, { ...options, ref: 'refs/heads/other' }).status, 0);
        assert.notEqual(gate(code, { ...options, absentJobs: ['phone-workflow-test'] }).status, 0);
        assert.notEqual(gate(code, { ...options, jobs: { ...jobs, 'native-103-darwin-test': 'failure' } }).status, 0);
      }
    }
  }));
}

test('code routing: #2980 instructions retain coverage on unexpected push and checkout drift', () => temp(dir => {
  const { base, head } = fixture(dir, 'AGENTS.md', () => write(dir, 'AGENTS.md', 'before'));
  const event = { ref: 'refs/heads/main', before: base, after: head };
  for (const invalid of [{ forced: true }, { ref: 'refs/heads/other' }, { ref: undefined }]) {
    assert.equal(detect(code, dir, 'push', { ...event, ...invalid }).outputs.docs_only, 'false');
  }
  const other = git(dir, ['commit-tree', git(dir, ['rev-parse', head + '^{tree}']), '-p', base, '-m', 'other']);
  git(dir, ['update-ref', 'refs/heads/change', other]);
  assert.equal(detect(code, dir, 'push', event).outputs.docs_only, 'false');
}));

test('code routing: other event types and PR checkout drift retain full coverage', () => temp(dir => {
  const { base, head } = fixture(dir, docsPath, () => write(dir, docsPath, 'old prose\n'));
  const event = { before: base, after: head, merge_group: { base_sha: base, head_sha: head }, pull_request: { base: { sha: base }, head: { sha: head } } };
  for (const eventName of ['push', 'merge_group']) {
    const result = detect(code, dir, eventName, event, eventName === 'merge_group' ? '' : 'main');
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.outputs.docs_only, 'false');
  }

  // GitHub checks out a synthetic merge commit for PR workflows.
  const merge = git(dir, ['commit-tree', git(dir, ['rev-parse', head + '^{tree}']), '-p', base, '-p', head, '-m', 'Merge PR']);
  git(dir, ['update-ref', 'refs/heads/change', merge]);
  const matched = detect(code, dir, 'pull_request', event);
  assert.equal(matched.status, 0, matched.stderr);
  assert.equal(matched.outputs.docs_only, 'true');

  const advancedBase = git(dir, ['commit-tree', git(dir, ['rev-parse', base + '^{tree}']), '-p', base, '-m', 'Main advanced']);
  const stale = detect(code, dir, 'pull_request', { pull_request: { base: { sha: advancedBase }, head: { sha: head } } });
  assert.equal(stale.status, 0, stale.stderr);
  assert.equal(stale.outputs.docs_only, 'false');

  git(dir, ['update-ref', 'refs/heads/change', base]);
  const mismatch = detect(code, dir, 'pull_request', event);
  assert.equal(mismatch.status, 0, mismatch.stderr);
  assert.equal(mismatch.outputs.docs_only, 'false');
}));


test('delivery-audit PRs and main pushes skip only the eight macOS runs', () => temp(dir => {
  const diff = fixture(dir, 'scripts/delivery-audit.mjs', undefined, () => {
    write(dir, 'scripts/delivery-audit.test.mjs', 'test');
    write(dir, 'scripts/delivery-checks.md', 'docs');
  });
  const w = workflow(code);
  for (const eventName of ['pull_request', 'push', 'merge_group']) {
    const outputs = routeDiff(dir, diff, eventName, code);
    const jobs = selectedJobs(code, outputs);
    let skipped = 0;
    for (const job of code.always) {
      const config = w.jobs[job];
      const skip = eventName !== 'merge_group' && config['runs-on'] === 'macos-latest';
      assert.equal(jobs[job], skip ? 'skipped' : 'success', job);
      const matrix = config.strategy?.matrix;
      if (skip) skipped += matrix?.shard?.length ?? matrix?.include?.length ?? 1;
    }
    assert.equal(skipped, eventName === 'merge_group' ? 0 : 8);
    assert.equal(gate(code, { outputs, jobs, eventName }).status, 0);
  }
}));

const healthWorkflow = '.github/workflows/session-health-check.yml';
const healthTest = '.github/workflows/scripts/__tests__/session-health.test.mjs';
const healthScript = 'scripts/sessions/check-health.js';
const registry = 'test-registry.yaml';
const registryBefore = 'tests:\n';
const stagingTest = 'scripts/release-gate/__tests__/business-observations.test.mjs';
const stagingEntry = `  - id: release-business-observations
    path: ${stagingTest}
    type: contract
    ci: L1
    status: active
    product: CI治理
`;
const dashboardEvidence = 'scripts/release-gate/__tests__/dashboard-staging-evidence.test.mjs';
const healthEntry = `  - id: session-health-report-path
    path: scripts/sessions/report-path.test.mjs
    type: unit
    ci: L3
    status: active
    product: 基础设施
`;
const l2Workflow = '.github/workflows/ci-l2-consistency.yml';
const stagingPaths = [
  'scripts/release-gate/staging-task.md',
  ...['business-observations', 'dashboard-business-smoke', 'hz-api-business-smoke', 'replay-history'].flatMap(name => [
    `scripts/release-gate/${name}.mjs`, `scripts/release-gate/__tests__/${name}.test.mjs`,
  ]),
];
for (const [label, paths, entry] of [
  ['#2982', [l2Workflow]],
  ['#2930', stagingPaths, stagingEntry],
  ['#2946', [
    'scripts/release-gate/replay.mjs',
    'scripts/release-gate/staging-task.md',
    'scripts/release-gate/staging-task.mjs',
    'scripts/release-gate/__tests__/replay.test.mjs',
  ]],
  ['#2963', [
    dashboardEvidence,
    'scripts/release-gate/hz-api-staging-evidence.mjs',
    'scripts/release-gate/replay-history.mjs',
    'scripts/release-gate/staging-evidence.mjs',
    'scripts/release-gate/staging-trigger.mjs',
  ]],
  ['staging task', ['scripts/release-gate/staging-task.mjs', dashboardEvidence]],
  ['#2907', [healthWorkflow, healthScript, 'scripts/sessions/report-path.test.mjs'], healthEntry],
  ['#2916', [healthWorkflow, healthScript, healthTest]],
  ['#2920', [healthTest, healthScript, 'scripts/sessions/check-health.test.mjs']],
  ['QR', ['.github/workflows/qr-feishu-notify-verify.yml', 'scripts/sessions/validate-qr-notification.mjs', 'scripts/sessions/qr-notification.test.mjs']],
]) {
  test('isolated operations ' + label + ' retain required Linux checks', () => temp(dir => {
    const diff = fixture(dir, paths[0], () => {
      write(dir, registry, registryBefore);
      if (paths.includes('AGENTS.md')) write(dir, 'AGENTS.md', 'before');
      if (paths.includes(l2Workflow)) write(dir, l2Workflow, 'before');
    }, () => {
      for (const path of paths.slice(1)) write(dir, path, 'changed');
      if (entry) write(dir, registry, registryBefore + entry);
    });
    for (const eventName of ['pull_request', 'push']) for (const p of profiles) {
      const outputs = routeDiff(dir, diff, eventName, p);
      const evidenceOnly = ['#2963', 'staging task'].includes(label);
      const expected = p === code ? ['darwin_unrelated'] : [];
      if (p === code && evidenceOnly) expected.push('staging_only');
      assert.deepEqual(p.routes.filter(route => outputs[route] === 'true'), expected);
      const jobs = selectedJobs(p, outputs);
      assert.equal(gate(p, { outputs, jobs, eventName }).status, 0);
      for (const job of p.always.filter(job => workflow(p).jobs[job]['runs-on'] !== 'macos-latest')) {
        if (evidenceOnly && job === 'phone-workflow-test') {
          assert.equal(jobs[job], 'skipped');
          assert.notEqual(gate(p, { outputs, jobs, eventName, absentJobs: [job] }).status, 0);
          for (const result of ['failure', 'cancelled']) {
            assert.notEqual(gate(p, { outputs, jobs: { ...jobs, [job]: result }, eventName }).status, 0);
          }
          continue;
        }
        assert.equal(jobs[job], 'success', job);
        assert.notEqual(gate(p, { outputs, jobs: { ...jobs, [job]: 'skipped' }, eventName }).status, 0, job);
      }
    }
    if (paths.includes(l2Workflow)) {
      for (const eventName of ['pull_request', 'push']) {
        assert.equal(routeDiff(dir, diff, eventName, orphan).orphan, 'false');
      }
      const event = { before: diff.base, after: diff.head, ref: 'refs/heads/main' };
      for (const invalid of [{ forced: true }, { ref: 'refs/heads/other' }]) {
        assert.equal(detect(code, dir, 'push', { ...event, ...invalid }).outputs.ci, 'true');
      }
    }
    const group = routeDiff(dir, diff, 'merge_group', code);
    assert.equal(group.darwin_unrelated, 'false');
    assert.equal(group.ci, String(paths.some(path => path.startsWith('.github/'))));
  }));
}

test('staging evidence keeps release admission and rejects conflicting skip signals', () => temp(dir => {
  const { jobs } = workflow({ file: 'ci-l1-process.yml' });
  const release = jobs['release-admission-regression'];
  const processGate = jobs['l1-passed'];
  assert.ok(processGate.needs.includes('release-admission-regression'));
  const check = processGate.steps.find(step => step.run?.includes('needs.release-admission-regression.result'));
  const needs = Object.fromEntries(processGate.needs.map(name => [name, { result: 'success' }]));
  assert.equal(runStep(check, { needs }, root).status, 0);
  for (const result of ['skipped', 'failure', 'cancelled']) {
    needs['release-admission-regression'].result = result;
    assert.notEqual(runStep(check, { needs }, root).status, 0);
  }
  assert.equal(release.if, undefined);
  assert.equal(release['continue-on-error'], undefined);
  const step = release.steps.find(step => step.run?.includes('node --test scripts/release-gate/__tests__/*.test.mjs'));
  assert.equal(step.if, undefined);
  assert.equal(step['continue-on-error'], undefined);
  for (const file of ['deployment-archived-method.test.mjs', 'phone-deploy-evidence.test.mjs']) {
    assert.ok(step.run.includes(file));
  }
  const diff = fixture(dir, dashboardEvidence);
  for (const eventName of ['pull_request', 'push']) {
    const outputs = routeDiff(dir, diff, eventName, code);
    assert.equal(outputs.staging_only, 'true');
    const jobs = selectedJobs(code, outputs);
    for (const route of code.routes) {
      const changed = { ...outputs, [route]: String(outputs[route] !== 'true') };
      assert.notEqual(gate(code, { outputs: changed, jobs, eventName }).status, 0, route);
    }
  }
  assert.equal(routeDiff(dir, diff, 'merge_group', code).staging_only, 'false');
  const push = { before: diff.base, after: diff.head, ref: 'refs/heads/main', forced: true };
  assert.equal(detect(code, dir, 'push', push).outputs.staging_only, 'false');
  git(dir, ['update-ref', 'refs/heads/change', diff.base]);
  assert.equal(routeDiff(dir, diff, 'pull_request', code).staging_only, 'false');
}));

for (const [change, edit] of [
  ['added', () => {}],
  ['deleted', dir => rmSync(join(dir, l2Workflow))],
  ['executable', dir => chmodSync(join(dir, l2Workflow), 0o755)],
  ['mixed', dir => write(dir, 'services/phone-adb-controller/index.js', 'changed')],
]) {
  test('#2982 full coverage for L2 workflow ' + change, () => temp(dir => {
    const diff = fixture(dir, l2Workflow, () => {
      if (change !== 'added') write(dir, l2Workflow, 'before');
    }, () => edit(dir));
    for (const eventName of ['pull_request', 'push']) {
      assert.equal(routeDiff(dir, diff, eventName, code).ci, 'true');
      assert.equal(routeDiff(dir, diff, eventName, orphan).orphan, 'true');
    }
  }));
}

for (const [label, path, extra] of [
  ['unknown prose', 'AGENTS.md', 'docs/unreviewed.md'],
  ['controller code', 'AGENTS.md', 'services/phone-adb-controller/index.js'],
  ['replay and repository instructions', 'scripts/release-gate/replay.mjs', 'AGENTS.md'],
  ['controller instructions', dashboardEvidence, 'services/phone-adb-controller/commander/AGENTS.md'],
  ['Darwin code', dashboardEvidence, 'services/phone-adb-controller/runtime-definition.mjs'],
  ['CI routing', dashboardEvidence, 'scripts/ci/detect-changes.mjs'],
  ['test registry drift', stagingTest, registry],
]) {
  test('staging evidence retains Darwin with ' + label, () => temp(dir => {
    const diff = fixture(dir, path, () => {
      write(dir, 'AGENTS.md', 'before');
      write(dir, registry, registryBefore);
    }, () => {
      if (extra) write(dir, extra, extra === registry ? registryBefore + stagingEntry + healthEntry : 'mixed');
    });
    for (const event of ['pull_request', 'push']) {
      const outputs = routeDiff(dir, diff, event, code);
      assert.equal(outputs.darwin_unrelated, 'false');
      assert.equal(outputs.staging_only, 'false');
      assert.equal(selectedJobs(code, outputs)['phone-workflow-test'], 'success');
    }
  }));
}

test('main push rejects invalid selections, missing jobs and mismatched checkout', () => temp(dir => {
  const diff = fixture(dir, stagingTest);
  const outputs = routeDiff(dir, diff, 'push', code);
  assert.equal(outputs.darwin_unrelated, 'true');
  const jobs = selectedJobs(code, outputs);
  const options = { eventName: 'push', outputs, jobs };
  for (const job of code.always) {
    assert.notEqual(gate(code, { ...options, absentJobs: [job] }).status, 0, job);
    for (const result of ['failure', 'cancelled']) {
      assert.notEqual(gate(code, { ...options, jobs: { ...jobs, [job]: result } }).status, 0, job);
    }
  }
  for (const route of code.routes.filter(route => !['darwin_unrelated', 'staging_only'].includes(route))) {
    assert.notEqual(gate(code, { ...options, outputs: { ...outputs, [route]: 'true' } }).status, 0);
  }
  assert.notEqual(gate(code, { ...options, ref: 'refs/heads/other' }).status, 0);
  assert.notEqual(gate(code, { ...options, eventName: 'merge_group' }).status, 0);
  const event = { before: diff.base, after: diff.head, ref: 'refs/heads/main' };
  for (const invalid of [{ ref: 'refs/heads/other' }, { ref: undefined }, { forced: true }]) {
    assert.equal(detect(code, dir, 'push', { ...event, ...invalid }).outputs.darwin_unrelated, 'false');
  }
  const other = git(dir, ['commit-tree', git(dir, ['rev-parse', diff.base + '^{tree}']), '-p', diff.base, '-m', 'other']);
  assert.equal(routeDiff(dir, { ...diff, base: other }, 'push', code).darwin_unrelated, 'false');
  git(dir, ['update-ref', 'refs/heads/change', diff.base]);
  assert.equal(routeDiff(dir, diff, 'push', code).darwin_unrelated, 'false');
}));

for (const [label, content] of [
  ['unrelated registration', registryBefore + healthEntry],
  ['extra registration', registryBefore + stagingEntry + healthEntry],
  ['changed prefix', '# rewritten\n' + registryBefore + stagingEntry],
  ['edited status', registryBefore + stagingEntry.replace('active', 'disabled')],
]) {
  test('staging keeps Darwin for ' + label, () => temp(dir => {
    const diff = fixture(dir, stagingTest, () => write(dir, registry, registryBefore), () => write(dir, registry, content));
    for (const event of ['pull_request', 'push']) assert.equal(routeDiff(dir, diff, event, code).darwin_unrelated, 'false');
  }));
}

for (const path of ['scripts/ci/detect-changes.mjs', 'services/phone-adb-controller/index.js', 'scripts/release-gate/unknown.mjs']) {
  test('operations inspect earlier commits for ' + path, () => temp(dir => {
    const { base, head: first } = fixture(dir, path);
    write(dir, stagingTest, 'new test');
    git(dir, ['add', stagingTest]);
    const head = git(dir, ['commit-tree', git(dir, ['write-tree']), '-p', first, '-m', 'second']);
    git(dir, ['update-ref', 'refs/heads/change', head]);
    assert.equal(routeDiff(dir, { base: first, head }, 'push', code).darwin_unrelated, 'true');
    for (const event of ['pull_request', 'push']) {
      const outputs = routeDiff(dir, { base, head }, event, code);
      assert.equal(outputs.darwin_unrelated, 'false');
      if (path.startsWith('scripts/ci/')) assert.equal(outputs.ci, 'true');
    }
  }));
}

test('test registry alone still runs Darwin', () => temp(dir => {
  const diff = fixture(dir, 'test-registry.yaml');
  assert.equal(routeDiff(dir, diff, 'pull_request', code).darwin_unrelated, 'false');
}));

const videoProvider = 'apps/api/src/services/ali-video-provider.ts';
test('video API PR keeps API tests while Staff UI still runs on push and merge group', () => temp(dir => {
  const diff = fixture(dir, videoProvider, undefined, () =>
    write(dir, 'apps/api/src/services/__tests__/ali-video-provider-boundaries.test.ts', 'test'));
  for (const eventName of ['pull_request', 'push', 'merge_group']) {
    const outputs = routeDiff(dir, diff, eventName, runtime);
    const jobs = selectedJobs(runtime, outputs);
    assert.equal(jobs['api-test'], 'success');
    assert.equal(jobs['staff-skill-eval-ui'], eventName === 'pull_request' ? 'skipped' : 'success');
    assert.equal(gate(runtime, { outputs, jobs, eventName }).status, 0);
    if (eventName !== 'pull_request') {
      assert.notEqual(gate(runtime, { outputs: { ...outputs, staff_eval: 'false' }, jobs, eventName }).status, 0);
    }
  }
}));

for (const [profile, path, route, expected, extras] of [
  [code, healthWorkflow, 'darwin_unrelated', 'true',
    ['scripts/sessions/unknown.js', 'scripts/ci/required-gate.mjs', '.github/workflows/unknown.yml', 'services/agent/package.json']],
  [code, 'scripts/release-gate/replay.mjs', 'darwin_unrelated', 'true',
    ['services/phone-adb-controller/index.js', 'scripts/release-gate/unknown.mjs', 'package.json']],
  [code, 'scripts/delivery-audit.test.mjs', 'darwin_unrelated', 'true',
    ['scripts/unknown.mjs', 'services/phone-adb-controller/index.js', 'apps/dashboard/src/page.tsx']],
  [runtime, videoProvider, 'staff_eval', 'false',
    ['apps/api/src/unknown.ts', 'apps/api/src/routes/staff.ts', 'apps/api/tests/fixtures/staff-skill-eval-server.ts']],
]) {
  test(profile.name + ': unrelated selection requires the matching checkout', () => temp(dir => {
    const diff = fixture(dir, path);
    assert.equal(routeDiff(dir, diff, 'pull_request', profile)[route], expected);
    git(dir, ['update-ref', 'refs/heads/change', diff.base]);
    assert.notEqual(routeDiff(dir, diff, 'pull_request', profile)[route], expected);
  }));
  test(profile.name + ': executable changes retain coverage', () => temp(dir => {
    const diff = fixture(dir, path, undefined, () => chmodSync(join(dir, path), 0o755));
    assert.notEqual(routeDiff(dir, diff, 'pull_request', profile)[route], expected);
  }));
  for (const extra of [...extras, 'package-lock.json', '.github/workflows/ci-l4-runtime.yml']) {
    test(profile.name + ': mixed PR keeps coverage with ' + extra, () => temp(dir => {
      const diff = fixture(dir, path, undefined, () => write(dir, extra, 'mixed'));
      const outputs = routeDiff(dir, diff, 'pull_request', profile);
      assert.notEqual(outputs[route], expected);
      if (path === healthWorkflow) {
        assert.equal(outputs.ci, 'true');
        const jobs = { ...selectedJobs(code, outputs), 'api-lint': 'skipped' };
        assert.notEqual(gate(code, { outputs, jobs }).status, 0);
      }
      if (profile === runtime) assert.equal(selectedJobs(runtime, outputs)['staff-skill-eval-ui'], 'success');
    }));
  }
}

test('GeoAI has no automatic build or online smoke, shared checks still run', () => {
  const { jobs } = workflow(code);
  assert.ok(!('geoai-build' in jobs));
  assert.ok(!('geoai' in jobs.changes.outputs));
  assert.ok(!existsSync(join(root, '.github/workflows/scripts/smoke/geoai-legal-pages-smoke.sh')));
  assert.ok(existsSync(join(root, 'scripts/manual/check-geoai-legal-pages.sh')));
  for (const path of ['apps/geoai/astro.config.mjs', 'package-lock.json', '.github/workflows/ci-l3-code.yml']) {
    temp(dir => {
      const outputs = routeDiff(dir, fixture(dir, path), 'pull_request', code);
      assert.ok(!('geoai' in outputs));
      const selected = selectedJobs(code, outputs);
      assert.equal(selected.security, 'success');
      assert.equal(gate(code, { outputs, jobs: selected }).status, 0);
      assert.notEqual(gate(code, { outputs, jobs: { ...selected, security: 'skipped' } }).status, 0);
    });
  }
});

test('code routing: Dashboard source skips only the Darwin jobs with exact PR evidence', () => temp(dir => {
  const dashboardPath = 'apps/dashboard/src/pages/Example.tsx';
  const { base, head } = fixture(dir, dashboardPath, () => {
    write(dir, dashboardPath, 'old UI\n');
    for (const path of AUTHORING_FILES) write(dir, path, sourceBefore);
  }, () => {
    write(dir, '.dod-cp-example.md', 'verification\n');
    for (const path of AUTHORING_FILES) write(dir, path, sourceAfter);
  });
  const event = { before: base, after: head, merge_group: { base_sha: base, head_sha: head }, pull_request: { base: { sha: base }, head: { sha: head } } };
  const merge = git(dir, ['commit-tree', git(dir, ['rev-parse', head + '^{tree}']), '-p', base, '-p', head, '-m', 'Merge PR']);
  git(dir, ['update-ref', 'refs/heads/change', merge]);
  const workflowConfig = workflow(code);
  const { status, stderr, outputs } = detect(code, dir, 'pull_request', event);
  assert.equal(status, 0, stderr);
  assert.equal(outputs.darwin_unrelated, 'true');
  assert.equal(outputs.docs_only, 'false');
  const jobs = selectedJobs(code, outputs);
  const macJobs = code.always.filter(job => workflowConfig.jobs[job]['runs-on'] === 'macos-latest');
  assert.equal(macJobs.length, 6);
  for (const job of macJobs) assert.equal(jobs[job], 'skipped', job);
  assert.equal(gate(code, { outputs, jobs }).status, 0);
  for (const job of ['dashboard-build', 'phone-workflow-test', 'api-scripts-test', 'security']) {
    assert.equal(jobs[job], 'success', job);
    assert.notEqual(gate(code, { outputs, jobs: { ...jobs, [job]: 'skipped' } }).status, 0);
  }
  for (const job of macJobs) {
    for (const result of ['failure', 'cancelled', '']) assert.notEqual(gate(code, { outputs, jobs: { ...jobs, [job]: result } }).status, 0);
    assert.notEqual(gate(code, { outputs, jobs, absentJobs: [job] }).status, 0);
  }
  assert.notEqual(gate(code, { outputs: { ...outputs, darwin_unrelated: 'false' }, jobs }).status, 0);
  for (const eventName of ['push', 'merge_group']) {
    assert.equal(detect(code, dir, eventName, event, eventName === 'merge_group' ? '' : 'main').outputs.darwin_unrelated, 'false');
    assert.notEqual(gate(code, { outputs, jobs, eventName }).status, 0);
  }
  for (const invalid of [{ agent_modules: 'true' }, { api: 'true' }, { ci: 'true' }, { docs_only: 'true' }]) {
    assert.notEqual(gate(code, { outputs: { ...outputs, ...invalid }, jobs }).status, 0);
  }
  const advancedBase = git(dir, ['commit-tree', git(dir, ['rev-parse', base + '^{tree}']), '-p', base, '-m', 'Main advanced']);
  assert.equal(detect(code, dir, 'pull_request', { pull_request: { base: { sha: advancedBase }, head: { sha: head } } }).outputs.darwin_unrelated, 'false');
  git(dir, ['update-ref', 'refs/heads/change', base]);
  assert.equal(detect(code, dir, 'pull_request', event).outputs.darwin_unrelated, 'false');
}));

test('code routing: standalone Dashboard CSS can skip Darwin', () => temp(dir => {
  const { base, head } = fixture(dir, 'apps/dashboard/src/index.css');
  const result = detect(code, dir, 'pull_request', { pull_request: { base: { sha: base }, head: { sha: head } } });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.outputs.darwin_unrelated, 'true');
}));

for (const path of [
  'apps/dashboard/package.json',
  'apps/api/db/migrations/20260922_220000_leadgen_ssot_tables.sql',
  'services/phone-adb-controller/phone-lock-root.py',
  'scripts/ci/native-103-darwin-tests.mjs',
  '.github/workflows/ci-l3-code.yml',
  '.skills-source.json',
  'package-lock.json',
  'test-registry.yaml',
  'docs/unrelated-but-unproven.md',
]) {
  test('code routing: the Dashboard shortcut keeps Darwin with ' + path, () => temp(dir => {
    const { base, head } = fixture(dir, 'apps/dashboard/src/pages/Example.tsx', () => {}, () => write(dir, path, 'new\n'));
    const result = detect(code, dir, 'pull_request', { pull_request: { base: { sha: base }, head: { sha: head } } });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.outputs.darwin_unrelated, 'false');
  }));
}

for (const [name, change] of [
  ['partial contract headers', dir => write(dir, AUTHORING_FILES[0], sourceAfter)],
  ['contract body changes', dir => {
    for (const path of AUTHORING_FILES) write(dir, path, sourceAfter);
    write(dir, AUTHORING_FILES[0], sourceAfter.replace('2.0.0', '2.0.1'));
  }],
  ['a symlink', (dir, path) => {
    rmSync(join(dir, path));
    symlinkSync('../README.md', join(dir, path));
  }],
  ['a mode change', (dir, path) => chmodSync(join(dir, path), 0o755)],
  ['an unclassified side of a rename', (dir, path) => renameSync(join(dir, 'outside.tsx'), join(dir, path))],
]) {
  test('code routing: the Dashboard shortcut keeps Darwin with ' + name, () => temp(dir => {
    const path = 'apps/dashboard/src/pages/Example.tsx';
    const { base, head } = fixture(dir, path, () => {
      write(dir, path, 'old UI\n');
      write(dir, 'outside.tsx', 'outside\n');
      for (const contract of AUTHORING_FILES) write(dir, contract, sourceBefore);
    }, () => change(dir, path));
    const result = detect(code, dir, 'pull_request', { pull_request: { base: { sha: base }, head: { sha: head } } });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.outputs.darwin_unrelated, 'false');
  }));
}

test('code routing: workflow admission and independent security/patrol checks stay required', () => {
  const w = workflow(code);
  for (const event of ['pull_request', 'push', 'merge_group']) {
    assert.ok(Object.hasOwn(w.on, event));
    assert.equal(w.on[event]?.paths, undefined);
    assert.equal(w.on[event]?.['paths-ignore'], undefined);
  }
  const aggregate = w.jobs[code.gate];
  assert.equal(aggregate.name, 'L3 Code Gate Passed');
  assert.equal(aggregate.if, 'always()');
  assert.equal(aggregate['continue-on-error'], undefined);
  assert.equal(aggregate.steps.find(step => step.run).if, undefined);
  for (const job of ['security', 'api-scripts-test']) {
    assert.ok(aggregate.needs.includes(job));
    assert.equal(w.jobs[job].if, undefined);
    assert.equal(w.jobs[job].needs, undefined);
    assert.equal(w.jobs[job]['continue-on-error'], undefined);
  }
  for (const [job, command] of [
    ['security', 'bash .github/workflows/scripts/audit-gate.sh .'],
    ['security', 'bash .github/workflows/scripts/audit-gate.sh apps/dashboard'],
    ['api-scripts-test', 'node --test scripts/phone-account-patrol/implementation-regression.test.mjs'],
  ]) {
    const step = w.jobs[job].steps.find(step => step.run === command);
    assert.ok(step, command);
    assert.equal(step.if, undefined);
    assert.equal(step['continue-on-error'], undefined);
  }
});

const pin = '.skills-source.json';
const lock = JSON.parse(readFileSync(join(root, pin), 'utf8'));
function pinChange(dir, extra = () => {}) {
  return fixture(dir, pin, () => write(dir, pin, JSON.stringify({ ...lock, revision: 'a'.repeat(40) })), () => {
    write(dir, pin, JSON.stringify({ ...lock, revision: 'b'.repeat(40) }));
    extra();
  });
}
function routeDiff(dir, { base, head }, eventName, profile) {
  const event = { ref: 'refs/heads/main', before: base, after: head, pull_request: { base: { sha: base }, head: { sha: head } }, merge_group: { base_sha: base, head_sha: head } };
  const result = detect(profile, dir, eventName, event);
  assert.equal(result.status, 0, result.stderr);
  return result.outputs;
}

for (const eventName of ['pull_request', 'push', 'merge_group']) {
  test('skill revision selects only its consumers on ' + eventName, () => temp(dir => {
    const diff = pinChange(dir);
    for (const p of profiles) {
      const outputs = routeDiff(dir, diff, eventName, p);
      const skipEpoch = p === code && eventName === 'pull_request';
      assert.deepEqual(outputs, Object.fromEntries(p.routes.map(k => [k, String(skipEpoch && k === 'epoch_unrelated')])));
      const jobs = skipEpoch ? Object.fromEntries(code.always.filter(k => k.startsWith('epoch-')).map(k => [k, 'skipped'])) : {};
      assert.equal(gate(p, { outputs, jobs, eventName }).status, 0);
      if (skipEpoch) for (const job of code.always) {
        if (!jobs[job]) assert.notEqual(gate(p, { outputs, jobs: { ...jobs, [job]: 'skipped' } }).status, 0);
        assert.notEqual(gate(p, { outputs, jobs, absentJobs: [job] }).status, 0);
      }
    }
  }));
}

for (const [path, expected] of [
  ['ci-l4-integration.yml', [[], [], ['api']]],
  ['wechat-cs-e2e.yml', [[], [], ['api']]],
  ['agent-installpack.yml', [[], [], []]],
  ['agent-qr-windows-verify.yml', [[], [], []]],
  ['scripts/manual/installer-env-reset-smoke.sh', [[], [], []]],
  ['scripts/line02-process-job.cs', [[], [], []]],
  ['e2e-dashboard-operations-windows.yml', [[], ['dashboard'], []]],
  ['e2e-staff-skill-eval.yml', [[], ['staff_hub', 'staff_eval'], []]],
  ['skills-source-check.yml', [[], [], []]],
]) {
  test('workflow consumers for ' + path, () => temp(dir => {
    const diff = fixture(dir, '.github/workflows/' + path);
    profiles.forEach((p, i) => {
      const outputs = routeDiff(dir, diff, 'push', p);
      assert.deepEqual(p.routes.filter(key => outputs[key] === 'true'), expected[i], p.name);
    });
  }));
}

for (const [path, content] of [
  ['.github/workflows/unknown.yml', 'new'],
  ['.github/actions/skills-source/action.yml', 'changed'],
  [pin, JSON.stringify({ ...lock, loader_sha256: '0'.repeat(64) })],
  [pin, '{broken'],
]) {
  test('shared or uncertain change keeps full coverage for ' + path + ' ' + content.slice(0, 3), () => temp(dir => {
    const diff = pinChange(dir, () => write(dir, path, content));
    for (const p of profiles) {
      const outputs = routeDiff(dir, diff, 'pull_request', p);
      for (const key of p.routes) assert.equal(outputs[key], String(!['docs_only', 'darwin_unrelated', 'epoch_unrelated', 'staging_only'].includes(key)), key);
    }
  }));
}

test('a pin cannot mask native and service changes', () => temp(dir => {
  const diff = pinChange(dir, () => {
    write(dir, 'services/phone-adb-controller/phone-lock-root.py', 'changed');
    write(dir, 'services/agent/src/index.ts', 'changed');
  });
  const outputs = routeDiff(dir, diff, 'pull_request', code);
  assert.equal(outputs.darwin_unrelated, 'false');
  assert.equal(outputs.epoch_unrelated, 'false');
  assert.equal(outputs.agent_modules, 'true');
  const runtime = profiles.find(p => p.name === 'runtime');
  const selected = routeDiff(dir, diff, 'pull_request', runtime);
  assert.equal(selected.agent, 'true');
  assert.equal(selected.staff_hub, 'false');
}));

test('leadgen contract and profile updates keep Linux and native phone coverage', () => temp(dir => {
  const diff = pinChange(dir, () => {
    write(dir, 'product-map/contracts/douyin_inbox_review.yaml', 'updated');
    write(dir, 'services/phone-adb-controller/registered-activity/profiles/douyin_inbox_review.json', '{}');
    write(dir, 'services/phone-adb-controller/__tests__/douyin-inbox-review.test.mjs', 'updated');
  });
  assert.equal(routeDiff(dir, diff, 'pull_request', code).epoch_unrelated, 'true');
  git(dir, ['update-ref', 'refs/heads/change', diff.base]);
  assert.equal(routeDiff(dir, diff, 'pull_request', code).epoch_unrelated, 'false');
}));

const orphan = { name: 'orphan', file: 'e2e-orphan-consolidation-windows.yml', gate: 'orphan-e2e-gate', always: [], routes: ['orphan'] };
const windowsJob = 'playwright-orphan-consolidation';
const phoneShardTest = '.github/workflows/scripts/__tests__/phone-workflow-ci-sharding.test.mjs';
test('orphan skips Windows only for verified phone sharding changes', () => temp(dir => {
  const diff = fixture(dir, phoneShardTest, () => {}, () =>
    write(dir, '.github/workflows/ci-l3-code.yml', 'changed'));
  for (const eventName of ['pull_request', 'push']) {
    const outputs = routeDiff(dir, diff, eventName, orphan);
    assert.equal(outputs.orphan, 'false');
    const jobs = selectedJobs(orphan, outputs);
    assert.equal(jobs[windowsJob], 'skipped');
    assert.equal(gate(orphan, { outputs, jobs, eventName }).status, 0);
    assert.equal(routeDiff(dir, diff, eventName, code).ci, 'true');
  }
  assert.equal(routeDiff(dir, diff, 'merge_group', orphan).orphan, 'true');
  assert.equal(detect(orphan, dir, 'push', { before: diff.base, after: diff.head, ref: 'refs/heads/main', forced: true }).outputs.orphan, 'true');
  git(dir, ['update-ref', 'refs/heads/change', diff.base]);
  assert.equal(routeDiff(dir, diff, 'pull_request', orphan).orphan, 'true');
}));

test('orphan still runs for mixed changes and rejects skipped, missing and failed checks', () => {
  for (const path of ['apps/api/src/app.ts', 'apps/dashboard/e2e/module-health.spec.ts', 'package-lock.json',
    'services/phone-adb-controller/index.js', 'scripts/ci/required-gate.mjs',
    'scripts/ci/detect-changes.mjs', '.github/workflows/' + orphan.file, '.github/workflows/unknown.yml', registry]) {
    temp(dir => {
      const diff = fixture(dir, phoneShardTest, () => write(dir, registry, registryBefore), () =>
        write(dir, path, path === registry ? registryBefore + healthEntry : 'changed'));
      for (const event of ['pull_request', 'push']) {
        assert.equal(routeDiff(dir, diff, event, orphan).orphan, 'true', path);
        const flags = routeDiff(dir, diff, event, code);
        assert.equal(flags.ci, 'true', path);
        assert.equal(flags.darwin_unrelated, 'false', path);
      }
    });
  }
  const outputs = { orphan: 'true' };
  assert.equal(selectedJobs(orphan, outputs)[windowsJob], 'success');
  assert.equal(gate(orphan, { outputs, jobs: { [windowsJob]: 'success' } }).status, 0);
  for (const result of ['skipped', 'failure', 'cancelled']) {
    assert.notEqual(gate(orphan, { outputs, jobs: { [windowsJob]: result } }).status, 0);
    assert.notEqual(gate(orphan, { result }).status, 0);
  }
  assert.notEqual(gate(orphan, { outputs, absentJobs: [windowsJob] }).status, 0);
});

test('each business workflow selects its own checks and ignores a standalone revision bump', () => temp(dir => {
  const business = [
    { name: 'wechat', file: 'wechat-cs-e2e.yml', selected: ['cs_backend', 'android_cs'] },
    { name: 'lead', file: 'e2e-line02-lead-human-handoff-windows.yml', selected: ['lead'] },
    { ...orphan, selected: ['orphan'] },
    { name: 'android', file: 'android-agent-ci.yml', selected: ['android'] },
  ];
  const pinDiff = pinChange(dir);
  for (const p of business) {
    const outputs = routeDiff(dir, pinDiff, 'pull_request', p);
    assert.ok(Object.values(outputs).every(value => value === 'false'));
    temp(work => {
      const diff = fixture(work, '.github/workflows/' + p.file);
      const selected = routeDiff(work, diff, 'pull_request', p);
      assert.deepEqual(Object.keys(selected).filter(k => selected[k] === 'true'), p.selected);
    });
  }
}));
