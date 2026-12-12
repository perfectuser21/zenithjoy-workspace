// 仅验证 smoke 编排与失败传播；实际业务回归由 smoke 调用真实 node --test 独立执行。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import YAML from 'yaml';
const script = new URL('../../../.github/workflows/scripts/smoke/capability-phone-regression-smoke.sh', import.meta.url).pathname;
function run(t, mode = 'pass') {
  const dir = mkdtempSync(join(tmpdir(), 'capability-smoke-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const calls = join(dir, 'node-argv');
  writeFileSync(join(dir, 'node'), `#!/bin/sh\nprintf '%s\\n' "$@" > "$SMOKE_TEST_CALLS"\ncase "$SMOKE_TEST_MODE" in\nfail) echo 'not ok 1 - injected runner failure'; exit 29;;\nskip) echo 'ok 1 - unavailable dependency # SKIP'; echo '# skipped 1';;\n*) echo 'ok 1 - orchestration fixture'; echo '# skipped 0';;\nesac\n`, { mode: 0o755 });
  return { ...spawnSync('bash', [script], { cwd: tmpdir(), encoding: 'utf8', env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, SMOKE_TEST_CALLS: calls, SMOKE_TEST_MODE: mode } }), calls };
}
test('回归入口从任意目录选择实际动态套，不混入 phone-wall，不冒充业务执行', t => {
  const result = run(t);
  assert.equal(result.status, 0, result.stderr);
  const args = readFileSync(result.calls, 'utf8');
  assert.match(args, /--test\n/);
  for (const name of ['wf-run-retired', 'legacy-harvest-retirement', 'discover-benchmark', 'benchmark-profile-discovery', 'wf-limits', 'device-job-claimer', 'phone-lock-lifecycle', 'phone-recovery', 'lease-heartbeat']) assert.ok(args.includes(`/${name}.test.mjs`), name);
  for (const name of ['phone-actions-in-lock', 'runtime-start-e2e', 'wf-run-deadline-e2e', 'wf-run-prepare-error-log', 'wf-run', 'batch2-activity-budget']) assert.ok(!args.includes(`/${name}.test.mjs`), `退役测试不得进入现役 smoke: ${name}`);
  const suites = args.split('\n').filter(arg => arg.endsWith('.test.mjs'));
  assert.equal(suites.length, 9, '保留当前九项通用与 benchmark 回归');
  assert.equal(new Set(suites).size, suites.length, 'do not run duplicate suite entries');
  for (const suite of suites) assert.ok(existsSync(suite), 'selected suite must exist: '+suite);
  assert.doesNotMatch(args, /phone-wall-push|wall-lib|wall-report\.test/);
  assert.match(result.stdout, /PASS capability-phone-regression-smoke/);
  assert.match(result.stdout, /regression_only/);
});
test('动态套失败必须传播原退出码，禁止输出 PASS', t => {
  const result = run(t, 'fail');
  assert.equal(result.status, 29, result.stderr);
  assert.doesNotMatch(result.stdout, /PASS capability-phone-regression-smoke/);
});
test('任何动态用例跳过都拒绝宣称完整回归通过', t => {
  const result = run(t, 'skip');
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /跳过/);
  assert.doesNotMatch(result.stdout, /PASS capability-phone-regression-smoke/);
});
function capabilityDependency(workflow, wrapper, installer) {
 const step=Object.values(YAML.parse(workflow).jobs).flatMap(j=>j.steps||[]).find(s=>s.run?.includes('prepare-smoke-os-packages.sh'));
 assert.ok(step,'正式Smoke必须调用固定依赖准备入口');
 assert.match(step.run,/^timeout 420s bash \.github\/workflows\/scripts\/prepare-smoke-os-packages\.sh$/);
 const packages=wrapper.match(/^packages=\(([^)]*)\)$/m)?.[1].split(/\s+/);assert.ok(packages,'显式安装包数组必须存在');
 for(const required of ['zsh','python3','jq','libxml2-utils'])assert.ok(packages.includes(required),'missing required package: '+required);
 assert.match(wrapper,/if ! command -v ffmpeg[^\n]*packages\+=\(ffmpeg\)/);
 assert.match(wrapper,/^bash \.github\/workflows\/scripts\/prepare-openclaw-os-packages\.sh[^\n]*"\$\{packages\[@\]\}"$/m);
 for(const tool of ['zsh','python3','jq','xmllint'])assert.match(wrapper,new RegExp('^'+tool+' --version$','m'));
 assert.match(installer,/stage official-install sudo env DEBIAN_FRONTEND=noninteractive LC_ALL=C apt-get "\$\{isolated\[@\]\}" "\$\{opts\[@\]\}" install -y "\$@"/);
}
const smokeWrapper=readFileSync(new URL('../../../.github/workflows/scripts/prepare-smoke-os-packages.sh',import.meta.url),'utf8');
const signedInstaller=readFileSync(new URL('../../../.github/workflows/scripts/prepare-openclaw-os-packages.sh',import.meta.url),'utf8');
test('完整动态回归进入必绿基线，Glob runner显式安装所选套的真实依赖',()=>{
 const baseline=readFileSync(new URL('../../../.github/workflows/scripts/smoke-baseline.txt',import.meta.url),'utf8').split('\n');
 assert.ok(baseline.includes('capability-phone-regression-smoke.sh'),'新动态回归必须纳入必绿棘轮');
 const workflow=readFileSync(new URL('../../../.github/workflows/ci-smoke-glob-runner.yml',import.meta.url),'utf8');
 capabilityDependency(workflow,smokeWrapper,signedInstaller);
 const install=Object.values(YAML.parse(workflow).jobs).flatMap(job=>job.steps||[]).find(step=>step.run?.includes('npm ci --workspace=apps/api'));assert.ok(install);
 for(const flag of ['--workspace=apps/api','--workspace=apps/agent-panel','--include-workspace-root'])assert.ok(install.run.split(/\s+/).includes(flag),'missing locked install flag: '+flag);
});
test('capability依赖守卫拒绝包缺失、准备入口或helper断链及漏版本核验',()=>{
 const workflow=readFileSync(new URL('../../../.github/workflows/ci-smoke-glob-runner.yml',import.meta.url),'utf8');
 for(const pkg of ['zsh','python3','jq','libxml2-utils'])assert.throws(()=>capabilityDependency(workflow,smokeWrapper.replace(/^packages=\(([^)]*)\)$/m,(_all,packages)=>'packages=('+packages.split(/\s+/).filter(p=>p!==pkg).join(' ')+')'),signedInstaller));
 for(const tool of ['zsh','python3','jq','xmllint'])assert.throws(()=>capabilityDependency(workflow,smokeWrapper.replace('\n'+tool+' --version\n','\ntrue\n'),signedInstaller));
 for(const wrapper of [smokeWrapper.replace('prepare-openclaw-os-packages.sh','unrelated.sh'),smokeWrapper.replace('"${packages[@]}"','"zsh"')])assert.throws(()=>capabilityDependency(workflow,wrapper,signedInstaller));
 assert.throws(()=>capabilityDependency(workflow.replace('prepare-smoke-os-packages.sh','unrelated.sh'),smokeWrapper,signedInstaller));
 assert.throws(()=>capabilityDependency(workflow,smokeWrapper,signedInstaller.replaceAll('install -y "$@"','install -y zsh')));
});
test('OpenClaw全套执行真实YAML契约前安装已锁定根依赖，不靠全局包或跳过',()=>{
 const workflow=readFileSync(new URL('../../../.github/workflows/ci-l3-code.yml',import.meta.url),'utf8');
 const job=workflow.split('  openclaw-scripts-test:')[1].split('  api-scripts-test:')[0];
 assert.match(job,/run: npm ci --ignore-scripts --workspaces=false/);
 assert.ok(job.indexOf('npm ci --ignore-scripts --workspaces=false')<job.indexOf('run: node --test'));
});
test('聚合动态回归使用180秒有界时限，普通smoke仍90秒',()=>{
 const workflow=readFileSync(new URL('../../../.github/workflows/ci-smoke-glob-runner.yml',import.meta.url),'utf8');
 const fn=workflow.match(/script_timeout\(\) \{[\s\S]*?\n\s*\}/)?.[0];assert.ok(fn);
 const result=spawnSync('bash',['-c',`${fn}\nscript_timeout capability-phone-regression-smoke.sh\nscript_timeout ordinary-smoke.sh`],{encoding:'utf8'});
 assert.equal(result.status,0,result.stderr);assert.deepEqual(result.stdout.trim().split('\n'),['180','90']);
});

const gp2Smoke = new URL('../../../.github/workflows/scripts/smoke/golden-path-2-smoke.sh', import.meta.url);
test('retired Kotlin model gate is absent without claiming Skill acceptance', () => {
 const smoke=readFileSync(gp2Smoke,'utf8');
 assert.doesNotMatch(smoke,/^echo "▶ Step (?:8(?:[a-d])?|23(?:[a-c])?):/m,'retired Kotlin model steps must not run');
 assert.doesNotMatch(smoke,/\b(?:S8_TMP|S23A_TMP|S23B_TMP|S23C_TMP)\b/,'retired resources must not be referenced even during cleanup');
 for (const endpoint of ['/collect/start','/account-scan/trigger','/build-assignments','/dispatch/build','/dispatch/run']) {
  assert.equal(smoke.includes('/api/acquisition'+endpoint),false,`retired endpoint ${endpoint} must not be called by shared smoke`);
 }
 assert.match(smoke,/SKILL_DEVICE_ACCEPTANCE=not_verified/,'legacy cleanup cannot claim new Skill/device acceptance');
 assert.match(smoke,/# Step 41：/,'current company isolation guard remains');
});
