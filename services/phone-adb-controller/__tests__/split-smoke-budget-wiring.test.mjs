import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,realpathSync,mkdirSync,writeFileSync,readFileSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'../../..');
const expectedFiles=[
  "services/phone-adb-controller/__tests__/adb-existing-route.test.mjs",
  "services/phone-adb-controller/__tests__/managed-adb-policy.test.mjs",
  "services/phone-adb-controller/__tests__/managed-adb-client.test.mjs",
  "services/phone-adb-controller/__tests__/adb-host-service.test.mjs",
  "services/phone-adb-controller/__tests__/adb-host-maintenance.test.mjs",
  "services/phone-adb-controller/__tests__/adb-mmv-policy-install.test.mjs",
  "services/phone-adb-controller/__tests__/adb-host-terminal.test.mjs",
  "services/phone-adb-controller/__tests__/managed-adb-deployment.test.mjs",
  "services/phone-adb-controller/__tests__/central-device-lease.test.mjs",
  "services/phone-adb-controller/__tests__/phone-lock-uuid.test.mjs",
  "services/phone-adb-controller/__tests__/phone-lock-task-transfer.test.mjs",
  "services/phone-adb-controller/__tests__/no-prewritten-leadgen-phone-actions.test.mjs",
  "services/phone-adb-controller/__tests__/native-asr.test.mjs",
  "scripts/product-map/__tests__/leadgen-methods.test.js",
  "scripts/product-map/__tests__/leadgen-split-contracts.test.js",
  "scripts/product-map/__tests__/leadgen-workflow-skill.test.js",
  "scripts/product-map/__tests__/foundation-artifacts.test.js",
  "services/phone-adb-controller/__tests__/maintenance-task-purpose.test.mjs",
  "services/phone-adb-controller/__tests__/deployment-preflight.test.mjs",
  "services/phone-adb-controller/__tests__/deployment-publish-release.test.mjs",
  "services/phone-adb-controller/__tests__/deployment-fixed-source.test.mjs",
  "services/phone-adb-controller/__tests__/deployment-prepare.test.mjs",
  "services/phone-adb-controller/__tests__/deployment-release-evidence.test.mjs",
  "services/phone-adb-controller/__tests__/deployment-unified.test.mjs",
  "services/phone-adb-controller/__tests__/native-business-router.test.mjs",
  "services/phone-adb-controller/__tests__/native-business-dispatch.test.mjs",
  "services/phone-adb-controller/__tests__/native-business-no-legacy.test.mjs",
  "services/phone-adb-controller/__tests__/managed-pg-loader.test.mjs",
  "services/phone-adb-controller/__tests__/outbox-delivery.test.mjs",
  "services/phone-adb-controller/__tests__/native-operation-receipt.test.mjs",
  "services/phone-adb-controller/__tests__/preflight-recorder.test.mjs",
  "services/phone-adb-controller/__tests__/legacy-release-guard.test.mjs",
  "services/phone-adb-controller/__tests__/deployment-current-skill-source.test.mjs",
  "services/phone-adb-controller/__tests__/split-smoke-budget-wiring.test.mjs",
  "services/phone-adb-controller/__tests__/leadgen-skill-source-contract.test.mjs",
  "services/phone-adb-controller/__tests__/drift-check.test.mjs",
  "services/phone-adb-controller/__tests__/wf-run-retired.test.mjs"
];

