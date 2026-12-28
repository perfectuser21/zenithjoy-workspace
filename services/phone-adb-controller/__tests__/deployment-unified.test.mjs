import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {digest} from '../runtime-definition.mjs';
const repo='perfectuser21/zenithjoy-workspace',sha='a'.repeat(40),bytes=Buffer.from('real deployed bytes\n');
const uuid=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
function row(n,payload,identity){const source={repo,path:'contract.json',commit:sha};return{id:uuid(n),[identity]:payload[identity],source_repo:repo,source_path:source.path,source_commit:sha,payload,payload_sha256:digest({source,payload})};}
function evidence(scope,keys){
 const activities=keys.map((key,i)=>{const id=uuid(500+i+(scope==='zenithjoy'?0:100));return row(700+i+(scope==='zenithjoy'?0:100),{activity_id:id,implementation_bindings:[{kind:'code',field:'implementation',scope:'activity',status:'verified',repo,revision:sha,path:'services/phone-adb-controller/'+(key.includes('internal')?'commander/wf-report.py':'douyin-phone-adb'),digest:'sha256:'+digest(bytes)}],steps:[]},'activity_id');});
 const workflows=keys.map((key,i)=>row(900+i+(scope==='zenithjoy'?0:100),{workflow_id:scope==='zenithjoy'&&i<4?`b1000000-0000-4000-8000-${String(101+i).padStart(12,'0')}`:uuid(100+i),key,contract:{key,...(key==='workflow_commander.internal'?{}:{execution_profile:'codex_agent'})},activities:[{activity_id:activities[i].activity_id,activity_version_id:activities[i].id}]},'workflow_id'));
 const snapshot={schema_version:1,scope,repo,revision:sha,status:'verified',gaps:[],definitions:{workflows,activities}};snapshot.snapshot_sha256=digest(snapshot);
 const report={protocol:'pilot_release_verification_v1',purpose:'release_verification',scope,source:{repo,head_revision:sha},snapshot_sha256:snapshot.snapshot_sha256,verification_status:'verified',gaps:[],assertion_source:'current_registration',definition_versions:{workflows,activities},expected_usages:workflows.map(w=>({workflow_id:w.workflow_id})),required_assertions:[{assertion_ref:scope+'.sh',source_bindings:[]}]};
 report.assertion_plan_sha256=digest(Object.fromEntries(['scope','source','definition_versions','expected_usages','required_assertions','assertion_source'].map(k=>[k,report[k]])));
 const receipt={purpose:'release_verification',actor:'pilot_release_verification',verdict:'PASS',scope:'declared_pilot_regressions',business_runtime_status:'not_evaluated',snapshot_sha256:snapshot.snapshot_sha256,assertion_plan_sha256:report.assertion_plan_sha256,source:report.source,report_sha256:digest(Buffer.from(JSON.stringify(report))),assertions:[{assertion_ref:scope+'.sh',source_repo:repo,source_revision:sha,test_sha256:'b'.repeat(64),source_bindings:[],exit_code:0}]};return{snapshot,report,receipt};
}
export function fixture(){return{...evidence('zenithjoy',['douyin_video_discovery','douyin_video_processing','douyin_comment_scoring','douyin_lead_outreach','douyin_video_publish.android']),commander:evidence('commander-generic',['workflow_report.internal','workflow_commander.internal']),patrol:evidence('cecelia-device-patrol-definitions',['single-phone-account-patrol'])};}
test('a candidate containing the Bilibili workflow cannot install without its own Pilot receipt',async()=>{
 const {targetDefinitions}=await import('../deployment-targets.mjs');
 assert.throws(()=>targetDefinitions(fixture(),sha,()=>bytes,{bilibiliRequired:true}),/B站.*Pilot/);
});
test('双scope唯一MMV七流程/xian四流程，完整receipt不能偷减且同key不同版本拒绝',async()=>{
 const {targetDefinitions}=await import('../deployment-targets.mjs');const bundle=fixture();
 const result=targetDefinitions(bundle,sha,()=>bytes);assert.equal(result.mmv.definitions.workflows.length,7);assert.equal(result['xian-m4'].definitions.workflows.length,4);
 for(const mutate of [b=>delete b.commander,b=>b.commander.receipt.assertions=[],b=>b.commander.report.scope='zenithjoy',b=>b.receipt.assertions[0].exit_code=1]){const copy=structuredClone(bundle);mutate(copy);assert.throws(()=>targetDefinitions(copy,sha,()=>bytes));}
});
test('正式发布缺业务运行授权时不创建任何 release',async()=>{
 const {prepareTargetReleases}=await import('../deployment-targets.mjs');
 const requests=[];
 await assert.rejects(prepareTargetReleases({bundle:fixture(),sha,attemptKey:'github:123:1',readFile:()=>bytes,
  environment:'production',businessRunIds:[],request:async path=>requests.push(path)}),/真实候选run/);
 assert.deepEqual(requests,[]);
});
test('旧本机manifest保留本机files视图，与Commander共享同一MMV release/ACK',async()=>{
 const {localManifestView}=await import('../deployment-targets.mjs');const local={source_repo:repo,source_commit:sha,files:[{path:'services/phone-adb-controller/a.sh',deployed_path:'a.sh',content_sha256:digest(bytes)}]};
 const ack={...local,files:[...local.files,{path:'remote/phone',deployed_path:'xian-m4:~/phone',content_sha256:digest(bytes)}],release_id:uuid(10),observation_id:uuid(11),environment:'production',target:'mmv'};
 const view=localManifestView(local,ack);assert.deepEqual(view.files,local.files);assert.equal(view.release_id,ack.release_id);assert.equal(view.observation_id,ack.observation_id);
 assert.throws(()=>localManifestView({...local,source_commit:'b'.repeat(40)},ack));
});
test('真实commander-only无正式map在任何ssh副作用前拒绝',()=>{
 const dir=mkdtempSync(join(tmpdir(),'commander-deploy-map-')),marker=join(dir,'called');for(const name of ['ssh','scp'])writeFileSync(join(dir,name),`#!/bin/sh\nprintf called > '${marker}'\nexit 99\n`,{mode:0o755});
 const result=spawnSync('bash',[new URL('../deploy.sh',import.meta.url).pathname,'--commander-only'],{env:{...process.env,PATH:dir+':'+process.env.PATH,WF_COMMANDER_RELEASES_FILE:'',WF_DEPLOY_PLAN_FILE:''},encoding:'utf8'});
 assert.notEqual(result.status,0);assert.equal(existsSync(marker),false,'缺map已经触及远端');
});

