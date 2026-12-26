import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import os from 'node:os';
import {syncBuiltinESMExports} from 'node:module';
import {join} from 'node:path';
import {execFileSync,spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {prepareAndDeploy} from '../deployment-prepare.mjs';
import {digest} from '../runtime-definition.mjs';
import {fixtureSkill,fixtureSkillTasks} from './fixtures/full-skill-acceptance.mjs';
import {normalizedDescriptions} from './fixtures/normalized-description-bindings.mjs';
const repo='perfectuser21/zenithjoy-workspace';
const uuid=n=>`${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
async function fixture(t,{migrated=false,protocol=true,recovery=false}={}){
 const temp=mkdtempSync(join(tmpdir(),'phone-prepare-http-')),root=join(temp,'repo'),dir=join(root,'services/phone-adb-controller');mkdirSync(dir,{recursive:true});
 const marker=join(temp,'deployed.json'),path=migrated?'services/phone-adb-controller/commander/skills/workflow-commander/SKILL.md':'services/phone-adb-controller/entry.sh';mkdirSync(join(root,path,'..'),{recursive:true});writeFileSync(join(root,path),'fixed implementation\n');
 if(migrated){
  const source=join(root,'.skills-source');mkdirSync(join(source,'distribution'),{recursive:true});mkdirSync(join(root,'scripts'));
  writeFileSync(join(root,'scripts/skills-source.py'),readFileSync(new URL('../../../scripts/skills-source.py',import.meta.url)));
  writeFileSync(join(source,'manual.md'),'fixed implementation\n');
  writeFileSync(join(source,'distribution/catalog.json'),JSON.stringify({profiles:{zenithjoy:{files:[{path,source:'manual.md',sha256:digest(Buffer.from('fixed implementation\n'))}]}}}));
  const sg=(...args)=>execFileSync('git',['-C',source,...args],{encoding:'utf8'}).trim();
  sg('init','-q','-b','cp-fixture');sg('config','core.hooksPath','/dev/null');sg('add','.');sg('-c','user.name=fixture','-c','user.email=fixture@example.invalid','commit','-qm','source');
  writeFileSync(join(root,'.skills-source.json'),JSON.stringify({repository:'perfectuser21/zenithjoy-skills',revision:sg('rev-parse','HEAD'),profile:'zenithjoy',loader_sha256:'0'.repeat(64)}));
  writeFileSync(join(root,'.gitignore'),'.skills-source/\n'+path+'\n');
 }
 // 假部署入口仅记录显式参数；不调用任何机器或设备。
 writeFileSync(join(dir,'deploy.sh'),`#!/bin/bash\nnode -e 'const fs=require("fs");fs.writeFileSync(process.argv[1],JSON.stringify({ids:JSON.parse(process.env.WF_RELEASE_IDS),plan:JSON.parse(fs.readFileSync(process.env.WF_DEPLOY_PLAN_FILE)),map:process.env.WF_COMMANDER_RELEASES_FILE?JSON.parse(fs.readFileSync(process.env.WF_COMMANDER_RELEASES_FILE)):undefined,collector:process.env.WF_DEPLOY_COLLECTOR,environment:process.env.WF_DEPLOY_ENVIRONMENT,attempt:process.env.WF_DEPLOY_ATTEMPT_KEY,acceptanceTasks:JSON.parse(process.env.WF_BUSINESS_ACCEPTANCE_TASK_IDS||\"{}\"),token_present:process.env.BRAIN_INTERNAL_TOKEN==="fixture-private-token"}))' '${marker}'\n`);
 if(protocol)writeFileSync(join(dir,'deployment-protocol.json'),JSON.stringify({protocol:protocol===true?'phone-package-transaction-v1':protocol}));
 if(recovery){
  // 测试仅记录被准入的固定恢复进程参数；未知事务由正式backend核验而非此fixture证明。
  writeFileSync(join(dir,'deployment-guard.py'),"import os,sys\nos.execvp(sys.argv[1],sys.argv[1:])\n");
  writeFileSync(join(dir,'deployment-backend.mjs'),`import{writeFileSync}from'node:fs';writeFileSync(${JSON.stringify(marker)},JSON.stringify({argv:process.argv.slice(2),token_present:process.env.BRAIN_INTERNAL_TOKEN==='fixture-private-token'}));`);
 }

 for(const n of [101,102,103,104]){const p=join(dir,`skills/douyin-leadgen-${n}/SKILL.md`);mkdirSync(join(p,'..'),{recursive:true});writeFileSync(p,fixtureSkill(n));}
 const git=(...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();git('init','-q','-b','cp-fixture');git('config','core.hooksPath','/dev/null');git('add','.');git('-c','user.name=fixture','-c','user.email=fixture@example.invalid','commit','-qm','fixture');
 const sha=git('rev-parse','HEAD');git('remote','add','origin',`https://github.com/${repo}.git`);git('update-ref','refs/remotes/origin/main',sha);
 const make=(id,payload,extra)=>({id,...extra,source_repo:repo,source_path:'product-map/contracts/phone.yaml',source_commit:sha,payload,payload_sha256:digest({source:{repo,path:'product-map/contracts/phone.yaml',commit:sha},payload})});
 const activities=[make(uuid(3),{activity_id:uuid(4),steps:[],implementation_bindings:[{kind:'code',scope:'activity',status:'verified',repo,path,revision:sha,digest:'sha256:'+digest(readFileSync(join(root,path)))},...structuredClone(normalizedDescriptions)]},{activity_id:uuid(4)})];
 const workflows=[101,102,103,104].map((n,i)=>{const workflow_id=`b1000000-0000-4000-8000-${String(n).padStart(12,'0')}`;return make(uuid(i+1),{workflow_id,key:['douyin_video_discovery','douyin_video_processing','douyin_comment_scoring','douyin_lead_outreach'][i],activities:[{activity_id:uuid(4),activity_version_id:uuid(3)}]},{workflow_id});});
 const snapshot={schema_version:1,scope:'zenithjoy',repo,revision:sha,status:'verified',gaps:[],definitions:{workflows,activities}};snapshot.snapshot_sha256=digest(snapshot);
 const report={source:{repo,base_revision:'b'.repeat(40),head_revision:sha,changed_files:[path]},mapping_status:'verified',truncated:false,gaps:[],protocol:'pilot_release_verification_v1',purpose:'release_verification',scope:'zenithjoy',snapshot_sha256:snapshot.snapshot_sha256,verification_status:'verified',assertion_source:'current_registration',definition_versions:{workflows,activities},expected_usages:workflows.map(w=>({workflow_id:w.workflow_id})),required_assertions:[{assertion_ref:'fixture.test.sh',source_bindings:[]}]};
 report.source={repo,head_revision:sha};
 report.assertion_plan_sha256=digest(Object.fromEntries(['scope','source','definition_versions','expected_usages','required_assertions','assertion_source'].map(k=>[k,report[k]])));
 const receipt={purpose:'release_verification',actor:'pilot_release_verification',verdict:'PASS',scope:'declared_pilot_regressions',business_runtime_status:'not_evaluated',snapshot_sha256:snapshot.snapshot_sha256,assertion_plan_sha256:report.assertion_plan_sha256,source:report.source,report_sha256:digest(Buffer.from(JSON.stringify(report))),assertions:[{assertion_ref:'fixture.test.sh',source_bindings:[],source_repo:repo,source_revision:sha,test_sha256:'c'.repeat(64),exit_code:0}]};
 const makeExtra=(n,key)=>make(`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`,{workflow_id:`00000000-0000-4000-8000-${String(n+100).padStart(12,'0')}`,key,activities:[{activity_id:uuid(4),activity_version_id:uuid(3)}]},{workflow_id:`00000000-0000-4000-8000-${String(n+100).padStart(12,'0')}`});
 workflows.push(makeExtra(20,'douyin_video_publish.android'));
 const commanderWorkflows=[makeExtra(21,'workflow_report.internal'),makeExtra(22,'workflow_commander.internal')];
 const refresh=e=>{delete e.snapshot.snapshot_sha256;e.snapshot.snapshot_sha256=digest(e.snapshot);e.report.snapshot_sha256=e.snapshot.snapshot_sha256;e.report.definition_versions=e.snapshot.definitions;e.report.assertion_plan_sha256=digest(Object.fromEntries(['scope','source','definition_versions','expected_usages','required_assertions','assertion_source'].map(k=>[k,e.report[k]])));Object.assign(e.receipt,{snapshot_sha256:e.snapshot.snapshot_sha256,assertion_plan_sha256:e.report.assertion_plan_sha256,report_sha256:digest(Buffer.from(JSON.stringify(e.report)))});};
 refresh({snapshot,report,receipt});
 const commander=structuredClone({snapshot,report,receipt});commander.snapshot.scope='commander-generic';commander.snapshot.definitions.workflows=commanderWorkflows;commander.report.scope='commander-generic';refresh(commander);
 const patrol=structuredClone(commander);patrol.snapshot.scope='cecelia-device-patrol-definitions';patrol.snapshot.definitions.workflows=[makeExtra(23,'single-phone-account-patrol')];patrol.report.scope='cecelia-device-patrol-definitions';refresh(patrol);
 const bundlePath=join(temp,'bundle.json');writeFileSync(bundlePath,JSON.stringify({run:{id:42,sha,repo,branch:'main',event:'push',path:'.github/workflows/pilot-release-verification.yml'},snapshot,report,receipt,commander,patrol}));
 const tokenPath=join(temp,'token.env');writeFileSync(tokenPath,'CECELIA_INTERNAL_TOKEN=fixture-private-token\n',{mode:0o600});
 const releases=new Map(),requests=[];let releaseAckDropped=false;let mode='valid';
 const proofs=new Map([...workflows,...commanderWorkflows].filter(w=>w.payload.key!=='workflow_commander.internal').map((w,i)=>{
  const target=['douyin_comment_scoring','workflow_report.internal','workflow_commander.internal','douyin_video_publish.android'].includes(w.payload.key)?'mmv':'xian-m4',id=target==='mmv'?uuid(8):uuid(9),run_id=`candidate-${i}`;
  const release={id,environment:`staging:${sha}`,target,payload:{
   workflows:target==='mmv'?[...workflows,...commanderWorkflows]:workflows.slice(0,4),activities,verification:{status:'verified'},
   components:[...activities[0].payload.implementation_bindings.filter(b=>b.kind==='code').map(({scope,status,...c})=>c),{kind:'repo',repo,revision:sha}]
  }};
  release.manifest_sha256=digest({environment:release.environment,target,payload:release.payload});
  releases.set(id,release);
  return [run_id,{binding:{id:`binding-${i}`,run_id,release_id:id,observation_id:`observation-${target}`,workflow_id:w.workflow_id,workflow_definition_version_id:w.id,snapshot_sha256:w.payload_sha256,runtime_snapshot_sha256:'e'.repeat(64)},release,workflow:w}];
 }));
 const acceptanceTaskIds={},acceptanceTasks=new Map();
 for(const [runId,proof]of proofs){const i=Number(runId.split('-')[1]);if(i>3)continue;const taskId=`aaaaaaaa-aaaa-4aaa-8aaa-${String(i+1).padStart(12,'0')}`;acceptanceTaskIds[runId]=taskId;for(const task of fixtureSkillTasks({n:101+i,taskId,proof,sha}))acceptanceTasks.set(task.id,task);}
 let releaseReadDropped = false;
 const server=createServer(async(req,res)=>{
  assert.equal(req.headers.authorization,'Bearer fixture-private-token');let body='';for await(const part of req)body+=part;requests.push({method:req.method,path:req.url,environment:body?JSON.parse(body).environment:undefined});
  if(req.method==='GET'&&req.url.startsWith('/api/brain/tasks/')){
   const run_id=req.url.split('/').at(-1);if(acceptanceTasks.has(run_id)){res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(acceptanceTasks.get(run_id)));return;}const proof=proofs.get(run_id),b=proof.binding;
   res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({id:run_id,status:'completed',result:{workflow_control:{phase:'final',envelope:{definition:b},verification:{task_id:run_id,run_id,definition_sha256:b.snapshot_sha256,verdict:'PASS',assertions:[{name:'cleanup',pass:true}],evidence:['independent-readback']}}}}));return;
  }
  if(req.method==='GET'&&req.url.startsWith('/api/brain/runs/')){
   const proof=proofs.get(req.url.split('/')[4].split('?')[0]),b=proof.binding;
   const value=req.url.includes('?include=spans')?{spans:[{run_binding_id:b.id,evidence:{runtime_snapshot_sha256:b.runtime_snapshot_sha256}}]}:req.url.endsWith('/definition')?proof:{run_id:b.run_id,run_binding_id:b.id,release_id:b.release_id,business_outcome:mode==='business_failed'?'fail':'pass',evidence_status:'verified',gaps:[],missing:[],unexpected:[],span_count:2,expected_count:2,links:{task_id:b.run_id},task_run:{status:'success'}};
   res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(value));return;
  }
  if(req.method==='GET'&&req.url.endsWith('/gate')){
   const release=releases.get(req.url.split('/')[4]);
   res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({release_id:release.id,manifest_sha256:release.manifest_sha256,deployed:true,actual_matches:true,current_observation_id:`observation-${release.target}`}));return;
  }
  if (mode === 'release_read_cutover' && req.method === 'GET' &&
      req.url === '/api/brain/releases/' + uuid(5) && !releaseReadDropped) {
   releaseReadDropped = true;
   req.socket.destroy();
   return;
  }
  let release;
  if(req.method==='POST'){
   const input=JSON.parse(body);assert.ok(input.components.every(c=>c.kind!=='raw'));assert.deepEqual(snapshot.definitions.activities[0].payload.implementation_bindings.slice(1),normalizedDescriptions);const id=input.target==='xian-m4'?uuid(5):input.target==='xian-m1'?uuid(6):uuid(7);
   release={id,environment:input.environment,target:input.target,payload:{workflows:[...workflows,...commanderWorkflows].filter(w=>input.workflows.some(r=>r.workflow_definition_version_id===w.id)),activities,components:input.components,verification:{status:mode==='unknown'?'unknown':'verified'}}};
   if(mode==='wrong_target')release.target='elsewhere';
   release.manifest_sha256=digest({environment:release.environment,target:release.target,payload:release.payload});releases.set(id,release);
   if(mode==='release_ack_cutover' && !releaseAckDropped){
    releaseAckDropped=true;
    res.writeHead(201,{'Content-Type':'application/json','Content-Length':'512'});
    res.write('{"release":');
    setTimeout(()=>res.destroy(),25);
    return;
   }
  }else release=releases.get(req.url.split('/').at(-1));
  res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({release}));
 });await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>server.close());
 if(migrated)rmSync(join(root,path));
 return {root,sha,bundlePath,attemptKey:'github:42:100:1',brainUrl:`http://127.0.0.1:${server.address().port}`,tokenPath,marker,requests,mode:'promote',acceptanceTaskIds,businessRunIds:[...proofs.keys()],setMode:value=>mode=value};
}
test('真实normalized描述保留unknown，Git+HTTP两release回读后才部署固定组件',async t=>{
 const f=await fixture(t);await prepareAndDeploy(f);const actual=JSON.parse(readFileSync(f.marker));
 assert.equal(actual.collector,'phone-adb-deployer');assert.equal(actual.environment,'production');assert.equal(actual.token_present,true);assert.equal(actual.attempt,'github:42:100:1');assert.deepEqual(Object.keys(actual.ids).sort(),['mmv','xian-m4']);
 assert.equal(actual.plan.releases.mmv.payload.workflows.length,7);assert.equal(actual.plan.releases['xian-m4'].payload.workflows.length,4);assert.deepEqual(actual.map,actual.plan.commander_releases);assert.deepEqual(Object.keys(actual.map),[actual.ids.mmv]);assert.equal(Object.keys(actual.map[actual.ids.mmv].workflows).length,7);
 assert.deepEqual(actual.acceptanceTasks,f.acceptanceTaskIds);
 assert.equal(f.requests.filter(r=>r.method==='POST').length,2);
 assert.equal(f.requests.filter(r=>r.path.endsWith('/reconciliation')).length,6);
});
for(const mode of ['unknown','wrong_target'])test(`真实Brain ${mode}回执阻止部署子进程`,async t=>{
 const f=await fixture(t);f.setMode(mode);await assert.rejects(prepareAndDeploy(f));assert.equal(existsSync(f.marker),false);
});
test('工作区字节漂移在创建release前拒绝',async t=>{
 const f=await fixture(t);writeFileSync(join(f.root,'services/phone-adb-controller/entry.sh'),'changed');await assert.rejects(prepareAndDeploy(f));assert.equal(f.requests.length,0);assert.equal(existsSync(f.marker),false);
});
test('Pilot绿但业务失败时禁止创建production release及执行部署',async t=>{
 const f=await fixture(t);f.setMode('business_failed');await assert.rejects(prepareAndDeploy(f));
 assert.equal(f.requests.some(r=>r.method==='POST'),false);assert.equal(existsSync(f.marker),false);
});