function run(fail='',bootstrapExit=0, group, registeredEntrypoint, sourceDirect=false) {
 const dir=realpathSync(mkdtempSync(join(tmpdir(),'split-smoke-wiring-'))); const bin=join(dir,'bin'), log=join(dir,'calls.jsonl'); mkdirSync(bin);
 const shim=`#!${process.execPath}\nimport fs from 'node:fs';\nimport {spawnSync} from 'node:child_process';\nconst args=process.argv.slice(2);if(args[0]==='scripts/ci/implementation-skill-source.mjs'&&args[1]==='--install-regression-skills'){const r=spawnSync('/bin/bash',['scripts/ensure-skills-source.sh',args[2]],{stdio:'inherit'});process.exit(r.status??1);}if(!fs.existsSync(process.env.SMOKE_BOOTSTRAP_LOG))process.exit(19);fs.appendFileSync(process.env.SMOKE_WIRING_LOG,JSON.stringify({args,home:process.env.HOME??null})+'\\n');if(process.env.SMOKE_WIRING_FAIL&&(args.includes(process.env.SMOKE_WIRING_FAIL)||(process.env.SMOKE_WIRING_FAIL==='home-free'&&process.env.HOME===undefined)))process.exit(13);\n`;
 writeFileSync(join(bin,'node'),shim,{mode:0o755});
 const bootstrap=join(dir,'bootstrap.log');
 mkdirSync(join(dir,'scripts/smoke'),{recursive:true});
 writeFileSync(join(dir,'scripts/smoke/leadgen-split-smoke.sh'),readFileSync(join(root,'scripts/smoke/leadgen-split-smoke.sh')));
 if(registeredEntrypoint)writeFileSync(join(dir,registeredEntrypoint),readFileSync(join(root,registeredEntrypoint)));
 writeFileSync(join(dir,'scripts/ensure-skills-source.sh'),'printf \"%s\\n\" \"$1\" >> \"$SMOKE_BOOTSTRAP_LOG\"\nexit \"$SMOKE_BOOTSTRAP_EXIT\"\n');
 writeFileSync(log,'');
 const args=sourceDirect?['-c','node scripts/ci/implementation-skill-source.mjs --install-regression-skills "$PWD"; source scripts/smoke/leadgen-split-smoke.sh; run_leadgen_regressions --workflow']:[registeredEntrypoint||'scripts/smoke/leadgen-split-smoke.sh',...(group?[group]:[])];
 const result=spawnSync('/bin/bash',args,{cwd:dir,encoding:'utf8',env:{...process.env,PATH:bin+':'+process.env.PATH,HOME:join(dir,'caller-home'),SMOKE_WIRING_LOG:log,SMOKE_WIRING_FAIL:fail,SMOKE_BOOTSTRAP_LOG:bootstrap,SMOKE_BOOTSTRAP_EXIT:String(bootstrapExit)},timeout:10000});
 const entries=readFileSync(log,'utf8').trim();
 const calls=entries?entries.split('\n').map(x=>JSON.parse(x)):[];
 const bootstraps=existsSync(bootstrap)?readFileSync(bootstrap,'utf8').trim().split('\n'):[];
 rmSync(dir,{recursive:true,force:true});return {result,calls,bootstraps,dir};
}
test('split smoke executes every required generic test file once in one ordinary node:test invocation',()=>{
 const {result,calls}=run();assert.equal(result.status,0,result.stderr);
 const full=calls.filter(c=>c.args.includes('--test')&&!c.args.some(x=>x.startsWith('--test-name-pattern')));
 assert.equal(full.length,1,'serial duplicate invocations exceed the fixed 300-second assertion budget');
 assert.ok(full[0].args.includes('--test-concurrency=4'),'bounded file-level concurrency is required; preserve serial subtests');
 assert.ok(!full[0].args.some(x=>/^--test-(?:skip-pattern|only|todo)(?:=|$)/.test(x)),'complete suite must not skip or select individual tests');
 const files=full[0].args.filter(x=>x.endsWith('.test.mjs')||x.endsWith('.test.js'));
 assert.equal(new Set(files).size,files.length,'ordinary complete suite repeats a file');
 assert.deepEqual([...files].sort(),[...expectedFiles].sort(),'complete suite file set changed');
 for(const file of expectedFiles){assert.ok(files.includes(file),'lost required test coverage: '+file);assert.ok(existsSync(join(root,file)),'missing required test file: '+file);}
 assert.ok(files.includes('services/phone-adb-controller/__tests__/split-smoke-budget-wiring.test.mjs'));
 assert.equal(calls.filter(c=>c.args[0]==='scripts/product-map/leadgen-methods.mjs').length,1);
});
test('two registered smoke groups partition every complete file without repeating prelude tests',()=>{
 const full=run();
 const phone=run('',0,undefined,'scripts/smoke/leadgen-registered-phone-smoke.sh');
 const workflow=run('',0,undefined,'scripts/smoke/leadgen-registered-workflow-smoke.sh');
 const complete=(calls)=>calls.filter(c=>c.args.includes('--test')&&!c.args.some(x=>x.startsWith('--test-name-pattern')));
 const files=(calls)=>complete(calls).flatMap(c=>c.args.filter(x=>/\.test\.[cm]?js$/.test(x)));
 for(const group of [full,phone,workflow])assert.equal(group.result.status,0,group.result.stderr);
 const deviceFiles=files(phone.calls),workflowFiles=files(workflow.calls),both=[...deviceFiles,...workflowFiles];
 assert.deepEqual(new Set(deviceFiles.filter(file=>workflowFiles.includes(file))),new Set());
 assert.deepEqual([...both].sort(),files(full.calls).sort());
 assert.equal(complete(phone.calls).length,1);
 assert.equal(complete(workflow.calls).length,1);
 assert.ok(deviceFiles.some(p=>p.endsWith('/adb-existing-route.test.mjs')));
 assert.ok(workflowFiles.some(p=>p.endsWith('/native-business-router.test.mjs')));
 const prelude=[...phone.calls,...workflow.calls].filter(c=>c.args[0]==='scripts/product-map/leadgen-methods.mjs');
 const homeFree=[...phone.calls,...workflow.calls].filter(c=>c.home===null&&c.args.some(x=>x.startsWith('--test-name-pattern')));
 assert.equal(prelude.length,1);
 assert.equal(homeFree.length,1);
 assert.equal(run('services/phone-adb-controller/__tests__/adb-existing-route.test.mjs',0,'--phone').result.status,13);
 assert.equal(run('services/phone-adb-controller/__tests__/native-business-router.test.mjs',0,'--workflow').result.status,13);
 assert.notEqual(run('',0,'--incorrect').result.status,0);
});

