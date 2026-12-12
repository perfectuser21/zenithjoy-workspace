import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,realpathSync,mkdirSync,writeFileSync,readFileSync,rmSync,copyFileSync,symlinkSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import YAML from 'yaml';
import {gates} from '../../../scripts/ci/required-gate.mjs';
import {openclawStep,captureNodeArgs} from '../../../.github/workflows/scripts/__tests__/helpers/openclaw-selection.mjs';
const path='.github/workflows/scripts/smoke/commander-codex-agent-smoke.sh';
function run(fail){
 const dir=realpathSync(mkdtempSync(join(tmpdir(),'commander-bootstrap-')));
 try{
  mkdirSync(join(dir,'.github/workflows/scripts/smoke'),{recursive:true});mkdirSync(join(dir,'scripts'),{recursive:true});mkdirSync(join(dir,'bin'));
  writeFileSync(join(dir,path),readFileSync(new URL('../../../'+path,import.meta.url)));
  writeFileSync(join(dir,'scripts/ensure-skills-source.sh'),'printf "bootstrap:%s\\n" "$1" >> "$TRACE"\nexit "${BOOTSTRAP_EXIT:-0}"\n');
  for(const name of ['node','python3'])writeFileSync(join(dir,'bin',name),'#!/bin/sh\nprintf "'+name+':%s\\n" "$*" >> "$TRACE"\n[ "$1" != scripts/ci/implementation-skill-source.mjs ] || exec /bin/bash scripts/ensure-skills-source.sh "$3"\n',{mode:0o755});
  writeFileSync(join(dir,'bin/bash'),'#!/bin/sh\n[ \"$1\" = -n ] && exit 0\nexec /bin/bash \"$@\"\n',{mode:0o755});
  const trace=join(dir,'trace');const r=spawnSync('/bin/bash',[path],{cwd:dir,encoding:'utf8',env:{...process.env,PATH:join(dir,'bin')+':'+process.env.PATH,TRACE:trace,BOOTSTRAP_EXIT:String(fail)},timeout:10000});
  const lines=readFileSync(trace,'utf8').trim().split('\n');return {r,lines,dir};
 }finally{rmSync(dir,{recursive:true,force:true});}
}
test('Commander入口先安装固定Skill并核验源合同，行为回归由required L3独立执行',()=>{
 const {r,lines,dir}=run(0);assert.equal(r.status,0,r.stderr);assert.deepEqual(lines.slice(0,2),['node:scripts/ci/implementation-skill-source.mjs --install-regression-skills '+dir,'bootstrap:'+dir]);
 assert.equal(lines.filter(x=>x.startsWith('bootstrap:')).length,1);
 assert.deepEqual(lines.slice(2),[
  'node:scripts/product-map/gen-commander-contracts.mjs --check',
  'node:--test scripts/product-map/__tests__/commander-skill-contracts.test.js',
  'python3:-c import ast,sys; ast.parse(open(sys.argv[1]).read()) services/phone-adb-controller/commander/wf-agent-lib.py',
 ]);
 assert.equal(lines.length,5);
 assert.ok(lines.some(x=>x.includes('commander-skill-contracts.test.js')));
 assert.ok(!r.stdout.includes('execution regressions PASS'),'source verification must not claim behavior tests ran');
});
test('固定Skill安装核验失败立即拒绝，不能继续测试或报PASS',()=>{
 const {r,lines}=run(23);assert.equal(r.status,23);assert.equal(lines.length,2);assert.match(lines[0],/^node:scripts\/ci\/implementation-skill-source\.mjs --install-regression-skills /);assert.match(lines[1],/^bootstrap:/);assert.ok(!r.stdout.includes('commander-codex-agent-smoke: PASS'));
});