test('候选入口在 Brain 发布切换后读回同一 release 并继续准备', async t => {
 const f = await fixture(t);
 f.setMode('release_read_cutover');
 const plan = await prepareAndDeploy({
  ...f, mode: 'candidate', businessRunIds: [], acceptanceTaskIds: {},
  stageCandidateFn: async ({plan,progressiveXianInstall}) => {
   assert.equal(progressiveXianInstall,true);
   return plan;
  },
 });
 assert.equal(plan.environment, `staging:${f.sha}`);
 const path = '/api/brain/releases/' + plan.release_ids['xian-m4'];
 assert.equal(f.requests.filter(r => r.method === 'GET' && r.path === path).length, 2);
 const posts = f.requests.filter(r => r.method === 'POST');
 assert.equal(posts.length, 2);
 assert.ok(posts.every(r => r.environment === plan.environment));
 assert.equal(existsSync(f.marker), false);
});


test('正式入口只为自动候选恢复截断的 staging release 回执', async t => {
 for (const [mode, automaticCandidate, succeeds] of [
  ['candidate', true, true],
  ['candidate', false, false],
  ['maintenance-install', true, false],
  ['promote', true, false],
 ]) {
  await t.test(mode + (automaticCandidate ? ' automatic' : ' manual'), async t => {
   const f = await fixture(t);
   f.setMode('release_ack_cutover');
   const run = prepareAndDeploy({
    ...f, mode, automaticCandidate,
    stageCandidateFn: async ({plan}) => plan,
   });
   if (succeeds) {
    const plan = await run;
    assert.equal(plan.environment, `staging:${f.sha}`);
    assert.deepEqual(Object.keys(plan.release_ids).sort(), ['mmv','xian-m4']);
   } else {
    await assert.rejects(run, /Brain response invalid POST/);
   }
   assert.equal(f.requests.filter(r => r.method === 'POST').length, succeeds ? 3 : 1);
   assert.equal(existsSync(f.marker), false);
  });
 }
});