test('split smoke keeps a real HOME-free generic authorization regression',()=>{
 const {result,calls}=run();assert.equal(result.status,0,result.stderr);
 const isolated=calls.filter(c=>c.home===null&&c.args.some(x=>x.startsWith('--test-name-pattern')));
 assert.equal(isolated.length,1);
 assert.ok(isolated[0].args.includes('--test-name-pattern=Brain 读取拒绝'));
 assert.ok(isolated[0].args.includes('services/phone-adb-controller/__tests__/native-business-router.test.mjs'));
});
test('split smoke propagates both methods validation and complete-suite failures',()=>{
 for(const fail of ['scripts/product-map/leadgen-methods.mjs','services/phone-adb-controller/__tests__/native-business-router.test.mjs','services/phone-adb-controller/__tests__/native-business-no-legacy.test.mjs','services/phone-adb-controller/__tests__/native-operation-receipt.test.mjs','services/phone-adb-controller/__tests__/preflight-recorder.test.mjs','home-free']){
  const {result}=run(fail);assert.equal(result.status,13,result.stderr);
 }
});

test('被不启用 errexit 的 shell 调用时，方法或测试失败仍原码返回',()=>{
 for(const fail of ['scripts/product-map/leadgen-methods.mjs','services/phone-adb-controller/__tests__/native-operation-receipt.test.mjs'])
  assert.equal(run(fail,0,undefined,undefined,true).result.status,13);
});

test('split smoke bootstraps its own workspace once before methods and refuses bootstrap failure',()=>{
 const ok=run();assert.equal(ok.result.status,0,ok.result.stderr);
 assert.deepEqual(ok.bootstraps,[ok.dir]);
 assert.equal(ok.calls[0].args[0],'scripts/product-map/leadgen-methods.mjs');
 const failed=run('',23);assert.equal(failed.result.status,23,failed.result.stderr);
 assert.deepEqual(failed.bootstraps,[failed.dir]);assert.deepEqual(failed.calls,[]);
 assert.ok(!failed.result.stdout.includes('PASS'));
});

test('纯 Skill 正式分组运行实际通用设备与业务宿主回归，并拒绝已退役执行器测试',()=>{
 const {result,calls}=run();assert.equal(result.status,0,result.stderr);
 const tests=calls.filter(c=>c.args.includes('--test')&&!c.args.some(x=>x.startsWith('--test-name-pattern'))).flatMap(c=>c.args.filter(x=>/\.test\.[cm]?js$/.test(x)));
 for(const suffix of ['native-asr.test.mjs','central-device-lease.test.mjs','native-business-router.test.mjs','native-business-no-legacy.test.mjs','legacy-release-guard.test.mjs'])assert.ok(tests.some(f=>f.endsWith('/'+suffix)),suffix);
 for(const suffix of ['leadgen-workflow.test.mjs','leadgen-client.test.mjs','leadgen-discovery.test.mjs','standalone-outreach-tools.test.mjs'])assert.equal(tests.some(f=>f.endsWith('/'+suffix)),false,suffix);
});
