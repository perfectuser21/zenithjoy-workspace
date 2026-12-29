import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdtempSync,writeFileSync,readFileSync,mkdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {digest as deploymentDigest} from '../../../../services/phone-adb-controller/runtime-definition.mjs';
import {deploymentAssertionPlan} from '../../../../services/phone-adb-controller/deployment-preflight.mjs';
const url=new URL('../phone-deploy-evidence.mjs',import.meta.url),sha='a'.repeat(40),repo='perfectuser21/zenithjoy-workspace';
async function implementation(){assert.ok(existsSync(url),'必须验证实际GitHub run/artifact来源');return import(url);}
function run(){return {id:42,run_attempt:1,status:'completed',conclusion:'success',event:'push',head_branch:'main',head_sha:sha,path:'.github/workflows/pilot-release-verification.yml',repository:{id:1,full_name:repo},head_repository:{id:1,full_name:repo}};}
const digest=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
function evidence(scope,sha=run().head_sha){
 if(['cecelia-device-patrol-definitions','android-bilibili-readonly'].includes(scope)){
  const source={repo,path:'fixture.json',commit:sha};
  const row=(id,payload)=>({id,source_repo:repo,source_path:source.path,source_commit:sha,payload,payload_sha256:deploymentDigest({source,payload})});
  const activity=row('00000000-0000-4000-8000-000000000001',{activity_id:'00000000-0000-4000-8000-000000000002',implementation_bindings:[]});
  const workflow=row('00000000-0000-4000-8000-000000000003',{workflow_id:'00000000-0000-4000-8000-000000000004',activities:[{activity_id:activity.payload.activity_id,activity_version_id:activity.id}]});
  const snapshot={schema_version:1,scope,repo,revision:sha,status:'verified',gaps:[],definitions:{workflows:[workflow],activities:[activity]}};
  snapshot.snapshot_sha256=deploymentDigest(snapshot);
  const report={protocol:'pilot_release_verification_v1',purpose:'release_verification',scope,source:{repo,head_revision:sha},snapshot_sha256:snapshot.snapshot_sha256,verification_status:'verified',gaps:[],assertion_source:'current_registration',definition_versions:snapshot.definitions,expected_usages:[{workflow_id:workflow.payload.workflow_id}],required_assertions:[{assertion_ref:'fixture.sh',source_bindings:[]}]};
  report.assertion_plan_sha256=deploymentDigest(deploymentAssertionPlan(report,snapshot));
  return {snapshot,report,receipt:{purpose:'release_verification',actor:'pilot_release_verification',source:report.source,scope:'declared_pilot_regressions',business_runtime_status:'not_evaluated',verdict:'PASS',snapshot_sha256:snapshot.snapshot_sha256,assertion_plan_sha256:report.assertion_plan_sha256,report_sha256:digest(report),assertions:[{assertion_ref:'fixture.sh',source_repo:repo,source_revision:sha,test_sha256:'b'.repeat(64),source_bindings:[],exit_code:0}]}};
 }
 const snapshot={scope,repo,revision:sha,snapshot_sha256:(scope==='zenithjoy'?'b':'c').repeat(64)};
 const report={scope,source:{repo,head_revision:sha},purpose:'release_verification',snapshot_sha256:snapshot.snapshot_sha256,assertion_plan_sha256:'d'.repeat(64)};
 return {snapshot,report,receipt:{source:report.source,scope:'declared_pilot_regressions',verdict:'PASS',snapshot_sha256:snapshot.snapshot_sha256,assertion_plan_sha256:report.assertion_plan_sha256,report_sha256:digest(report)}};
}
function zip(data){
 const dir=mkdtempSync(join(tmpdir(),'phone-evidence-download-'));
 for(const [name,value] of Object.entries({'head.json':{snapshot:data.snapshot},'report.json':data.report,'receipt.json':data.receipt}))writeFileSync(join(dir,name),JSON.stringify(value));
 execFileSync('zip',['-q','bundle.zip','head.json','report.json','receipt.json'],{cwd:dir});return readFileSync(join(dir,'bundle.zip'));
}
function githubFixture(scopes=['zenithjoy','commander-generic','cecelia-device-patrol-definitions'],payloads={},artifactChanges={},legacy=false){
 const requests=[];const github=async(path,binary)=>{requests.push(path);
  if(path.includes('/artifacts?'))return {total_count:scopes.length,artifacts:scopes.map((scope,index)=>({...{id:55+index,name:`pilot-release-verification-${scope?scope+'-':''}${sha}${scope&&!legacy?'-attempt-1':''}`,expired:false,workflow_run:{id:42,head_branch:'main',head_sha:sha,repository_id:1,head_repository_id:1}},...(artifactChanges[scope]||{})}))};
  if(path.endsWith('/zip')){assert.equal(binary,true);const index=Number(path.split('/').at(-2))-55;return zip(payloads[scopes[index]]||evidence(scopes[index]));}
  return path.includes('/git/ref/')?{object:{sha}}:run();};
 return {github,requests};
}
test('拒绝PR/fork/错workflow/非主线/旧SHA/未成功run，接受主线push和dispatch',async()=>{
 const {validateSourceRun}=await implementation();assert.equal(validateSourceRun(run(),sha).id,42);assert.equal(validateSourceRun({...run(),event:'workflow_dispatch'},sha).id,42);
 for(const change of [{event:'pull_request'},{head_repository:{id:2,full_name:repo}},{head_branch:'feature'},{path:'.github/workflows/other.yml'},{conclusion:'failure'},{head_sha:'b'.repeat(40)},{status:'in_progress'}])assert.throws(()=>validateSourceRun({...run(),...change},sha));
});
test('固定同run SHA artifact；过期/重复/不同run与fork来源均拒绝',async()=>{
 const {selectArtifact}=await implementation();const name=`pilot-release-verification-zenithjoy-${sha}`;
 const good={id:55,name,expired:false,workflow_run:{id:42,head_branch:'main',head_sha:sha,repository_id:1,head_repository_id:1}};
 assert.equal(selectArtifact([good],name,run()).id,55);
 for(const items of [[good,good],[{...good,expired:true}],[{...good,workflow_run:{...good.workflow_run,id:43}}],[{...good,workflow_run:{...good.workflow_run,head_repository_id:2}}],[]])assert.throws(()=>selectArtifact(items,name,run()));
});
test('真实ZIP只读取固定JSON，不释放旁带代码或路径',async()=>{
 const {readArtifactJson}=await implementation();const dir=mkdtempSync(join(tmpdir(),'phone-artifact-'));writeFileSync(join(dir,'head.json'),'{"snapshot":{"revision":"fixed"}}');writeFileSync(join(dir,'extra-tool.mjs'),'throw Error("must not execute")');
 execFileSync('zip',['-q','bundle.zip','head.json','extra-tool.mjs'],{cwd:dir});
 assert.deepEqual(readArtifactJson(readFileSync(join(dir,'bundle.zip')),'head.json'),{snapshot:{revision:'fixed'}});
 assert.throws(()=>readArtifactJson(readFileSync(join(dir,'bundle.zip')),'receipt.json'));
});
test('固定JSON重复、损坏ZIP及超限正文均拒绝',async()=>{
 const {readArtifactJson}=await implementation();const dir=mkdtempSync(join(tmpdir(),'phone-artifact-bad-')),file=join(dir,'duplicate.zip');
 execFileSync('python3',['-c','import sys,zipfile\nwith zipfile.ZipFile(sys.argv[1],"w") as z:\n z.writestr("head.json","{}")\n z.writestr("head.json","{}")',file]);
 assert.throws(()=>readArtifactJson(readFileSync(file),'head.json'));
 assert.throws(()=>readArtifactJson(Buffer.from('not a zip'),'head.json'));
 assert.throws(()=>readArtifactJson(Buffer.alloc(32*1024*1024),'head.json'));
});
test('同main成功run精确下载三个scope完整证据，保留原两scope，忽略旧名',async()=>{
 const {downloadDeploymentEvidence}=await implementation();const {github,requests}=githubFixture(['commander-generic','','zenithjoy','cecelia-device-patrol-definitions']);
 const result=await downloadDeploymentEvidence('42',github);assert.equal(result.run.sha,sha);
 assert.deepEqual({snapshot:result.snapshot,report:result.report,receipt:result.receipt},evidence('zenithjoy'));
 assert.deepEqual(result.commander,evidence('commander-generic'));
 assert.deepEqual(result.patrol,evidence('cecelia-device-patrol-definitions'));
 assert.deepEqual(requests.filter(p=>p.endsWith('/zip')).sort(),[55,57,58].map(id=>`repos/${repo}/actions/artifacts/${id}/zip`));
});
const pilotScopes=['zenithjoy','commander-generic','cecelia-device-patrol-definitions'];
test('downloads the separate Bilibili artifact for the same main attempt',async()=>{
 const {downloadDeploymentEvidence}=await implementation();
 const scope='android-bilibili-readonly';
 const {github}=githubFixture([...pilotScopes,scope]);
 const result=await downloadDeploymentEvidence('42',github);
 assert.deepEqual(result.bilibili,evidence(scope));
});
test('rejects Bilibili evidence from a different Pilot run',async()=>{
 const {downloadDeploymentEvidence}=await implementation();
 const scope='android-bilibili-readonly';
 const {github}=githubFixture([...pilotScopes,scope],{},{
  [scope]:{workflow_run:{id:41,head_branch:'main',head_sha:sha,repository_id:1,head_repository_id:1}},
 });
 await assert.rejects(downloadDeploymentEvidence('42',github),/artifact所属run/);
});
const attemptName=(scope,attempt)=>`pilot-release-verification-${scope}-${sha}-attempt-${attempt}`;
function rerunFixture({attempt=2,latest=3,conclusion='success',legacy=false,omit=[],duplicate=false,main=sha}={}){
 const artifacts=[];
 const add=(scope,artifactAttempt)=>{
  const id=100+artifacts.length;
  artifacts.push({scope,id,name:artifactAttempt?attemptName(scope,artifactAttempt):`pilot-release-verification-${scope}-${sha}`,expired:false,workflow_run:{id:42,head_branch:'main',head_sha:sha,repository_id:1,head_repository_id:1}});
 };
 if(legacy) for(const scope of pilotScopes)add(scope);
 for(const scope of pilotScopes)add(scope,1);
 for(const scope of pilotScopes)if(!omit.includes(scope))add(scope,2);
 if(duplicate)add('zenithjoy',2);
 const requests=[];
 const github=async(path,binary)=>{
  requests.push(path);
  if(path.endsWith('/git/ref/heads/main'))return {object:{sha:main}};
  if(path.includes('/compare/'))return {status:'behind',merge_base_commit:{sha}};
  if(path.endsWith('/runs/42'))return {...run(),run_attempt:latest};
  if(path.endsWith('/runs/42/attempts/2'))return {...run(),run_attempt:attempt,conclusion};
  if(path.includes('/artifacts?'))return {total_count:artifacts.length,artifacts};
  if(path.endsWith('/zip')){
   assert.equal(binary,true);
   const id=Number(path.split('/').at(-2));
   const data=evidence(artifacts.find(artifact=>artifact.id===id).scope);
   if(id<100+(legacy?6:3))data.receipt.report_sha256='failed-previous-attempt';
   return zip(data);
  }
  assert.fail(`unexpected GitHub API request: ${path}`);
 };
 return {github,requests,artifacts};
}
test('自动候选下载触发事件指定的成功 attempt，忽略当前最新 attempt 和同 SHA 的历史产物',async()=>{
 const {downloadDeploymentEvidence}=await implementation();
 const {github,requests,artifacts}=rerunFixture({legacy:true});
 const result=await downloadDeploymentEvidence('42',github,undefined,'2');
 assert.equal(result.run.attempt,2);
 assert.deepEqual(requests.filter(p=>p.endsWith('/zip')).sort(),
  artifacts.filter(a=>a.name.endsWith('-attempt-2')).map(a=>`repos/${repo}/actions/artifacts/${a.id}/zip`));
 assert.ok(requests.includes(`repos/${repo}/actions/runs/42/attempts/2`));
 assert.ok(!requests.includes(`repos/${repo}/actions/runs/42`));
});
test('自动候选拒绝旧SHA、失败 attempt、实际 attempt 不符和不完整或重复的 scope',async()=>{
 const {downloadDeploymentEvidence}=await implementation();
 for(const options of [{main:'b'.repeat(40)},{conclusion:'failure'},{attempt:3},{omit:[pilotScopes[2]],legacy:true},{duplicate:true}]){
  const {github,requests}=rerunFixture(options);
  await assert.rejects(downloadDeploymentEvidence('42',github,undefined,'2'));
  assert.ok(!requests.some(p=>p.endsWith('/zip')));
 }
 for(const attempt of ['0','02','-2','2/jobs','9007199254740992']){
  await assert.rejects(downloadDeploymentEvidence('42',()=>assert.fail('attempt 必须先验证'),undefined,attempt));
 }
});
test('手动历史候选保留唯一的旧版 scope，已启用 attempt 的 run 不跨 attempt 补齐',async()=>{
 const {downloadDeploymentEvidence}=await implementation();
 const historical=githubFixture(undefined,{}, {},true);
 const github=(path,binary)=>path.includes('/compare/')?{status:'identical',merge_base_commit:{sha}}:historical.github(path,binary);
 assert.equal((await downloadDeploymentEvidence('42',github,sha)).run.sha,sha);
 await assert.rejects(downloadDeploymentEvidence('42',historical.github,undefined,'1'));
 const latest=rerunFixture({latest:2});
 assert.equal((await downloadDeploymentEvidence('42',latest.github,sha)).run.attempt,2);
 const current=rerunFixture({legacy:true});
 await assert.rejects(downloadDeploymentEvidence('42',current.github,sha));
 assert.ok(!current.requests.some(p=>p.endsWith('/zip')));
});