for(const version of [1,2])test('真实HTTP xian→唯一MMV观测，两个入口只收到同ACK本机视图 v'+version,async t=>{
 const protocol='phone-package-transaction-v'+version;
 const {createServer}=await import('node:http');const {brainRequest}=await import('../deployment-preflight.mjs');const {observeUnified}=await import('../deployment-unified-observe.mjs');
 const folder=mkdtempSync(join(tmpdir(),'unified-http-'));const local={schema_version:1,source_repo:repo,source_commit:sha,files:[{path:'services/phone-adb-controller/a.sh',deployed_path:'a.sh',content_sha256:digest(bytes)}]};
 const extra={kind:'code',repo,revision:sha,path:version===1?'services/phone-adb-controller/commander/wf-report.py':'.agents/skills/multi-platform-publish/SKILL.md',digest:'sha256:'+digest(bytes)};
 const releases={};for(const [target,id]of [['xian-m4',uuid(10)],['mmv',uuid(11)]]){const r={id,target,environment:'production',payload:{components:[{kind:'repo',repo,revision:sha},{kind:'code',repo,revision:sha,path:local.files[0].path,digest:'sha256:'+digest(bytes)},...(target==='mmv'?[extra]:[])]}};r.manifest_sha256=digest({environment:r.environment,target,payload:r.payload});releases[id]=r;}
 const observations=new Map(),posts=[],published=[];
 const server=createServer(async(req,res)=>{assert.equal(req.headers.authorization,'Bearer fixture-token');const parts=req.url.split('/'),id=parts[4];let value;
  if(req.method==='POST'){let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw);posts.push(body);value={observation:{id:'obs-'+id,release_id:id,payload:body}};observations.set(id,value.observation);}
  else if(req.url.endsWith('/gate'))value={deployed:true,actual_matches:true,current_observation_id:observations.get(id).id};
  else if(req.url.includes('/observations/'))value={observation:observations.get(id)};else value={release:releases[id]};res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(value));});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>server.close());
 const base=`http://127.0.0.1:${server.address().port}`,plan={source_repo:repo,source_commit:sha,releases:{mmv:releases[uuid(11)]},release_ids:{'xian-m4':uuid(10),mmv:uuid(11)}};
 const result=await observeUnified({protocol,plan,xianManifest:local,mmvManifest:local,options:{environment:'production',collector:'fixture',attemptKey:'same-deploy',brainUrl:base,stateDir:folder,request:brainRequest(base,'fixture-token')},collectXian:async m=>({...m,observed_hostname:'mac-mini-m4-xian'}),collectMmv:async(m,ack)=>{assert.equal(published[0].manifest.observation_id,ack.observation_id);return{...m,observed_hostname:'aad17-2'};},publish:async(host,path,manifest)=>published.push({host,path,manifest})});
 assert.deepEqual(posts.map(p=>p.target),['xian-m4','mmv']);assert.equal(published.length,3);assert.equal(published[1].manifest.observation_id,published[2].manifest.observation_id);assert.deepEqual(result.mmv.files,local.files);assert.equal(posts[1].components.length,3);
 for(const {manifest} of published)assert.equal(manifest.protocol,version===2?protocol:undefined);
 assert.deepEqual(published.map(x=>x.path),['bin-harvest/deployment-manifest.json',
  (version===2?'.local/share/zenithjoy':'.openclaw')+'/leadgen-scripts/deployment-manifest.json',
  'bin-harvest/deployment-manifest.json']);
});