test('真实Commander来源用例可消费外部无HEAD对象缓存且不依赖默认缓存',t=>{
 const dir=realpathSync(mkdtempSync(join(tmpdir(),'commander-external-cache-')));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const root=process.cwd(),workspace=join(dir,'workspace'),cache=join(dir,'objects');
 const env={...process.env,GIT_ALLOW_PROTOCOL:'file',GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'};
 const git=(args,cwd=root)=>{const r=spawnSync('git',['-c','core.hooksPath=/dev/null',...args],{cwd,env,encoding:'utf8',timeout:30000});assert.equal(r.status,0,r.stderr);return r.stdout.trim();};
 const lock=JSON.parse(readFileSync(join(root,'.skills-source.json')));
 git(['clone','--quiet','--no-hardlinks','--no-checkout',root,workspace]);git(['checkout','--quiet','--detach','HEAD'],workspace);
 assert.equal(existsSync(join(workspace,'.skills-source')),false,'fresh源码不应有默认Skill缓存');
 git(['init','--quiet',cache]);git(['fetch','--quiet','--no-tags','--depth=1',resolve(process.env.SKILLS_SOURCE_DIR||join(root,'.skills-source')),lock.revision],cache);
 const head=spawnSync('git',['-C',cache,'rev-parse','--verify','HEAD'],{env,encoding:'utf8'});assert.notEqual(head.status,0,'复现正式无HEAD缓存');
 symlinkSync(resolve(root,'node_modules'),join(workspace,'node_modules'),'dir');
 const target='scripts/product-map/__tests__/commander-skill-contracts.test.js';copyFileSync(join(root,target),join(workspace,target));
 const childEnv={...env,SKILLS_SOURCE_DIR:cache};delete childEnv.NODE_TEST_CONTEXT;
 const r=spawnSync(process.execPath,['--test','--test-name-pattern=^未还原Commander正文',target],{cwd:workspace,env:childEnv,encoding:'utf8',timeout:30000});
 assert.match(r.stdout,/未还原Commander正文/);assert.equal(r.status,0,r.stdout+'\n'+r.stderr);assert.equal(existsSync(join(workspace,'.skills-source')),false,'测试不能造默认缓存掩盖正式前提');
});

// Expand the actual required workflow command, rather than treating a comment
// about L3 ownership as evidence that the behavior suites are still selected.
test('实际required L3命令仍选择完整Commander执行与部署回归且每套只选择一次', ()=>{
 const workflow=YAML.parse(readFileSync(new URL('../../../.github/workflows/ci-l3-code.yml',import.meta.url),'utf8'));
 const job=workflow.jobs['openclaw-scripts-test'];assert.ok(job);assert.ok(!job['continue-on-error']);
 assert.ok(workflow.jobs['l3-passed'].needs.includes('openclaw-scripts-test'));
 assert.ok(gates.code.always.includes('openclaw-scripts-test'));
 const step=openclawStep(workflow);assert.ok(!step['continue-on-error']);
 const selected=captureNodeArgs(step.run);
 for(const name of ['commander-report','commander-v2','commander-codex-agent','commander-handoff','deployment-unified','deployment-prepare']){
  const file='services/phone-adb-controller/__tests__/'+name+'.test.mjs';assert.equal(selected.filter(arg=>arg===file).length,1,file);
 }
 const darwin=workflow.jobs['native-103-darwin-test'];assert.ok(darwin?.if==="needs.changes.outputs.docs_only != 'true' && needs.changes.outputs.darwin_unrelated != 'true'"&&darwin.needs==='changes'&&!darwin['continue-on-error']);assert.ok(workflow.jobs['l3-passed'].needs.includes('native-103-darwin-test'));assert.ok(gates.code.always.includes('native-103-darwin-test'));
 assert.ok(darwin.steps.some(step=>step.run?.includes('node scripts/ci/native-103-darwin-tests.mjs')),'the required Darwin job must actually invoke its full suite driver');
 const driver=new URL('../../../scripts/ci/native-103-darwin-tests.mjs',import.meta.url).pathname;
 const list=spawnSync(process.execPath,[driver,'--list-suites','all'],{encoding:'utf8',timeout:10000});
 assert.equal(list.status,0,list.stderr);const suites=JSON.parse(list.stdout);
 assert.equal(new Set(suites).size,suites.length,'Darwin suites must not duplicate');
 for(const file of ['managed-adb-client.test.mjs','adb-existing-route.test.mjs','native-operation-coverage.test.mjs','search-entry-deadline.test.mjs','central-device-lease.test.mjs','phone-lock-lifecycle.test.mjs','native-record-evidence.test.mjs','scoped-record-store.test.mjs']){
  assert.equal(suites.filter(name=>name===file).length,1,'dedicated Darwin driver declares '+file+' exactly once');
  assert.ok(existsSync(new URL('./'+file,import.meta.url)),file+' must exist');
 }
 for(const file of ['native-103-transaction.test.mjs','native-103-public-executor.test.mjs','native-103-producers.test.mjs']){
  assert.equal(suites.includes(file),false,'retired workflow-specific suite must not be selected');
 }
});