test('多页 run 产物仍能下载对应 attempt 的完整证据',async()=>{
 const {downloadDeploymentEvidence}=await implementation();
 const {github,artifacts}=rerunFixture();
 const otherArtifacts=Array.from({length:100},(_,id)=>({id,name:`snapshot-${id}`}));
 const paged=(path,binary)=>{
  if(path.includes('/artifacts?'))return {total_count:100+artifacts.length,artifacts:path.endsWith('&page=2')?artifacts:otherArtifacts};
  return github(path,binary);
 };
 assert.equal((await downloadDeploymentEvidence('42',paged,undefined,'2')).run.attempt,2);
});
test('显式已验收main祖先沿用原SHA证据；分叉或伪造merge-base不能晋级',async()=>{
 const {downloadDeploymentEvidence}=await implementation(),f=githubFixture();
 const github=async(path,binary)=>{
  if(path.includes('/git/ref/'))return {object:{sha:'e'.repeat(40)}};
  if(path.includes('/compare/'))return {status:'behind',merge_base_commit:{sha}};
  return f.github(path,binary);
 };
 assert.equal((await downloadDeploymentEvidence('42',github,sha)).run.sha,sha);
 for(const compare of [{status:'ahead',merge_base_commit:{sha}},{status:'diverged',merge_base_commit:{sha}},{status:'behind',merge_base_commit:{sha:'f'.repeat(40)}}]){
  await assert.rejects(downloadDeploymentEvidence('42',(p,b)=>p.includes('/compare/')?compare:github(p,b),sha));
 }
 await assert.rejects(downloadDeploymentEvidence('42',github));
});
test('第三scope缺失、重复及来源错误在下载前拒绝',async()=>{
 const {downloadDeploymentEvidence}=await implementation(),patrol='cecelia-device-patrol-definitions';
 for(const scopes of [['zenithjoy','commander-generic'],['zenithjoy','commander-generic',patrol,patrol]]){
  const {github,requests}=githubFixture(scopes);await assert.rejects(downloadDeploymentEvidence('42',github));assert.equal(requests.some(p=>p.endsWith('/zip')),false);
 }
 for(const change of [{expired:true},{workflow_run:{id:43,head_branch:'main',head_sha:sha,repository_id:1,head_repository_id:1}},{workflow_run:{id:42,head_branch:'main',head_sha:sha,repository_id:2,head_repository_id:1}},{workflow_run:{id:42,head_branch:'main',head_sha:'b'.repeat(40),repository_id:1,head_repository_id:1}}]){
  const {github,requests}=githubFixture(undefined,{}, {[patrol]:change});await assert.rejects(downloadDeploymentEvidence('42',github));assert.equal(requests.some(p=>p.endsWith('/zip')),false);
 }
});
test('第三scope固定JSON来源及重算摘要不符时整包拒绝',async()=>{
 const {downloadDeploymentEvidence}=await implementation(),scope='cecelia-device-patrol-definitions';
 const mutations=[d=>d.snapshot.scope='wrong',d=>d.snapshot.repo='fork/repo',d=>d.snapshot.revision='b'.repeat(40),d=>d.report.scope='wrong',d=>d.report.source={repo:'fork/repo',head_revision:sha},d=>d.receipt.scope='wrong',d=>d.receipt.source={repo,head_revision:'b'.repeat(40)},d=>d.report.snapshot_sha256='f'.repeat(64),d=>d.receipt.assertion_plan_sha256='f'.repeat(64),d=>d.snapshot.status='tampered',d=>{d.report.expected_usages.push({workflow_id:'tampered'});d.receipt.report_sha256=digest(d.report)}];
 for(const mutate of mutations){const data=evidence(scope);mutate(data);const {github}=githubFixture(undefined,{[scope]:data});await assert.rejects(downloadDeploymentEvidence('42',github));}
});
test('非法run ID及不完整分页在ZIP下载前拒绝',async()=>{
 const {downloadDeploymentEvidence}=await implementation();
 for(const id of ['','0','-1','42/zip','9'.repeat(200)]){let called=false;await assert.rejects(downloadDeploymentEvidence(id,async()=>{called=true}));assert.equal(called,false);}
 const {github,requests}=githubFixture();await assert.rejects(downloadDeploymentEvidence('42',async(path,binary)=>{const value=await github(path,binary);return path.includes('/artifacts?')?{...value,total_count:value.total_count+1}:value}));
 assert.equal(requests.some(p=>p.endsWith('/zip')),false);
});
test('缺任一scope或重复均拒绝下载，不回退旧名或另一scope',async()=>{
 const {downloadDeploymentEvidence}=await implementation();
 for(const scopes of [[''],['commander-generic'],['zenithjoy'],['','commander-generic'],['zenithjoy',''],['zenithjoy','zenithjoy','commander-generic'],['zenithjoy','commander-generic','commander-generic']]){
  const {github,requests}=githubFixture(scopes);await assert.rejects(downloadDeploymentEvidence('42',github),/artifact缺失\/歧义/);
  assert.equal(requests.some(path=>path.endsWith('/zip')),false);
 }
});
test('artifact名正确仍拒绝scope串用、错误来源SHA或交叉回执',async()=>{
 const {downloadDeploymentEvidence}=await implementation();
 for(const scope of ['zenithjoy','commander-generic'])for(const mutate of [d=>d.snapshot.scope='wrong',d=>d.report.scope='wrong',d=>d.snapshot.repo='fork/repo',d=>d.report.source={repo,head_revision:'f'.repeat(40)},d=>d.receipt.verdict='FAIL',d=>d.receipt.scope='admission_only',d=>d.receipt.source={repo,head_revision:'f'.repeat(40)},d=>d.receipt=evidence(scope==='zenithjoy'?'commander-generic':'zenithjoy').receipt]){
  const data=evidence(scope);mutate(data);const {github}=githubFixture(undefined,{[scope]:data});await assert.rejects(downloadDeploymentEvidence('42',github),/scope|回执/);
 }
});


