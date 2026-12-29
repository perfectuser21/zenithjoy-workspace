import test from 'node:test';
import assert from 'node:assert/strict';
import { validateAcceptance, releaseContract } from '../acceptance-record.mjs';
import { validateStagingRun } from '../staging-evidence.mjs';
const sha = 'a'.repeat(40), repo = 'perfectuser21/zenithjoy-workspace';
function receipt() { const c=releaseContract(['api','dashboard']);return {run:{id:'run-id',run_key:'release-check',status:'adjudicated',gp_id:'gp',detail:{source_repo:repo,environment:'staging',release_targets:['api','dashboard'],backend_sha:sha,backend_sha_src2:sha,frontend_sha:sha,frontend_sha_src2:sha,spec_sha:c.spec_sha,gate_verdict:'绿'}}, checks:c.checks.map(x=>({...x,run_id:'run-id',result:'通过',note:'evidence://result/'+x.check_key}))}; }
const options={sha,targets:['api','dashboard'],runKey:'release-check'};
test('真实同版本staging验收允许晋级',()=>assert.doesNotThrow(()=>validateAcceptance(receipt(),options)));
for (const [name,mutate] of [
 ['未完成',x=>x.run.status='in_review'],['旧版本',x=>x.run.detail.backend_sha='b'.repeat(40)],
 ['前端不是同一候选',x=>x.run.detail.frontend_sha='c'.repeat(40)],['版本双源不符',x=>x.run.detail.backend_sha_src2='b'.repeat(40)],
 ['生产环境冒充staging',x=>x.run.detail.environment='production'],['其它仓',x=>x.run.detail.source_repo='someone/else'],
 ['错误目标',x=>x.run.detail.release_targets=['dashboard']],['缺验收格',x=>x.checks=[]],
 ['伪绿但格红',x=>x.checks[0].result='不通过'],['无法验证',x=>x.checks[0].result='无法验证'],
 ['无业务证据',x=>x.checks[0].note=''],['重复格',x=>x.checks.push(x.checks[0])],
 ['其它验收单',x=>x.run.run_key='different'],['跨run混入格',x=>x.checks[0].run_id='different'],
 ['哑火',x=>x.run.detail.ai_status='dumb'],['没有定案',x=>x.run.status='human_complete'],['漏了规程格',x=>x.checks.pop()],['伪造规程',x=>x.run.detail.spec_sha='fake'],['验收项替换',x=>x.checks[0].name='总是通过']
]) test(`${name}拒绝晋级`,()=>{const x=receipt();mutate(x);assert.throws(()=>validateAcceptance(x,options));});
const run=()=>({id:123,head_sha:sha,head_branch:'main',event:'push',path:'.github/workflows/deploy-staging-hk.yml',status:'completed',conclusion:'success',repository:{full_name:repo}});
test('同版本香港staging成功可作为部署证据',()=>assert.doesNotThrow(()=>validateStagingRun(run(),{sha,workflow:'deploy-staging-hk.yml'})));
for(const [key,value] of Object.entries({head_sha:'b'.repeat(40),head_branch:'feature/fake',event:'pull_request',conclusion:'failure',status:'in_progress',path:'.github/workflows/deploy-us-vps.yml'}))test(`staging ${key}不符拒绝`,()=>assert.throws(()=>validateStagingRun({...run(),[key]:value},{sha,workflow:'deploy-staging-hk.yml'})));
test('固定发布规程包含每个组件的业务最小集合',()=>{
 assert.deepEqual(releaseContract(['api','dashboard']).checks.map(c=>c.check_key),['S1-c1','S2-c1','S3-c1','S4-c1','S5-c1']);
});
test('拒绝已下线的单独或混合发布目标，不回落到其他服务',async()=>{
 const {verifyStaging}=await import('../staging-evidence.mjs');
 for(const targets of ['staff-hub','api,staff-hub',['staff-hub','dashboard']]){
  assert.throws(()=>releaseContract(targets),/发布目标无效/);
  assert.throws(()=>verifyStaging({sha,targets,api:()=>assert.fail('不应查询部署记录')}),/发布目标无效/);
 }
});
test('Brain正常终态默认读取不请求被禁止的review视图',async()=>{
 const {readAcceptance}=await import('../acceptance-record.mjs');
 const {createServer}=await import('node:http');
 const server=createServer((req,res)=>{if(req.url!='/api/brain/acceptance/runs/release-check'){res.writeHead(403);res.end();return;}res.setHeader('content-type','application/json');res.end(JSON.stringify(receipt()));});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 try { const r=await readAcceptance({...options,baseUrl:`http://127.0.0.1:${server.address().port}`});assert.equal(r.check_count,5); }
 finally {await new Promise(resolve=>server.close(resolve));}
});
test('最近同SHA失败不会被更早成功运行遮住',async()=>{
 const {verifyStaging}=await import('../staging-evidence.mjs');
 const api=path=>path.includes('/compare/')?{status:'ahead'}:{workflow_runs:[run(),{...run(),id:124,conclusion:'failure'}]};
 assert.throws(()=>verifyStaging({sha,targets:['api'],api}),/未通过/);
});