test('安全安装入口独立于业务promote：无业务run仍可进入只围栏模式，且不生成production release',async t=>{
 const f=await fixture(t);
 const safety=[];
 const result=await prepareAndDeploy({...f,mode:'maintenance-install',businessRunIds:[],acceptanceTaskIds:{},
  stageCandidateFn:async input=>{
   assert.equal(input.progressiveXianInstall,undefined);
   return {source_commit:input.sha,environment:`staging:${input.sha}`,release_ids:input.plan.release_ids,observation_ids:{mmv:'obs-mmv','xian-m4':'obs-m4'},business_runtime_status:'not_evaluated'};
  },
  runSafetyFn:async input=>{safety.push(input);return{mode:'maintenance-install',source_commit:input.sha,secured:true};}});
 assert.equal(result?.mode,'maintenance-install');
 assert.equal(f.requests.some(r=>r.method==='POST'&&r.environment==='production'),false);
 assert.equal(existsSync(f.marker),false,'安全入口不得执行整包deploy.sh');
 assert.equal(safety.length,1);
 assert.equal(safety[0].candidate.business_runtime_status,'not_evaluated');
});

test('旧事务恢复保持业务source SHA，另核干净同仓后代工具checkout',async t=>{
 const f=await fixture(t),toolRoot=join(f.root,'..','tool-checkout');
 const git=(root,...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8'}).trim();
 git(f.root,'worktree','add','--detach',toolRoot,f.sha);
 writeFileSync(join(toolRoot,'services/phone-adb-controller/entry.sh'),'reviewed tool fix\n');
 git(toolRoot,'add','.');git(toolRoot,'-c','user.name=fixture','-c','user.email=fixture@example.invalid','commit','-qm','fix: recovery tool');
 const toolSha=git(toolRoot,'rev-parse','HEAD');git(f.root,'update-ref','refs/remotes/origin/main',toolSha);
 let observed;
 const input={...f,mode:'maintenance-recover',transaction:'phone-safety-'+f.sha.slice(0,24),toolRoot,toolSha,
  runSafetyFn:async value=>{observed=value;return{source_commit:value.sha,secured:true};}};
 await prepareAndDeploy(input);
 assert.equal(observed.sha,f.sha);
 assert.equal(observed.toolSha,toolSha);
 assert.equal(observed.toolRoot,toolRoot);
 assert.equal(f.requests.some(r=>r.method==='POST'),false);
 writeFileSync(join(toolRoot,'services/phone-adb-controller/entry.sh'),'mutable tool bytes\n');
 observed=undefined;
 await assert.rejects(prepareAndDeploy(input),/干净/);
 assert.equal(observed,undefined);
});

test('真实prepareAndDeploy在全新迁移checkout从固定catalog恢复Skill后才构造正式release',async t=>{
 const f=await fixture(t,{migrated:true});await prepareAndDeploy(f);assert.ok(existsSync(f.marker));
 assert.equal(readFileSync(join(f.root,'services/phone-adb-controller/commander/skills/workflow-commander/SKILL.md'),'utf8'),'fixed implementation\n');
});


test('历史候选缺事务协议时在生产release登记和部署前拒绝',async t=>{
 const f=await fixture(t,{protocol:false});
 await assert.rejects(prepareAndDeploy(f));
 assert.equal(f.requests.length,0);assert.equal(existsSync(f.marker),false);
});


for(const mode of ['recover','rollback'])test(`${mode}已有真实journal恢复入口不读过期Pilot包、不创建新release`,async t=>{
 const f=await fixture(t,{recovery:true});rmSync(f.bundlePath);
 await prepareAndDeploy({...f,mode,transaction:'phone-original-transaction'});
 const actual=JSON.parse(readFileSync(f.marker));
 assert.deepEqual(actual.argv,[mode,f.sha,'phone-original-transaction']);assert.equal(actual.token_present,true);
 assert.equal(f.requests.length,0,'恢复由backend按原release/journal验证，prepare不得登记新release');
});
test('无Pilot包不能被恢复例外用于promote，恢复也必须显式原事务ID',async t=>{
 const f=await fixture(t,{recovery:true});rmSync(f.bundlePath);
 await assert.rejects(prepareAndDeploy({...f,mode:'promote'}));
 await assert.rejects(prepareAndDeploy({...f,mode:'recover'}),/恢复必须指定原始事务ID/);
 assert.equal(f.requests.length,0);assert.equal(existsSync(f.marker),false);
});

test('旧native全绿但缺独立报告，在任何production POST和子进程前拒绝',async t=>{const f=await fixture(t);delete f.acceptanceTaskIds;await assert.rejects(prepareAndDeploy(f),/独立Skill/);assert.equal(f.requests.some(r=>r.method==='POST'),false);assert.equal(existsSync(f.marker),false);});

test('部署CLI从真实controller cwd读取候选固定Skill，二次独立验收缺映射仍拒绝',async t=>{
 const f=await fixture(t);await prepareAndDeploy(f);
 const {plan,map}=JSON.parse(readFileSync(f.marker)),planFile=join(f.root,'plan.json'),mapFile=join(f.root,'map.json');
 writeFileSync(planFile,JSON.stringify(plan));writeFileSync(mapFile,JSON.stringify(map));
 const run=tasks=>new Promise((resolve,reject)=>{
  const child=spawn(process.execPath,[new URL('../deployment-targets.mjs',import.meta.url).pathname,planFile,f.sha],{cwd:join(f.root,'services/phone-adb-controller'),env:{...process.env,WF_BUSINESS_RUN_IDS:JSON.stringify(f.businessRunIds),WF_BUSINESS_ACCEPTANCE_TASK_IDS:JSON.stringify(tasks),WF_COMMANDER_RELEASES_FILE:mapFile,BRAIN_URL:f.brainUrl,BRAIN_INTERNAL_TOKEN:'fixture-private-token'},stdio:['ignore','pipe','pipe']});
  let out='';child.stdout.on('data',c=>out+=c);child.stderr.on('data',c=>out+=c);child.on('error',reject);child.on('close',status=>resolve({status,out}));
 });
 const accepted=await run(f.acceptanceTaskIds);assert.equal(accepted.status,0,accepted.out);
 const rejected=await run({});assert.notEqual(rejected.status,0);assert.match(rejected.out,/独立Skill/);
});

test('cold Skill mirror missing rejects before any release API or deployment; ambient key cannot authorize it',async t=>{
 const f=await fixture(t,{migrated:true}),userInfo=os.userInfo,previous=process.env.SKILLS_SOURCE_SSH_KEY;
 rmSync(join(f.root,'.skills-source'),{recursive:true});
 os.userInfo=(...args)=>({...userInfo(...args),homedir:join(f.root,'absent-fake-home')});process.env.SKILLS_SOURCE_SSH_KEY='fixture-env-key-must-not-be-used';syncBuiltinESMExports();
 try{await assert.rejects(prepareAndDeploy(f),e=>e.message==='SKILL_SOURCE_BOOTSTRAP_KEY_INVALID');}
 finally{os.userInfo=userInfo;if(previous===undefined)delete process.env.SKILLS_SOURCE_SSH_KEY;else process.env.SKILLS_SOURCE_SSH_KEY=previous;syncBuiltinESMExports();}
 assert.equal(f.requests.length,0);assert.equal(existsSync(f.marker),false);
});

test('新版固定协议保留七和四条流程及独立验收，拒绝旧授权文件和协议降级',async t=>{
 const protocol='phone-package-transaction-v2',f=await fixture(t,{protocol});
 const ambient=process.env.WF_COMMANDER_RELEASES_FILE;
 try{
  process.env.WF_COMMANDER_RELEASES_FILE=join(f.root,'stale.json');
  await prepareAndDeploy(f);
 }finally{
  if(ambient===undefined)delete process.env.WF_COMMANDER_RELEASES_FILE;
  else process.env.WF_COMMANDER_RELEASES_FILE=ambient;
 }
 const actual=JSON.parse(readFileSync(f.marker)),plan=actual.plan;
 assert.equal(plan.protocol,protocol);
 assert.equal(Object.hasOwn(plan,'commander_releases'),false);
 assert.equal(Object.hasOwn(actual,'map'),false);
 assert.equal(plan.releases.mmv.payload.workflows.length,7);
 assert.equal(plan.releases['xian-m4'].payload.workflows.length,4);
 assert.equal(plan.business_admission.runs.length,f.businessRunIds.length);
 const planFile=join(f.root,'plan.json');
 const run=(value,extra={})=>new Promise((resolve,reject)=>{
  writeFileSync(planFile,JSON.stringify(value));
  const env={...process.env,WF_BUSINESS_RUN_IDS:JSON.stringify(f.businessRunIds),WF_BUSINESS_ACCEPTANCE_TASK_IDS:JSON.stringify(f.acceptanceTaskIds),BRAIN_URL:f.brainUrl,BRAIN_INTERNAL_TOKEN:'fixture-private-token'};
  delete env.WF_COMMANDER_RELEASES_FILE;
  const child=spawn(process.execPath,[new URL('../deployment-targets.mjs',import.meta.url).pathname,planFile,f.sha],
   {cwd:join(f.root,'services/phone-adb-controller'),env:{...env,...extra},stdio:['ignore','pipe','pipe']});
  let out='';child.stdout.on('data',c=>out+=c);child.stderr.on('data',c=>out+=c);
  child.on('error',reject);child.on('close',status=>resolve({status,out}));
 });
 const result=await run(plan);assert.equal(result.status,0,result.out);
 for(const [value,extra,reason] of [
  [{...plan,protocol:'phone-package-transaction-v1'}, {},/协议/],
  [{...plan,commander_releases:{}},{},/Commander/],
  [plan,{WF_COMMANDER_RELEASES_FILE:planFile},/Commander/],
  [plan,{WF_BUSINESS_ACCEPTANCE_TASK_IDS:'{}'},/独立Skill/]
 ]){const denied=await run(value,extra);assert.notEqual(denied.status,0);assert.match(denied.out,reason);}
});
test('新版计划在任何发布请求前拦住仍绑定旧 Commander 的定义',async t=>{
 const f=await fixture(t,{protocol:'phone-package-transaction-v2',migrated:true});
 await assert.rejects(prepareAndDeploy(f),/旧 Commander/);
 assert.equal(f.requests.length,0);
 assert.equal(existsSync(f.marker),false);
});