for(const file of ['deployment-installed.test.py','deployment-guard-layout.test.py'])
test('部署互斥与真实安装采集 Python 回归 '+file,()=>{
 const result=spawnSync('python3',['-B',new URL('./'+file,import.meta.url).pathname],{encoding:'utf8'});
 assert.equal(result.status,0,result.stdout+'\n'+result.stderr);
});

// 使用官方作者协议的实际字段形状；全为隔离fixture，非生产发布或真实Git证明。
const planKeys=['scope','source','definition_versions','expected_usages','required_assertions','assertion_source'];
function sealPlan(e){
 e.report.assertion_plan_sha256=digest(Object.fromEntries([...planKeys,...(Object.hasOwn(e.report,'implementation_source_set')?['implementation_source_set']:[])].map(k=>[k,e.report[k]])));
 Object.assign(e.receipt,{assertion_plan_sha256:e.report.assertion_plan_sha256,report_sha256:digest(Buffer.from(JSON.stringify(e.report)))});
}
function authoringCommander(bundle){
 // 独立预期来自fixture的两个固定Activity/version，保留官方完整身份定位。
 bundle.commander.report.implementation_source_set=[0,1].map(i=>({activity_id:uuid(600+i),activity_definition_version_id:uuid(800+i),kind:'code',repo,path:'services/phone-adb-controller/commander/wf-report.py',revision:sha,digest:'sha256:'+digest(bytes),scope:'activity',field:'implementation'}));
 bundle.commander.report.implementation_source_set.sort((a,b)=>digest(a).localeCompare(digest(b)));sealPlan(bundle.commander);return bundle;
}
test('官方source_set完整计划可部署目标七/四流程，旧无字段报告继续合法',async()=>{
 const {targetDefinitions}=await import('../deployment-targets.mjs');
 for(const bundle of [fixture(),authoringCommander(fixture())]){const out=targetDefinitions(bundle,sha,()=>bytes);assert.equal(out.mmv.definitions.workflows.length,7);assert.equal(out['xian-m4'].definitions.workflows.length,4);}
});
test('部署前置同样消费完整source_set摘要，不在下一道旧格式门禁失败',async()=>{
 const {validateDeploymentEvidence}=await import('../deployment-preflight.mjs');const b=fixture();
 b.report.implementation_source_set=[0,1,2,3,4].map(i=>({activity_id:uuid(500+i),activity_definition_version_id:uuid(700+i),kind:'code',repo,path:'services/phone-adb-controller/douyin-phone-adb',revision:sha,digest:'sha256:'+digest(bytes),scope:'activity',field:'implementation'}));
 b.report.implementation_source_set.sort((a,b)=>digest(a).localeCompare(digest(b)));sealPlan(b);
 assert.equal(validateDeploymentEvidence(b,sha,()=>bytes).definitions.workflows.length,4);
});
test('持久 review 安装必须先禁用旧 daemon 和封存候选，任一文件失败不得启新 daemon',()=>{
 const backend=readFileSync(new URL('../deployment-backend.mjs',import.meta.url),'utf8');
 const deploy=readFileSync(new URL('../deploy.sh',import.meta.url),'utf8');
 const suspend=backend.indexOf("tool(host,'service','suspend-if-review')");
 const seal=backend.indexOf("tool(host,'candidate-fence','seal-if-review')");
 const start=backend.indexOf("writeRecord('started',true,null)");
 assert.ok(suspend>=0&&seal>suspend&&start>seal,'安装开始前须完成跨重启禁用与旧候选封存');
 const apply=deploy.indexOf('phone_transaction_tool xian-m4 service apply');
 assert.ok(apply>0);
 assert.match(deploy.slice(Math.max(0,apply-300),apply),/\[\[ "\$FAILED" == 0 \]\] \|\| exit 1/,
              '任一M4 payload、input pair 或 controller 安装失败，不能启动新daemon');
});
test('child 安装入口必须独立读回旧 daemon 已禁用和候选已封存',()=>{
 const backend=readFileSync(new URL('../deployment-backend.mjs',import.meta.url),'utf8');
 const child=backend.slice(backend.indexOf('export function verifyChildTransaction'),backend.indexOf('export async function runPackageTransaction'));
 assert.match(child,/admission\.verified===true&&\['review-preserve','exclusive'\]\.includes\(admission\.mode\)/,
              '未知 maintenance 模式或空读回不得跳过 review 守卫');
 assert.match(child,/deployment-service\.py','verify-suspended-if-review'/);
 assert.match(child,/deployment-candidate-fence\.py','verify-if-review'/);
 assert.ok(child.indexOf('deployment-service.py')<child.indexOf('deployment-candidate-fence.py'));
 assert.match(child,/service\.review_suspended===true&&fence\.verified===true&&!fence\.skipped/,
              '跳过或未知读回不能放行 child 安装');
});
test('自洽重算plan与receipt也不能伪造未绑定来源、版本、漏项或malformed集合',async()=>{
 const {targetDefinitions}=await import('../deployment-targets.mjs');
 for(const [label,mutate]of [
 ['digest',e=>e.report.implementation_source_set[0].digest='sha256:'+'f'.repeat(64)],
 ['revision',e=>e.report.implementation_source_set[0].revision='b'.repeat(40)],
 ['version',e=>e.report.implementation_source_set[0].activity_definition_version_id=uuid(999)],
 ['activity',e=>e.report.implementation_source_set[0].activity_id=uuid(998)],
 ['field',e=>e.report.implementation_source_set[0].field='implementation_bindings'],
 ['index',e=>e.report.implementation_source_set[0].index=7],
 ['step',e=>e.report.implementation_source_set[0].step_key='unbound-step'],
 ['unbound-path',e=>e.report.implementation_source_set[0].path='unbound.js'],
 ['missing',e=>e.report.implementation_source_set.pop()],
 ['duplicate',e=>e.report.implementation_source_set.push(e.report.implementation_source_set[0])],
 ['empty',e=>e.report.implementation_source_set=[]],['null',e=>e.report.implementation_source_set=null],
 ['object',e=>e.report.implementation_source_set={}],['malformed',e=>e.report.implementation_source_set=[{}]],
 ]){const b=authoringCommander(fixture());mutate(b.commander);sealPlan(b.commander);assert.throws(()=>targetDefinitions(b,sha,()=>bytes),undefined,label);}
 const b=authoringCommander(fixture());b.commander.report.assertion_plan_sha256='f'.repeat(64);assert.throws(()=>targetDefinitions(b,sha,()=>bytes));
});

test('第三scope证据必须完整，但其固定历史实现不混入七/四流程安装',async()=>{
 const {targetDefinitions}=await import('../deployment-targets.mjs');const b=fixture(),p=b.patrol,a=p.snapshot.definitions.activities[0];
 a.payload.implementation_bindings[0].revision='b'.repeat(40);a.payload_sha256=digest({source:{repo:a.source_repo,path:a.source_path,commit:a.source_commit},payload:a.payload});
 const {snapshot_sha256,...body}=p.snapshot;p.snapshot.snapshot_sha256=digest(body);p.report.snapshot_sha256=p.snapshot.snapshot_sha256;p.receipt.snapshot_sha256=p.snapshot.snapshot_sha256;
 p.report.implementation_source_set=[{activity_id:uuid(600),activity_definition_version_id:uuid(800),kind:'code',repo,path:'services/phone-adb-controller/douyin-phone-adb',revision:'b'.repeat(40),digest:'sha256:'+digest(bytes),scope:'activity',field:'implementation'}];sealPlan(p);
 const out=targetDefinitions(b,sha,()=>bytes);assert.equal(out.mmv.definitions.workflows.length,7);assert.ok(out.mmv.components.every(c=>c.revision===sha));
 for(const [label,mutate]of [['missing',x=>delete x.patrol],['missing-source-set',x=>{delete x.patrol.report.implementation_source_set;sealPlan(x.patrol);}],['scope',x=>x.patrol.report.scope='other'],['receipt',x=>x.patrol.receipt.assertions[0].exit_code=1],['source_set',x=>{x.patrol.report.implementation_source_set[0].revision='c'.repeat(40);sealPlan(x.patrol);}]] ) {const invalid=structuredClone(b);mutate(invalid);assert.throws(()=>targetDefinitions(invalid,sha,()=>bytes),undefined,label);}
});

function centralSkillCommander(){
 const b=authoringCommander(fixture()),e=b.commander,a=e.snapshot.definitions.activities[0];
 const binding=a.payload.implementation_bindings[0];
 Object.assign(binding,{kind:'skill',name:'workflow-commander',version:'2.0.22',content_sha256:binding.digest.slice(7),path:'services/phone-adb-controller/commander/skills/workflow-commander/SKILL.md',resolved_source:{repo:'perfectuser21/zenithjoy-skills',path:'business-skills/zenithjoy/services/phone-adb-controller/commander/skills/workflow-commander/SKILL.md',revision:'c'.repeat(40)}});
 resealSnapshot(e);
 e.report.implementation_source_set=e.snapshot.definitions.activities.flatMap(a=>a.payload.implementation_bindings.map(x=>({activity_id:a.activity_id,activity_definition_version_id:a.id,...Object.fromEntries(['kind','repo','path','revision','digest','scope','step_key','field','index','resolved_source'].filter(k=>x[k]!==undefined).map(k=>[k,x[k]]))})));
 e.report.implementation_source_set.sort((x,y)=>digest(x).localeCompare(digest(y)));sealPlan(e);return b;
}
function resealSnapshot(e){
 for(const a of e.snapshot.definitions.activities)a.payload_sha256=digest({source:{repo:a.source_repo,path:a.source_path,commit:a.source_commit},payload:a.payload});
 const {snapshot_sha256,...body}=e.snapshot;e.snapshot.snapshot_sha256=digest(body);e.report.snapshot_sha256=e.snapshot.snapshot_sha256;e.receipt.snapshot_sha256=e.snapshot.snapshot_sha256;
}
test('正规中央Skill双来源原字段进入严格计划，七/四流程仍完整且旧无派生来源兼容',async()=>{
 const {targetDefinitions}=await import('../deployment-targets.mjs');
 for(const b of [fixture(),authoringCommander(fixture()),centralSkillCommander()]){
  const actual=targetDefinitions(b,sha,()=>bytes);assert.equal(actual.mmv.definitions.workflows.length,7);assert.equal(actual['xian-m4'].definitions.workflows.length,4);
 }
});
test('report或snapshot单边篡改派生来源即使自洽重算摘要也拒绝',async()=>{
 const {targetDefinitions}=await import('../deployment-targets.mjs');
 for(const side of ['report','snapshot']){
  const b=centralSkillCommander(),e=b.commander;
  e.report.implementation_source_set.find(x=>x.kind==='skill').resolved_source=structuredClone(e.report.implementation_source_set.find(x=>x.kind==='skill').resolved_source);
  const r=side==='report'?e.report.implementation_source_set.find(x=>x.kind==='skill').resolved_source:e.snapshot.definitions.activities[0].payload.implementation_bindings[0].resolved_source;
  r.revision='d'.repeat(40);resealSnapshot(e);sealPlan(e);assert.throws(()=>targetDefinitions(b,sha,()=>bytes),undefined,side);
 }
});
test('中央派生身份仅允许规范Skill三字段，错来源/穿越/坏SHA/代码冒充/漏项均拒绝',async()=>{
 const {targetDefinitions}=await import('../deployment-targets.mjs');
 for(const [label,mutate]of [
  ['repo',x=>x.resolved_source.repo='evil/skills'],['path',x=>x.resolved_source.path='business-skills/cecelia/'+x.path],
  ['traversal',x=>x.resolved_source.path='business-skills/zenithjoy/../'+x.path],['sha',x=>x.resolved_source.revision='main'],
  ['array-sha',x=>x.resolved_source.revision=['c'.repeat(40)]],['undefined',x=>x.resolved_source=undefined],['extra',x=>x.resolved_source.extra=true],['null',x=>x.resolved_source=null],['array',x=>x.resolved_source=[]],['code',x=>x.kind='code'],
 ]){
  const b=centralSkillCommander(),e=b.commander,binding=e.snapshot.definitions.activities[0].payload.implementation_bindings[0],entry=e.report.implementation_source_set.find(x=>x.kind==='skill');mutate(binding);for(const key of ['kind','repo','path','revision','digest','scope','step_key','field','index','resolved_source'])if(Object.hasOwn(binding,key))entry[key]=structuredClone(binding[key]);else delete entry[key];resealSnapshot(e);e.report.implementation_source_set.sort((x,y)=>digest(x).localeCompare(digest(y)));sealPlan(e);assert.throws(()=>targetDefinitions(b,sha,()=>bytes),undefined,label);
 }
 for(const mode of ['missing-row','duplicate-row','missing-resolved']){
  const b=centralSkillCommander(),e=b.commander,index=e.report.implementation_source_set.findIndex(x=>x.kind==='skill');if(mode==='missing-row')e.report.implementation_source_set.splice(index,1);else if(mode==='duplicate-row')e.report.implementation_source_set.push(structuredClone(e.report.implementation_source_set[index]));else delete e.report.implementation_source_set[index].resolved_source;sealPlan(e);assert.throws(()=>targetDefinitions(b,sha,()=>bytes),undefined,mode);
 }
});

test('没有 PG Activity 声明时，候选以同版宿主 descriptor 验证共享 PG', async()=>{
 const {targetDefinitions}=await import('../deployment-targets.mjs');
 const {preflightPgLockIdentity}=await import('../preflight-pg-dependencies.mjs');
 const path='services/phone-adb-controller/preflight-pg-lock.json';
 const data=readFileSync(new URL('../preflight-pg-lock.json',import.meta.url));
 const bundle=fixture(),lock=preflightPgLockIdentity();
 const out=targetDefinitions(bundle,sha,name=>name===path?data:bytes,{preflightPgLock:lock});
 assert.deepEqual(Object.keys(out),['xian-m4','mmv']);
 assert.ok(Object.values(out).every(target=>!target.components.some(component=>component.path===path)));
 assert.throws(()=>targetDefinitions(bundle,sha,()=>bytes,{preflightPgLock:lock}),/宿主.*摘要/);
});

test('未知观测协议或新版混入旧 Commander 时必须在首个远程操作前拒绝',async()=>{
 const {observeUnified}=await import('../deployment-unified-observe.mjs');
 for(const protocol of ['invalid',null,'phone-package-transaction-v2']){
  await assert.rejects(observeUnified({protocol,plan:{commander_releases:{legacy:'x'}}}),/协议|Commander/);
 }
});

test('历史观测与新版目录不得混用，冲突必须在发布前拒绝',async()=>{
 const {observationPaths,atomicManifest}=await import('../deployment-unified-observe.mjs');
 const v2='phone-package-transaction-v2';
 assert.throws(()=>observationPaths({protocol:v2}),/协议/);
 const old=observationPaths({})[1][1],current=observationPaths({},v2)[1][1];
 assert.notEqual(current,old);
 assert.throws(()=>atomicManifest('mmv',old,{},null,undefined,v2),/协议/);
 assert.throws(()=>atomicManifest('xian-m4',current,{},null,undefined,v2),/协议/);
});

test('双机预发覆盖已登记的回访和对应 Activity，生产保留原范围',async()=>{
 const {targetDefinitions,verifyTargetRelease,prepareTargetReleases}=await import('../deployment-targets.mjs');
 const inbox='douyin_inbox_review',id='e74c953e-9f91-4a79-862d-05ae48f435b5';
 const bundle=fixture(),rows=bundle.snapshot.definitions;
 const activity=row(890,{...rows.activities[0].payload,activity_id:uuid(590)},'activity_id');
 const workflow=row(990,{key:inbox,workflow_id:id,activities:[{activity_version_id:activity.id,activity_id:activity.activity_id}]},'workflow_id');
 rows.activities.push(activity);rows.workflows.push(workflow);
 bundle.report.expected_usages.push({workflow_id:id});resealSnapshot(bundle);sealPlan(bundle);
 const candidate=targetDefinitions(bundle,sha,()=>bytes,{archiveFoundation:true});
 const production=targetDefinitions(bundle,sha,()=>bytes);
 const releases=new Map();
 const request=async(path,input)=>{
  if(!input)return {release:releases.get(path)};
  assert.equal(path,'/api/brain/releases');
  assert.deepEqual(input.workflows.filter(w=>w.workflow_definition_version_id===workflow.id),
   [{workflow_definition_version_id:workflow.id,payload_sha256:workflow.payload_sha256}]);
  const {target,environment,components}=input;
  const release={target,environment,payload:{...candidate[target].definitions,components,verification:{status:'verified'}}};
  release.manifest_sha256=digest(release);
  release.id=uuid(300+releases.size);
  releases.set(path+'/'+release.id,release);
  return {release};
 };
 const plan=await prepareTargetReleases({bundle,sha,readFile:()=>bytes,request,attemptKey:'github:123:1',environment:'staging:'+sha});
 assert.equal(releases.size,2);
 for(const target of ['mmv','xian-m4']){
  const {definitions}=candidate[target];
  assert.deepEqual(definitions.workflows.filter(w=>w.workflow_id===id),[workflow]);
  assert.ok(definitions.activities.includes(activity));
  assert.ok(!production[target].definitions.workflows.some(w=>w.workflow_id===id));
  assert.throws(()=>verifyTargetRelease(plan.releases[target],target,sha,production[target],plan.environment));
 }
 workflow.workflow_id=uuid(123);
 resealSnapshot(bundle);sealPlan(bundle);
 assert.throws(()=>targetDefinitions(bundle,sha,()=>bytes,{archiveFoundation:true}),/固定预发工作流/);
});