test('恢复来源只核main祖先，不依赖会过期的Pilot artifact，也不返回晋级证明',async()=>{
 const {recoverySource}=await implementation(),calls=[];
 const value=await recoverySource(sha,async path=>{calls.push(path);if(path.endsWith('/git/ref/heads/main'))return {object:{sha:'b'.repeat(40)}};if(path.includes('/compare/'))return {status:'behind',merge_base_commit:{sha}};throw Error('artifact unavailable');});
 assert.deepEqual(value,{source_repo:repo,source_commit:sha});
 assert.equal(calls.length,2);assert.equal(calls.some(p=>p.includes('/actions/')),false);
 assert.equal(value.run,undefined);assert.equal(value.receipt,undefined);
 for(const input of ['', 'main', 'c'.repeat(39)])await assert.rejects(recoverySource(input,async()=>{throw Error('must reject first');}));
 for(const status of ['ahead','diverged'])await assert.rejects(recoverySource(sha,async p=>p.includes('/compare/')?{status,merge_base_commit:{sha}}:{object:{sha:'b'.repeat(40)}}));
});

function history(t) {
 const root=mkdtempSync(join(tmpdir(),'phone-history-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();
 git('init','-q');
 git('config','user.name','fixture');
 git('config','user.email','fixture@example.org');
 let parent;
 const commit=(...files)=>{
  for(const file of files){
   mkdirSync(join(root,file,'..'),{recursive:true});
   if(existsSync(join(root,file)))rmSync(join(root,file));
   else writeFileSync(join(root,file),file);
  }
  git('add','.');
  parent=git('commit-tree',git('write-tree'),...(parent?['-p',parent]:[]),'-m',files.join(','));
  return parent;
 };
 return {root,commit,base:commit('initial')};
}

function automaticGithub({base,pilot,main=pilot,legacy=false,skipped=false,source={},artifact={},previous={}}){
 const prior={...run(),id:123,head_sha:pilot,path:'.github/workflows/deploy-phone-adb-controller.yml',
  event:'workflow_run',display_title:legacy?'Deploy phone-adb-controller to mmv+xian-m4':'phone-candidate '+base,...previous};
 const job={id:456,run_id:123,run_attempt:1,status:'completed',conclusion:'success',
  steps:[{name:'SSH 到 mmv 部署两机 + drift-check + Bark 通知',conclusion:skipped?'skipped':'success'}]};
 const artifacts=pilotScopes.map((scope,i)=>({id:55+i,name:`pilot-release-verification-${scope}-${pilot}-attempt-1`,
  expired:false,workflow_run:{id:42,head_branch:'main',head_sha:pilot,repository_id:1,head_repository_id:1},...artifact}));
 return async(path,binary)=>{
  if(path.endsWith('/git/ref/heads/main'))return {object:{sha:main}};
  if(path.endsWith('/runs/42/attempts/1'))return {...run(),head_sha:pilot,...source};
  if(path.includes('/artifacts?'))return {total_count:artifacts.length,artifacts};
  if(path.endsWith('/zip'))return zip(evidence(pilotScopes[Number(path.split('/').at(-2))-55],pilot));
  if(path.includes('/workflows/deploy-phone-adb-controller.yml/runs?'))return {workflow_runs:base?[prior]:[]};
  if(path.endsWith('/runs/123/attempts/1/jobs'))return {jobs:[job]};
  if(path.endsWith('/jobs/456/logs')&&binary)return Buffer.from(`2026-12-26T18:04:22.9071981Z   DEPLOY_SHA: ${base}\n`);
  assert.fail(path);
 };
}

test('自动候选按成功 SSH 的实际版本跨提交判断，跳过和非同仓历史不能充当部署基线',async t=>{
 const {automaticCandidate}=await implementation();
 const {root,commit,base}=history(t);
 const check=options=>automaticCandidate('42',automaticGithub({base,...options}),'1',root);
 const pilot=commit('scripts/sessions/check-health.js');
 const main=commit('scripts/release-gate/staging-task.md');
 for(const legacy of [true,false]){
  const stale=await check({pilot,main,legacy});
  assert.equal(stale.decision,'superseded');
  assert.equal(stale.base,base);
  assert.equal(stale.sha,pilot);
  assert.equal((await check({pilot:main,legacy})).decision,'unrelated');
 }
 for(const change of [{base:null},{skipped:true},{previous:{event:'workflow_dispatch'}},{previous:{head_repository:{id:2,full_name:repo}}}]){
  assert.equal((await check({pilot:main,...change})).decision,'deploy');
  await assert.rejects(check({pilot,main,...change}));
 }
 const mixed=commit('services/phone-adb-controller/skills/sample/SKILL.md','docs/other.md');
 const later=commit('scripts/ci/unrelated.mjs');
 for(const sha of [mixed,later]){
  const result=await check({pilot:sha});
  assert.equal(result.decision,'deploy');
  assert.equal(result.bundle.run.sha,sha);
 }
 await assert.rejects(check({pilot,main:later}));
 await assert.rejects(check({pilot:mixed,main:later}));
 let before=later;
 for(const path of ['scripts/phone-account-patrol/ocr.swift','product-map/contracts/douyin_video_discovery.yaml','.skills-source.json','product-map/workflow-skill-sources.json','scripts/skills-source.py','package-lock.json']){
  const next=commit(path);
  assert.equal((await check({base:before,pilot:next})).decision,'deploy');
  before=next;
 }
 const changed=commit('services/phone-adb-controller/example.mjs');
 const reverted=commit('services/phone-adb-controller/example.mjs');
 for(const start of [before,changed])assert.equal((await check({base:start,pilot:reverted})).decision,'deploy');
 const bili=commit('services/phone-adb-controller/commander/contracts/bilibili-verify-existing.json');
 await assert.rejects(check({base:bili,pilot:commit('docs/only.md')}),/B站/);
});

test('过时事件仍逐项核验触发来源、attempt 和未过期的 Pilot 产物',async t=>{
 const {automaticCandidate}=await implementation();
 const {root,commit,base}=history(t);
 const pilot=commit('one'),main=commit('two');
 for(const change of [{source:{id:43}},{source:{path:'other'}},{source:{run_attempt:2}},
  {source:{head_repository:{id:2,full_name:repo}}},{artifact:{expired:true}},{artifact:{name:'missing'}}]){
  await assert.rejects(automaticCandidate('42',automaticGithub({base,pilot,main,...change}),'1',root));
 }
});

test('基线只重读瞬断请求，权限失败与旧日志歧义不得误跳过或泄露响应',async t=>{
 const {automaticCandidate}=await implementation();
 const {root,base,commit}=history(t),pilot=commit('docs/unrelated');
 const github=automaticGithub({base,pilot,legacy:true});
 const probe=async(handler,opts={})=>{
  let calls=0;
  const source=automaticGithub({base,pilot,legacy:true,...opts});
  const result=await automaticCandidate('42',(path,binary)=>path.endsWith('/logs')?handler(++calls):source(path,binary),'1',root);
  return [result.decision,result.reason,calls];
 };
 const line=`2026-12-26T18:04:22.123Z    DEPLOY_SHA:   ${base}\r\n`;
 assert.deepEqual(await probe(n=>{if(n===1)throw Error('HTTP 502 confidential');return Buffer.from(line);}),['unrelated','legacy-log',2]);
 assert.deepEqual(await probe(()=>{throw Error('HTTP 403 confidential');}),['deploy','legacy-denied',1]);
 assert.deepEqual(await probe(()=>{throw Error('ECONNRESET confidential');}),['deploy','legacy-unavailable',3]);
 assert.deepEqual(await probe(()=>Buffer.from(line+line)),['deploy','legacy-ambiguous',1]);
 assert.deepEqual(await probe(()=>Buffer.from('bad confidential')),['deploy','legacy-invalid',1]);
 assert.deepEqual(await probe(()=>assert.fail(),{legacy:false}),['unrelated','candidate-title',0]);
 assert.deepEqual(await probe(()=>Buffer.from(line),{pilot:commit('services/phone-adb-controller/new.mjs')}),['deploy','phone-change',1]);
 assert.equal((await automaticCandidate('42',github,'1',join(root,'missing'))).reason,'git-unavailable');
});

test('最近的 SSH 明确跳过才可向前查找，任务暂缺重读，证据不全不得越过',async t=>{
 const {automaticCandidate}=await implementation();
 const {root,base,commit}=history(t),pilot=commit('docs/only.md');
 const source=automaticGithub({base,pilot});
 const check=async(incomplete)=>{
  let attempts=0,older=0;
  const result=await automaticCandidate('42',async(path,binary)=>{
   if(path.endsWith('/runs/124/attempts/1/jobs')){
    if(++attempts===1)return {jobs:[]};
    const {jobs:[job]}=await source(path.replace('/124/','/123/'));
    return {total_count:incomplete?2:1,jobs:[{...job,run_id:124,steps:[{...job.steps[0],conclusion:'skipped'}]}]};
   }
   if(path.endsWith('/runs/123/attempts/1/jobs'))older++;
   const data=await source(path,binary);
   if(data.workflow_runs)data.workflow_runs.unshift({...data.workflow_runs[0],id:124});
   return data;
  },'1',root);
  return [result.decision,result.reason,attempts,older];
 };
 assert.deepEqual(await check(false),['unrelated','candidate-title',2,1]);
 assert.deepEqual(await check(true),['deploy','jobs-incomplete',2,0]);
});