test('retired Kotlin and Windows nightly lanes cannot serve as physical release evidence',async()=>{
 const {readFileSync,existsSync}=await import('node:fs');
 const workflow=readFileSync(new URL('../../../.github/workflows/release-admission.yml',import.meta.url),'utf8');
 assert.equal(existsSync(new URL('../../../.github/workflows/nightly-real-machine-staging.yml',import.meta.url)),false);
 assert.equal(existsSync(new URL('../../../.github/workflows/e2e-line02-android-collect.yml',import.meta.url)),false);
 assert.doesNotMatch(workflow,/nightly-evidence\.mjs|nightly-real-machine-staging/);
 assert.match(workflow,/node scripts\/release-gate\/staging-evidence\.mjs/);
 assert.match(workflow,/scripts\/release-gate\/acceptance-record\.mjs/);
 assert.match(workflow,/no Skill or Android physical acceptance is implied/);
 for(const key of ['S2-c1','S3-c1']){
  const x=receipt();x.checks.find(c=>c.check_key===key).result='无法验证';
  assert.throws(()=>validateAcceptance(x,options),/验收未通过/);
 }
});

test('video tools live admission binds the browser proof to the exact staging candidate', async () => {
  const {verifyVideoToolsAcceptance} = await import('../video-tools-evidence.mjs');
  const candidate = 'a'.repeat(40);
  const run = {id: 52, repository: {full_name: 'perfectuser21/zenithjoy-workspace'}, head_sha: candidate,
    head_branch: 'main', event: 'workflow_dispatch', path: '.github/workflows/video-tools-live-acceptance.yml',
    status: 'completed', conclusion: 'success', run_started_at: '2026-11-18T04:00:00Z'};
  const stage = {id: 51, repository:run.repository, head_branch:'main', head_sha:candidate,
    path:'.github/workflows/deploy-staging-hk.yml', event:'workflow_dispatch', updated_at: '2026-11-18T03:56:00Z', status: 'completed', conclusion: 'success'};
  const jobs = {jobs: [{name:'Live video tools acceptance', status:'completed', conclusion:'success',
    steps:[{name:'Verify live private canvas upload',conclusion:'success'}, {name:'Store live upload evidence',conclusion:'success'}]}]};
  const api = path => path.endsWith('/51') ? stage : path.endsWith('/52/jobs') ? jobs : run;
  const proof = {sha: candidate, stagingRunId: '51', acceptanceRunId: '52', api};
  assert.equal(verifyVideoToolsAcceptance(proof).run_id, 52);
  assert.throws(() => verifyVideoToolsAcceptance({...proof, sha:'b'.repeat(40)}));
  assert.throws(() => verifyVideoToolsAcceptance({...proof, acceptanceRunId:'Brain-key'}));
  stage.updated_at = '2026-11-18T04:01:00Z';
  assert.throws(() => verifyVideoToolsAcceptance(proof), /晚于/);
  stage.updated_at = '2026-11-18T03:56:00Z';
  for (const step of jobs.jobs[0].steps) {
    step.conclusion = 'skipped';
    assert.throws(() => verifyVideoToolsAcceptance(proof), /实传/);
    step.conclusion = 'success';
  }
});

test('Hangzhou business receipt must bind the same API staging run and attempt', () => {
  const stagedOptions = {...options, targets: ['api'], apiStaging: {runId: 123, attempt: 2}};
  const accepted = receipt();
  assert.throws(() => validateAcceptance(accepted, stagedOptions), /未绑定本次/);
  accepted.run.detail.version_sources = {backend: {target: 'api', sha, run_id: 123, run_attempt: 2}};
  assert.doesNotThrow(() => validateAcceptance(accepted, stagedOptions));
  for (const binding of [
    {run_id: 456}, {run_attempt: 1}, {target: 'dashboard'}, {sha: 'b'.repeat(40)},
  ]) {
    const other = structuredClone(accepted);
    Object.assign(other.run.detail.version_sources.backend, binding);
    assert.throws(() => validateAcceptance(other, stagedOptions), /未绑定本次/);
  }
  assert.doesNotThrow(() => validateAcceptance(receipt(), options));
});
