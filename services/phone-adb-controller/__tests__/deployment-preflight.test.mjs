import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync,chmodSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync,spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {digest} from '../runtime-definition.mjs';
import {registerSkillSupportTests,registerAliasedSkillSupportTests} from './fixtures/deployment-skill-support-cases.mjs';
import {normalizedDescriptions} from './fixtures/normalized-description-bindings.mjs';
const moduleUrl=new URL('../deployment-preflight.mjs',import.meta.url);
async function implementation(){assert.ok(existsSync(moduleUrl),'部署必须具备真实release预检');return import(moduleUrl);}
const repo='perfectuser21/zenithjoy-workspace',sha='a'.repeat(40);
const wid=[101,102,103,104].map(n=>`b1000000-0000-4000-8000-${String(n).padStart(12,'0')}`);
const vid=['11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222','77777777-7777-4777-8777-777777777777','88888888-8888-4888-8888-888888888888'];
const avId='33333333-3333-4333-8333-333333333333',aid='44444444-4444-4444-8444-444444444444';
const file='services/phone-adb-controller/entry.sh',bytes=Buffer.from('fixed code\n');
function row(id,payload,extra={}){const source={repo,path:'product-map/contracts/phone.json',commit:sha};return {id,...extra,source_repo:repo,source_path:source.path,source_commit:sha,payload,payload_sha256:digest({source,payload})};}
export function fixture(){
 const binding={kind:'code',scope:'activity',repo,path:file,revision:sha,digest:'sha256:'+digest(bytes),status:'verified'};
 const activities=[row(avId,{activity_id:aid,implementation_bindings:[binding],steps:[]},{activity_id:aid})];
 const workflows=wid.map((id,i)=>row(vid[i],{workflow_id:id,key:['douyin_video_discovery','douyin_video_processing','douyin_comment_scoring','douyin_lead_outreach'][i],activities:[{activity_id:aid,activity_version_id:avId}]},{workflow_id:id}));
 const snapshot={schema_version:1,scope:'zenithjoy',repo,revision:sha,status:'verified',gaps:[],definitions:{workflows,activities}};
 snapshot.snapshot_sha256=digest(snapshot);
 const report={source:{repo,base_revision:'b'.repeat(40),head_revision:sha,changed_files:[file]},mapping_status:'verified',truncated:false,gaps:[],
  protocol:'pilot_release_verification_v1',purpose:'release_verification',scope:'zenithjoy',snapshot_sha256:snapshot.snapshot_sha256,verification_status:'verified',assertion_source:'current_registration',definition_versions:{workflows,activities},expected_usages:wid.map(workflow_id=>({workflow_id})),required_assertions:[{assertion_ref:'test.sh'}]};
 report.source={repo,head_revision:sha};
 report.assertion_plan_sha256=digest(Object.fromEntries(['scope','source','definition_versions','expected_usages','required_assertions','assertion_source'].map(k=>[k,report[k]])));
 const receipt={purpose:'release_verification',actor:'pilot_release_verification',verdict:'PASS',scope:'declared_pilot_regressions',business_runtime_status:'not_evaluated',snapshot_sha256:snapshot.snapshot_sha256,assertion_plan_sha256:report.assertion_plan_sha256,source:report.source,report_sha256:digest(Buffer.from(JSON.stringify(report))),assertions:[{assertion_ref:'test.sh',source_repo:repo,source_revision:sha,test_sha256:'c'.repeat(64),exit_code:0}]};
 const manifest={source_repo:repo,source_commit:sha,files:[{path:file,content_sha256:digest(bytes)}]};
 return {bundle:{snapshot,report,receipt},manifest};
}
function release(f,target='xian-m4'){
 const payload={...f.bundle.snapshot.definitions,components:[{kind:'repo',repo,revision:sha},{kind:'code',repo,path:file,revision:sha,digest:'sha256:'+digest(bytes)}],verification:{status:'verified'}};
 const r={id:target==='xian-m4'?vid[0]:vid[2],environment:'production',target,payload};r.manifest_sha256=digest({environment:r.environment,target:r.target,payload});return r;
}
function withOtherWorkflow(){
 const f=fixture(),version='55555555-5555-4555-8555-555555555555',activity='66666666-6666-4666-8666-666666666666';
 const extraActivity=row(version,{activity_id:activity,implementation_bindings:[{kind:'skill',scope:'activity',repo,path:'.agents/skills/publish/SKILL.md',revision:sha,digest:'sha256:'+digest(Buffer.from('other skill')),status:'verified'}],steps:[]},{activity_id:activity});
 const otherId='b2000000-0000-4000-8000-000000000001';
 const extraWorkflow=row('99999999-9999-4999-8999-999999999999',{workflow_id:otherId,key:'other_publish',activities:[{activity_id:activity,activity_version_id:version}]},{workflow_id:otherId});
 f.bundle.snapshot.definitions.workflows.push(extraWorkflow);f.bundle.snapshot.definitions.activities.push(extraActivity);
 f.bundle.report.expected_usages.push({workflow_id:otherId});
 return f;
}
function refreshEvidence(f){
 const s=f.bundle.snapshot,{snapshot_sha256,...body}=s;s.snapshot_sha256=digest(body);
 const p=f.bundle.report;p.snapshot_sha256=s.snapshot_sha256;
 p.assertion_plan_sha256=digest(Object.fromEntries(['scope','source','definition_versions','expected_usages','required_assertions','assertion_source'].map(k=>[k,p[k]])));
 Object.assign(f.bundle.receipt,{snapshot_sha256:s.snapshot_sha256,assertion_plan_sha256:p.assertion_plan_sha256,report_sha256:digest(Buffer.from(JSON.stringify(p)))});
}
test('全批CI有其他流程时，只打包目标四获客流程与其完整依赖',async()=>{
 const {validateDeploymentEvidence}=await implementation(),f=withOtherWorkflow();refreshEvidence(f);
 const out=validateDeploymentEvidence(f.bundle,sha,path=>{assert.equal(path,file,'不读取未部署流程的资产');return bytes;});
 assert.deepEqual(out.definitions.workflows.map(w=>w.workflow_id).sort(),wid.slice().sort());
 assert.deepEqual(out.definitions.activities.map(a=>a.id),[avId]);
 assert.ok(!out.components.some(c=>c.path?.startsWith('.agents/')));
 assert.equal(f.bundle.snapshot.definitions.workflows.length,5,'原始完整CI快照不修改');
});
test('候选校验只为已冻结的旧 Foundation 绑定读取其原始版本；生产平铺路径保持严格',async()=>{
 const {validateDeploymentEvidence}=await implementation(),f=fixture(),old='b'.repeat(40),historical=Buffer.from('older fixed code\n');
 const activity=f.bundle.snapshot.definitions.activities[0],binding=activity.payload.implementation_bindings[0];
 binding.field='implementation_bindings';
 activity.payload.implementation_bindings.push({...binding,revision:old,digest:'sha256:'+digest(historical),purpose:'foundation_host',index:1});
 activity.payload_sha256=digest({source:{repo,path:activity.source_path,commit:sha},payload:activity.payload});
 const sourceSet=activity.payload.implementation_bindings.map(({kind,repo,path,revision,digest,scope,field,index})=>({activity_id:aid,activity_definition_version_id:avId,kind,repo,path,revision,digest,scope,field,...(index!==undefined?{index}:{})}));
 f.bundle.report.implementation_source_set=sourceSet.sort((a,b)=>digest(a).localeCompare(digest(b)));
 refreshEvidence(f);
 const report=f.bundle.report,receipt=f.bundle.receipt;
 report.assertion_plan_sha256=digest(Object.fromEntries(['scope','source','definition_versions','expected_usages','required_assertions','assertion_source','implementation_source_set'].map(k=>[k,report[k]])));
 receipt.assertion_plan_sha256=report.assertion_plan_sha256;receipt.report_sha256=digest(Buffer.from(JSON.stringify(report)));
 const read=(p,revision)=>{assert.equal(p,file);return revision===old?historical:bytes;};
 assert.throws(()=>validateDeploymentEvidence(f.bundle,sha,read),/实现绑定未核验/);
 const candidate=validateDeploymentEvidence(f.bundle,sha,read,{archiveFoundation:true});
 assert.equal(candidate.components.filter(c=>c.kind==='code').length,2);
 assert.ok(candidate.components.some(c=>c.kind==='repo'&&c.revision===old));
 assert.throws(()=>validateDeploymentEvidence(f.bundle,sha,()=>bytes,{archiveFoundation:true}),/本机部署组件字节不符/);
});
test('目标四流程缺失/重复或依赖缺失仍拒绝；CI必须覆盖未打包的其他流程',async()=>{
 const {validateDeploymentEvidence}=await implementation();
 for(const mutate of [f=>f.bundle.snapshot.definitions.workflows.shift(),f=>f.bundle.snapshot.definitions.workflows.push(f.bundle.snapshot.definitions.workflows[0]),f=>f.bundle.snapshot.definitions.activities.shift()]){
  const f=withOtherWorkflow();mutate(f);refreshEvidence(f);assert.throws(()=>validateDeploymentEvidence(f.bundle,sha,()=>bytes));
 }
 const f=withOtherWorkflow();f.bundle.report.definition_versions={...f.bundle.snapshot.definitions,workflows:f.bundle.snapshot.definitions.workflows.slice(0,4)};refreshEvidence(f);
 assert.throws(()=>validateDeploymentEvidence(f.bundle,sha,()=>bytes),/完整固定定义/);
});
test('固定证据生成M4与MMV两目标release；真实Brain回读后才返回可部署映射',async()=>{
 const {prepareDeploymentReleases}=await implementation();const f=fixture(),calls=[];
 const request=async(path,body)=>{calls.push({path,body});if(body)return {release:release(f,body.target)};return {release:release(f,path.endsWith(vid[0])?'xian-m4':'mmv')};};
 const result=await prepareDeploymentReleases({...f,sha,environment:'production',attemptKey:'github:1:1',request,readFile:path=>{assert.equal(path,file);return bytes;}});
 assert.deepEqual(Object.keys(result).sort(),['mmv','xian-m4']);assert.equal(calls.filter(c=>c.body).length,2);
 for(const c of calls.filter(c=>c.body)){assert.equal(c.body.ci_evidence[0].receipt,f.bundle.receipt);assert.equal(c.body.workflows.length,4);}
});
test('错误固定SHA、PR/unknown/admission_only或篡改快照在创建release前拒绝',async()=>{
 const {prepareDeploymentReleases}=await implementation();
 for(const mutate of [f=>f.bundle.report.source.head_revision='b'.repeat(40),f=>f.bundle.report.verification_status='unknown',f=>f.bundle.receipt.purpose='admission_only',f=>f.bundle.snapshot.definitions.activities[0].payload.steps.push({key:'forged'})]){
  const f=fixture();mutate(f);let calls=0;await assert.rejects(prepareDeploymentReleases({...f,sha,environment:'production',attemptKey:'test',request:async()=>{calls++;},readFile:()=>bytes}));assert.equal(calls,0);
 }
});
test('预检拒缺release、错目标/环境/来源、unknownCI与内容漂移',async()=>{
 const {preflightDeploymentReleases}=await implementation();
 for(const mutate of [r=>null,r=>({...r,target:'unrelated'}),r=>({...r,environment:'staging'}),r=>({...r,payload:{...r.payload,verification:{status:'unknown'}}}),r=>({...r,payload:{...r.payload,components:[]}})]){
  const f=fixture();await assert.rejects(preflightDeploymentReleases({manifest:f.manifest,environment:'production',releaseIds:{'xian-m4':vid[0],'mmv':vid[2]},request:async path=>({release:mutate(release(f,path.endsWith(vid[0])?'xian-m4':'mmv'))})}));
 }
});
test('凭据镜像仅接受安全权限的CECELIA_INTERNAL_TOKEN，不执行env内容',async()=>{
 const {readDeploymentToken}=await implementation(),dir=mkdtempSync(join(tmpdir(),'phone-token-')),path=join(dir,'token.env');
 writeFileSync(path,'CECELIA_INTERNAL_TOKEN=fixture-only-token\n',{mode:0o600});assert.equal(readDeploymentToken(path),'fixture-only-token');
 chmodSync(path,0o644);assert.throws(()=>readDeploymentToken(path),/权限/);chmodSync(path,0o600);
 writeFileSync(path,'CECELIA_INTERNAL_TOKEN=$(touch /tmp/never-run-phone-fixture)\n');assert.throws(()=>readDeploymentToken(path));
});
test('真实deploy.sh在任何目标SSH/scp前拒绝无真实release（不只是参数非空）',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'deploy-before-side-effect-')),bin=join(dir,'bin'),marker=join(dir,'side-effect');mkdirSync(bin);
 for(const name of ['ssh','scp'])writeFileSync(join(bin,name),`#!/bin/sh\nprintf invoked > '${marker}'\nexit 99\n`,{mode:0o755});
 const server=createServer((req,res)=>{res.writeHead(404,{'Content-Type':'application/json'});res.end('{}');});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>server.close());
 const child=spawn('bash',[new URL('../deploy.sh',import.meta.url).pathname],{env:{...process.env,PATH:`${bin}:${process.env.PATH}`,BRAIN_URL:`http://127.0.0.1:${server.address().port}`,BRAIN_INTERNAL_TOKEN:'fixture-only',WF_RELEASE_IDS:JSON.stringify({'xian-m4':vid[0],'mmv':vid[2]}),WF_DEPLOY_ENVIRONMENT:'production',WF_DEPLOY_COLLECTOR:'phone-adb-deployer',WF_DEPLOY_ATTEMPT_KEY:'fixture'}});
 let stderr='';child.stdout.resume();child.stderr.on('data',v=>stderr+=v);const code=await new Promise(r=>child.on('close',r));
 assert.notEqual(code,0);assert.equal(existsSync(marker),false,`缺真实release已触目标副作用: ${stderr}`);
});
test('同一CI证据重试部署时release声明完全相同，attempt只用于部署观测',async()=>{
 const {prepareDeploymentReleases}=await implementation(),f=fixture(),posted=[];
 const request=async(path,body)=>{if(body){posted.push(body);return {release:release(f,body.target)};}return {release:release(f,path.endsWith(vid[0])?'xian-m4':'mmv')};};
 for(const attemptKey of ['github:42:100:1','github:42:101:2'])await prepareDeploymentReleases({...f,sha,environment:'production',attemptKey,request,readFile:()=>bytes});
 assert.deepEqual(posted[0],posted[2]);assert.deepEqual(posted[1],posted[3]);
});
test('不同受信CI run即使报告相同仍有独立不可变release key',async()=>{
 const {prepareDeploymentReleases}=await implementation(),f=fixture(),keys=[];
 const request=async(path,body)=>{if(body){keys.push(body.release_key);return {release:release(f,body.target)};}return {release:release(f,path.endsWith(vid[0])?'xian-m4':'mmv')};};
 for(const attemptKey of ['github:42:100:1','github:43:101:1'])await prepareDeploymentReleases({...f,sha,environment:'production',attemptKey,request,readFile:()=>bytes});
 assert.notEqual(keys[0],keys[2]);
});

function withBindings(bindings){
 const f=fixture(),{snapshot,report,receipt}=f.bundle,a=snapshot.definitions.activities[0];
 a.payload.implementation_bindings=bindings;a.payload_sha256=digest({source:{repo:a.source_repo,path:a.source_path,commit:a.source_commit},payload:a.payload});
 delete snapshot.snapshot_sha256;snapshot.snapshot_sha256=digest(snapshot);report.snapshot_sha256=snapshot.snapshot_sha256;
 report.assertion_plan_sha256=digest(Object.fromEntries(['scope','source','definition_versions','expected_usages','required_assertions','assertion_source'].map(k=>[k,report[k]])));
 Object.assign(receipt,{snapshot_sha256:snapshot.snapshot_sha256,assertion_plan_sha256:report.assertion_plan_sha256,report_sha256:digest(Buffer.from(JSON.stringify(report)))});
 return f;
}
const validBinding=()=>fixture().bundle.snapshot.definitions.activities[0].payload.implementation_bindings[0];
test('raw规范声明原样保留但不列组件，Activity固定Skill仍可作为入口',async()=>{
 const {validateDeploymentEvidence}=await implementation();
 for(const kind of ['code','skill']){
  const bindings=[{...validBinding(),kind},...structuredClone(normalizedDescriptions)],before=structuredClone(bindings),f=withBindings(bindings);
  const result=validateDeploymentEvidence(f.bundle,sha,()=>bytes);
  assert.deepEqual(result.definitions.activities[0].payload.implementation_bindings,before);
  assert.equal(result.components.length,2);assert.deepEqual(result.components.map(c=>c.kind).sort(),[kind,'repo'].sort());
 }
});
const rejectedBindings={
 '只有raw没有固定入口':()=>structuredClone(normalizedDescriptions),
 '只有Step代码不能冒充Activity入口':()=>[{...validBinding(),scope:'step',step_key:'open_search'},...normalizedDescriptions],
 '无scope不能冒充Activity入口':()=>[{...validBinding(),scope:undefined}],
 '未知kind不能静默过滤':()=>[validBinding(),{kind:'extension',status:'unresolved'}],
 'raw伪标verified不能放行':()=>[validBinding(),{...normalizedDescriptions[0],status:'verified'}],
 '额外坏Code仍拒':()=>[validBinding(),{...validBinding(),status:'unresolved'}],
 '额外坏Skill仍拒':()=>[validBinding(),{...validBinding(),kind:'skill',status:'unresolved'}],
 '组件错固定SHA仍拒':()=>[validBinding(),{...validBinding(),revision:'b'.repeat(40)}],
 '组件路径穿越仍拒':()=>[validBinding(),{...validBinding(),path:'../entry.sh'}],
};
for(const [name,bindings] of Object.entries(rejectedBindings))test(name+'，网络前拒绝',async()=>{
 const {prepareDeploymentReleases}=await implementation(),f=withBindings(bindings());let calls=0;
 await assert.rejects(prepareDeploymentReleases({...f,sha,environment:'production',attemptKey:'github:42:100:1',readFile:()=>bytes,request:async()=>{calls++;}}),/部署预检: (缺Activity固定实现|实现绑定未核验|组件路径无效)/);
 assert.equal(calls,0);
});
test('raw共存不放宽固定实现实际字节核验',async()=>{
 const {validateDeploymentEvidence}=await implementation(),f=withBindings([validBinding(),...normalizedDescriptions]);
 assert.throws(()=>validateDeploymentEvidence(f.bundle,sha,()=>Buffer.from('drift')),/本机部署组件字节不符/);
});

test('四新流程冻结集合缺项、重复或夹带旧入口均在发布前拒绝',async()=>{
 const {validateDeploymentEvidence}=await implementation();
 for(const mutate of [rows=>rows.pop(), rows=>rows[3]=structuredClone(rows[0]), rows=>rows.push(structuredClone(rows[0])), rows=>{rows[0].workflow_id='b1000000-0000-4000-8000-000000000001';rows[0].payload.workflow_id=rows[0].workflow_id;}]){
  const f=fixture();mutate(f.bundle.snapshot.definitions.workflows);
  const {snapshot,report,receipt}=f.bundle;
  for(const row of snapshot.definitions.workflows)row.payload_sha256=digest({source:{repo:row.source_repo,path:row.source_path,commit:row.source_commit},payload:row.payload});
  delete snapshot.snapshot_sha256;snapshot.snapshot_sha256=digest(snapshot);report.snapshot_sha256=snapshot.snapshot_sha256;
  Object.assign(receipt,{snapshot_sha256:snapshot.snapshot_sha256,report_sha256:digest(Buffer.from(JSON.stringify(report)))});
  assert.throws(()=>validateDeploymentEvidence(f.bundle,sha,()=>bytes),/四流程唯一Workflow/);
 }
});

test('发布映射缺MMV或夹带未知目标，在任何回读前拒绝',async()=>{
 const {preflightDeploymentReleases}=await implementation();
 for(const releaseIds of [{'xian-m4':vid[0]},{'xian-m4':vid[0],mmv:vid[2],forged:vid[3]},{'xian-m4':vid[0],mmv:vid[2],'xian-m1':vid[1]}]){
  let calls=0;await assert.rejects(preflightDeploymentReleases({manifest:fixture().manifest,environment:'production',releaseIds,request:async()=>{calls++;}}),/目标release/);assert.equal(calls,0);
 }
});

test('四手机只在M4：全部device部署循环仅M4，MMV评分仍正式发布',async()=>{
 const {DEPLOY_HOSTS}=await implementation();assert.deepEqual(DEPLOY_HOSTS,['xian-m4','mmv']);
 const deploy=readFileSync(new URL('../deploy.sh',import.meta.url),'utf8');
 const loops=[...deploy.matchAll(/^for host in ([^;]+); do$/gm)].map(m=>m[1]);
 assert.ok(loops.length>=2,'设备脚本与控制器必须有真实循环');
 assert.deepEqual(loops,Array(loops.length).fill('xian-m4'));
 assert.match(deploy,/node "\$D\/deployment-unified-observe\.mjs"/);
});

test('手机部署固定zenithjoy scope，snapshot或report冒用commander均拒绝',async()=>{
 const {validateDeploymentEvidence}=await implementation();
 for(const [field,error] of [['snapshot',/快照来源/],['report',/CI来源/]]){
  const f=fixture();f.bundle[field].scope='commander-generic';
  assert.throws(()=>validateDeploymentEvidence(f.bundle,sha,()=>bytes),error);
 }
});
test('新公司配置模块发布缺数据库readiness证据必须拒绝安装',async()=>{
 const {preflightDeploymentReleases}=await implementation(),f=fixture();
 f.manifest.files.push({path:'services/phone-adb-controller/company-config-lib.js',content_sha256:'c'.repeat(64)});
 const request=async path=>({release:release(f,path.endsWith(vid[0])?'xian-m4':'mmv')});
 await assert.rejects(()=>preflightDeploymentReleases({manifest:f.manifest,environment:'production',releaseIds:{'xian-m4':vid[0],'mmv':vid[2]},request}),/COMPANY_READINESS_REQUIRED/);
});
test('新公司发布schema失败阻断，schema通过但draft按disabled回执不报业务绿',async()=>{
 const {preflightDeploymentReleases}=await implementation(),f=fixture();
 f.manifest.files.push({path:'services/phone-adb-controller/company-config-lib.js',content_sha256:'c'.repeat(64)});
 const request=async path=>({release:release(f,path.endsWith(vid[0])?'xian-m4':'mmv')});
 const args={manifest:f.manifest,environment:'production',releaseIds:{'xian-m4':vid[0],'mmv':vid[2]},request};
 await assert.rejects(()=>preflightDeploymentReleases({...args,companyReadiness:async()=>{throw Error('COMPANY_SCHEMA_NOT_READY')}}),/COMPANY_SCHEMA_NOT_READY/);
 const releases=await preflightDeploymentReleases({...args,companyReadiness:async()=>({schema_verified:true,business_runtime_status:'disabled',gaps:[{code:'COMPANY_CONFIG_NOT_ENABLED'}]})});
 assert.equal(releases.company_readiness.business_runtime_status,'disabled');assert.equal(releases.company_readiness.gaps.length,1);
});
test('排除终态候选的生产release预检必须读回已生效的数据库约束',async()=>{
 const {preflightDeploymentReleases}=await implementation(),f=fixture();
 f.manifest.files.push({path:'release-evidence/20261031_180000_leadgen_comment_policy_exclusion.sql',content_sha256:'c'.repeat(64)});
 const request=async path=>({release:release(f,path.endsWith(vid[0])?'xian-m4':'mmv')});
 const args={manifest:f.manifest,environment:'production',releaseIds:{'xian-m4':vid[0],mmv:vid[2]},request};
 await assert.rejects(preflightDeploymentReleases({...args,companyReadiness:async()=>({schema_verified:true,business_runtime_status:'ready',gaps:[]})}),/SCORING_EXCLUSION_SCHEMA_NOT_READY/);
 const releases=await preflightDeploymentReleases({...args,companyReadiness:async options=>{assert.equal(options.requireScoringExclusion,true);return {schema_verified:true,scoring_exclusion_verified:true,business_runtime_status:'ready',gaps:[]};}});
 assert.equal(releases.company_readiness.scoring_exclusion_verified,true);
});

// 从官方Pilot39168880088的commander-generic产物抽取一条真实绑定及来源行。
// 仅构造pure plan所需最小字段；保留真实逻辑/中央SHA、内容摘要、元数据及定位，不冒充完整生产快照。
const realCentralBinding={"raw":{"kind":"skill","path":"services/phone-adb-controller/commander/skills/workflow-commander/SKILL.md","repo":"perfectuser21/zenithjoy-workspace","revision":"contract"},"kind":"skill","name":"workflow-commander","path":"services/phone-adb-controller/commander/skills/workflow-commander/SKILL.md","repo":"perfectuser21/zenithjoy-workspace","field":"implementation_bindings","index":0,"scope":"activity","digest":"sha256:91e4434b42635e55c8f9d1cf963454a63b4abb9b62fbd7d513a560f5218aa967","status":"verified","version":"2.0.22","revision":"2d8c15dc1a0e9405f2f673ef6d8bea46ea60eea2","content_sha256":"91e4434b42635e55c8f9d1cf963454a63b4abb9b62fbd7d513a560f5218aa967","resolved_source":{"path":"business-skills/zenithjoy/services/phone-adb-controller/commander/skills/workflow-commander/SKILL.md","repo":"perfectuser21/zenithjoy-skills","revision":"6ab363b826fa9be40799fd998d64ef42ff783d3a"},"validation_scope":"reference_only"};
const realCentralSourceRow={"activity_id":"d842e3e7-72bc-4130-91e1-7f36a73506ee","activity_definition_version_id":"b2baac2c-d775-4ae3-83db-63e929a89c8e","kind":"skill","repo":"perfectuser21/zenithjoy-workspace","path":"services/phone-adb-controller/commander/skills/workflow-commander/SKILL.md","revision":"2d8c15dc1a0e9405f2f673ef6d8bea46ea60eea2","digest":"sha256:91e4434b42635e55c8f9d1cf963454a63b4abb9b62fbd7d513a560f5218aa967","scope":"activity","field":"implementation_bindings","index":0,"resolved_source":{"path":"business-skills/zenithjoy/services/phone-adb-controller/commander/skills/workflow-commander/SKILL.md","repo":"perfectuser21/zenithjoy-skills","revision":"6ab363b826fa9be40799fd998d64ef42ff783d3a"}};
const derivedPlanKeys=['scope','source','definition_versions','expected_usages','required_assertions','assertion_source','implementation_source_set'];
function centralPlanFixture(){
 const binding=structuredClone(realCentralBinding),activity={id:realCentralSourceRow.activity_definition_version_id,activity_id:realCentralSourceRow.activity_id,payload:{activity_id:realCentralSourceRow.activity_id,registration_protocol:'definition-freeze-v1',steps:[],implementation_bindings:[binding]}};
 const snapshot={repo,revision:binding.revision,definitions:{workflows:[],activities:[activity]}};
 const report={scope:'commander-generic',source:{repo,head_revision:binding.revision},definition_versions:{workflows:[],activities:[{id:activity.id,activity_id:activity.activity_id,source_repo:repo,source_commit:binding.revision}]},expected_usages:[{activity_id:activity.activity_id}],required_assertions:[{assertion_ref:'services/phone-adb-controller/commander/commander-v2.test.mjs'}],assertion_source:'current_registration',implementation_source_set:[structuredClone(realCentralSourceRow)]};
 report.assertion_plan_sha256=digest(Object.fromEntries(derivedPlanKeys.map(k=>[k,report[k]])));
 return {snapshot,report,binding};
}
test('真实中央Skill来源行必须从snapshot完整重建，保留原plan摘要与Skill元数据',async()=>{
 const {deploymentAssertionPlan}=await implementation(),f=centralPlanFixture(),before=digest(f);
 const plan=deploymentAssertionPlan(f.report,f.snapshot);
 assert.deepEqual(plan.implementation_source_set,[realCentralSourceRow]);assert.equal(digest(plan),f.report.assertion_plan_sha256);assert.equal(digest(f),before);
 assert.equal(f.binding.name,'workflow-commander');assert.equal(f.binding.version,'2.0.22');assert.equal(f.binding.content_sha256,f.binding.digest.slice(7));
});
test('仅report篡改/漏派生来源、重复、额外字段不能通过完整来源重建',async()=>{
 const {deploymentAssertionPlan}=await implementation();
 for(const [label,mutate]of [
  ['missing',r=>delete r.implementation_source_set[0].resolved_source],
  ['repo',r=>r.implementation_source_set[0].resolved_source.repo='foreign/repo'],
  ['revision',r=>r.implementation_source_set[0].resolved_source.revision='b'.repeat(40)],
  ['path',r=>r.implementation_source_set[0].resolved_source.path='other/SKILL.md'],
  ['extra',r=>r.implementation_source_set[0].resolved_source.extra=true],
  ['row-extra',r=>r.implementation_source_set[0].extra=true],
  ['duplicate',r=>r.implementation_source_set.push(structuredClone(r.implementation_source_set[0]))],
 ]){const f=centralPlanFixture();mutate(f.report);assert.throws(()=>deploymentAssertionPlan(f.report,f.snapshot),undefined,label);}
});
test('snapshot/report共同伪造也必须拒非规范中央身份、Code派生来源及内容摘要冲突',async()=>{
 const {deploymentAssertionPlan}=await implementation();
 for(const [label,mutate]of [
  ['foreign-repo',b=>b.resolved_source.repo=repo],['moving-ref',b=>b.resolved_source.revision='main'],
  ['uppercase-sha',b=>b.resolved_source.revision='A'.repeat(40)],['absolute',b=>b.resolved_source.path='/SKILL.md'],
  ['escape',b=>b.resolved_source.path='../SKILL.md'],['query',b=>b.resolved_source.path='skill/SKILL.md?raw=1'],
  ['extra',b=>b.resolved_source.extra=true],['missing',b=>delete b.resolved_source.revision],
  ['null',b=>b.resolved_source=null],['array',b=>b.resolved_source=[]],
  ['code',b=>b.kind='code'],['non-skill-path',b=>b.path='entry.js'],
  ['digest',b=>b.digest='sha256:'+'0'.repeat(64)],['content-hash',b=>b.content_sha256='bad'],
  ['missing-content-hash',b=>delete b.content_sha256],['missing-name',b=>delete b.name],['missing-version',b=>delete b.version],
 ]){const f=centralPlanFixture();mutate(f.binding);const v=f.report.implementation_source_set[0];for(const k of ['kind','path','digest','resolved_source'])if(f.binding[k]!==undefined)v[k]=structuredClone(f.binding[k]);assert.throws(()=>deploymentAssertionPlan(f.report,f.snapshot),undefined,label);}
});
test('历史无派生来源的完整Skill计划继续兼容',async()=>{
 const {deploymentAssertionPlan}=await implementation(),f=centralPlanFixture();delete f.binding.resolved_source;delete f.report.implementation_source_set[0].resolved_source;
 const expected=digest(Object.fromEntries(derivedPlanKeys.map(k=>[k,f.report[k]])));assert.equal(digest(deploymentAssertionPlan(f.report,f.snapshot)),expected);
});

test('中央派生绑定不能删除整个source_set伪降格旧计划',async()=>{
 const {deploymentAssertionPlan}=await implementation(),f=centralPlanFixture();delete f.report.implementation_source_set;
 f.report.assertion_plan_sha256=digest(Object.fromEntries(derivedPlanKeys.filter(k=>k!=='implementation_source_set').map(k=>[k,f.report[k]])));
 assert.throws(()=>deploymentAssertionPlan(f.report,f.snapshot));
});

test('真实旧zenithjoy格式可无source_set但保留snapshot中央绑定，不改原计划',async()=>{
 const {deploymentAssertionPlan}=await implementation(),f=centralPlanFixture();delete f.snapshot.definitions.activities[0].payload.registration_protocol;delete f.report.implementation_source_set;
 const expected=digest(Object.fromEntries(derivedPlanKeys.filter(k=>k!=='implementation_source_set').map(k=>[k,f.report[k]])));
 assert.equal(digest(deploymentAssertionPlan(f.report,f.snapshot)),expected);assert.deepEqual(f.binding.resolved_source,realCentralBinding.resolved_source);
 for(const mutate of [b=>b.kind='code',b=>b.resolved_source.extra=true,b=>b.content_sha256='bad']){const copy=structuredClone(f);mutate(copy.snapshot.definitions.activities[0].payload.implementation_bindings[0]);assert.throws(()=>deploymentAssertionPlan(copy.report,copy.snapshot));}
});

async function isolatedBrain(t){
 const child=spawn(process.execPath,['--input-type=module','-e',`
  import{createServer}from'node:http';
  const sockets=new Set();let count=0,nextSocket=0,releaseReads=0;
  const releaseRoute = '/api/brain/releases/11111111-1111-4111-8111-111111111111';
  const invalidReleaseRoute = '/api/brain/releases/22222222-2222-4222-8222-222222222222';
  const server=createServer((req,res)=>{count++;if(req.url==='/conflict'){res.writeHead(409);res.end('fixture-private-response');return;}if(req.url.startsWith('/invalid')){res.end('fixture-private-response');return;}if(req.url.startsWith('/reset')){req.socket.destroy();return;}
   if (req.url === releaseRoute && (req.method === 'POST' || ++releaseReads < 3)) {
    req.socket.destroy();
    return;
   }
   if (req.url === invalidReleaseRoute) {
    res.writeHead(503);
    res.end();
    return;
   }
   if(req.url==='/warm'){const old=req.socket;setTimeout(()=>{if(!old.destroyed)old.resetAndDestroy();},50);}
   res.setHeader('Content-Type','application/json');res.end(JSON.stringify({connection:req.headers.connection,count,method:req.method,socket:req.socket.fixtureId}));});
  server.keepAliveTimeout=60000;server.on('connection',s=>{s.fixtureId=++nextSocket;sockets.add(s);s.on('close',()=>sockets.delete(s));});
  server.listen(0,'127.0.0.1',()=>process.send({port:server.address().port}));
 `],{stdio:['ignore','ignore','inherit','ipc']});
 t.after(()=>child.kill());
 const {port}=await new Promise((resolve,reject)=>{child.once('message',resolve);child.once('error',reject);child.once('exit',code=>reject(Error('HTTP fixture early exit '+code)));});
 return{base:`http://127.0.0.1:${port}`};
}
test('真实独立HTTP服务关闭旧idle连接且同步命令阻塞时，下一请求仍成功',async t=>{
 const {brainRequest}=await implementation(),server=await isolatedBrain(t),request=brainRequest(server.base,'fixture-token-not-for-output');
 const connections=[];
 // 独立server在每个warm响应后关idle；父同步阻塞期间不能消费close事件。
 // 有界多轮也覆盖Undici交替使用pool socket的行为，旧实现须真实GET失败。
 for(let round=0;round<6;round++){
  const first=await request('/warm');
  await new Promise(resolve=>setImmediate(resolve));
  execFileSync(process.execPath,['-e','Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,300)']);
  const next=await request('/api/brain/releases/fixture');connections.push(first,next);
  assert.notEqual(first.socket,next.socket,'不复用已关闭旧socket');
 }
 assert.ok(connections.every(row=>row.connection==='close'));assert.equal(connections.at(-1).count,12);
});
test('候选读取固定 release 时恢复两次真实连接中断', async t => {
 const {brainRequest} = await implementation();
 const server = await isolatedBrain(t);
 const request = brainRequest(server.base, 'fixture-token-not-for-output', {retryReleaseReads: true});
 const result = await request('/api/brain/releases/' + vid[0]);
 assert.equal(result.method, 'GET');
 assert.equal(result.count, 3);
});
test('重试范围仅含候选 release GET 的传输中断', async t => {
 const {brainRequest} = await implementation();
 const server = await isolatedBrain(t);
 const token = 'fixture-token-not-for-output';
 const request = brainRequest(server.base, token, {retryReleaseReads: true});
 const releasePath = '/api/brain/releases/' + vid[0];
 await assert.rejects(brainRequest(server.base, token)(releasePath), /Brain request failed GET/);
 await assert.rejects(request(releasePath, {evidence: 'a'}), /Brain request failed POST/);
 await assert.rejects(request('/reset'), /Brain request failed GET/);
 await assert.rejects(request('/api/brain/releases/' + vid[1]), /Brain HTTP 503/);
 assert.equal((await request('/count')).count, 5);
});
test('真实POST只发一次且要求关闭连接，不自动重试未知写入',async t=>{
 const {brainRequest}=await implementation(),server=await isolatedBrain(t),request=brainRequest(server.base,'fixture-token-not-for-output');
 const posted=await request('/observations',{evidence:'fixture-private-body'});
 assert.equal(posted.method,'POST');assert.equal(posted.connection,'close');assert.equal(posted.count,1);
 await assert.rejects(request('/reset?token=fixture-secret-query',{evidence:'fixture-private-body'}),error=>{
  assert.match(error.message,/Brain request failed POST \/reset/);assert.match(error.message,/code=[A-Z_]+/);
  assert.doesNotMatch(error.message,/fixture-token|fixture-secret-query|fixture-private-body|\?/);return true;
 });
 const after=await request('/count');assert.equal(after.count,3,'reset POST未发生自动重发');
});
test('transport诊断仅含方法/路径/白名单code，保持原30秒signal且不泄漏任意cause文本',async t=>{
 const {brainRequest}=await implementation(),original=globalThis.fetch,calls=[];
 t.after(()=>globalThis.fetch=original);
 globalThis.fetch=async(url,options)=>{calls.push({url,options});throw Object.assign(Error('fixture-secret-top'),{cause:{code:'ECONNRESET',message:'fixture-secret-cause'}});};
 const request=brainRequest('http://127.0.0.1:1','fixture-token-not-for-output');
 await assert.rejects(request('/release?token=fixture-secret-query'),error=>{
  assert.match(error.message,/Brain request failed GET \/release code=ECONNRESET/);assert.doesNotMatch(error.message,/fixture-secret|fixture-token|\?/);return true;
 });
 assert.equal(calls.length,1);assert.equal(calls[0].options.headers.Connection,'close');assert.equal(calls[0].options.redirect,'error');
 const signal=calls[0].options.signal;assert.equal(signal.aborted,false);assert.equal(signal.reason,undefined);
 globalThis.fetch=async()=>{throw Object.assign(Error('fixture-secret-top'),{cause:{code:'ECONNRESET\nfixture-secret-cause'}});};
 await assert.rejects(request('/release'),error=>{assert.match(error.message,/code=TRANSPORT_ERROR/);assert.doesNotMatch(error.message,/fixture-secret|\n/);return true;});
 assert.match(readFileSync(moduleUrl,'utf8'),/AbortSignal\.timeout\(30000\)/,'原30秒请求预算不变');
});

test('真实HTTP冲突保留状态且不重试，非法JSON诊断不泄漏响应内容',async t=>{
 const {brainRequest}=await implementation(),server=await isolatedBrain(t),request=brainRequest(server.base,'fixture-token-not-for-output');
 await assert.rejects(request('/conflict',{observation:'fixture-private-body'}),/Brain HTTP 409/);
 await assert.rejects(request('/invalid?token=fixture-private-query'),error=>{assert.match(error.message,/Brain response invalid GET \/invalid/);assert.doesNotMatch(error.message,/fixture-private|\?/);return true;});
 const after=await request('/count');assert.equal(after.count,3);
});

const candidateReleasePath = '/api/brain/releases';
const candidateAttempt = 'github:123:456:1';

function stagingReleaseRequest(target = 'mmv') {
 const environment = `staging:${sha}`;
 const reports = (target === 'mmv' ? ['zenithjoy', 'commander-generic'] : ['zenithjoy'])
  .map(scope => ({scope, source: {repo, head_revision: sha}}));
 return {
  release_key: `phone-adb-unified:${environment}:${sha}:${target}:123:${digest(reports)}`,
  environment, target, actor: 'phone-adb-deployer',
  ci_evidence: reports.map(report => ({report, evidence_ref: `https://github.com/${repo}/actions/runs/123`})),
 };
}

async function serveCandidateRelease(t, {firstStatus = 201, retryStatus = 200, truncateAgain = false, onFirstRequest} = {}) {
 const received = [], ledger = new Map();
 const server = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const bytes = Buffer.concat(chunks).toString();
  received.push({path: req.url, method: req.method, bytes});
  if (received.length === 1) onFirstRequest?.();
  const status = received.length === 1 ? firstStatus : retryStatus;
  if (status === 'reset') {
   req.socket.destroy();
   return;
  }
  if (status !== 200 && status !== 201) {
   res.writeHead(status).end();
   return;
  }
  const input = JSON.parse(bytes);
  const old = ledger.get(input.release_key);
  if (old && old.bytes !== bytes) {
   res.writeHead(409).end();
   return;
  }
  const row = old ?? {bytes, id: vid[0]};
  ledger.set(input.release_key, row);
  if (received.length === 1 || truncateAgain) {
   res.writeHead(status, {'Content-Type': 'application/json', 'Content-Length': '512'});
   res.write('{"release":');
   setTimeout(() => res.destroy(), 25);
   return;
  }
  res.writeHead(status, {'Content-Type': 'application/json'});
  res.end(JSON.stringify({release: {id: row.id, release_key: input.release_key}, created: false}));
 });
 await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', resolve);
 });
 t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
 return {base: `http://127.0.0.1:${server.address().port}`, received, ledger};
}

test('候选 release 在真实 HTTP 成功头后截断时，以同一请求取回唯一账本行', async t => {
 const {brainRequest} = await implementation();
 for (const firstStatus of [200, 201]) {
  await t.test(`HTTP ${firstStatus} ACK 截断`, async t => {
   const body = stagingReleaseRequest(firstStatus === 200 ? 'xian-m4' : 'mmv');
   const serialized = JSON.stringify(body);
   const server = await serveCandidateRelease(t, {
    firstStatus, onFirstRequest: () => { body.actor = 'changed-after-send'; },
   });
   const request = brainRequest(server.base, 'fixture-token', {
    candidateReleaseRecovery: {sha, attemptKey: candidateAttempt},
   });
   const result = await request(candidateReleasePath, body);
   assert.deepEqual(result, {release: {id: vid[0], release_key: body.release_key}, created: false});
   assert.deepEqual(server.received, Array.from({length: 2}, () => ({
    path: candidateReleasePath, method: 'POST', bytes: serialized,
   })));
   assert.equal(server.ledger.size, 1);
  });
 }
});

test('候选 release 无有效作用域、返回HTTP错误或只丢失连接时保持失败', async t => {
 const {brainRequest} = await implementation();
 const candidate = {sha, attemptKey: candidateAttempt};
 const cases = [
  ['无候选上下文', {noContext: true}],
  ['生产', {change: body => { body.environment = 'production'; }}],
  ['其它POST', {path: candidateReleasePath + '/observations'}],
  ['带额外查询条件的POST', {path: candidateReleasePath + '?unexpected=1'}],
  ['无key', {change: body => { delete body.release_key; }}],
  ['被替换的报告', {change: body => { body.ci_evidence[0].report.scope = 'changed'; }}],
  ['不同Pilot run', {context: {...candidate, attemptKey: 'github:999:456:1'}}],
  ['已接收的409', {firstStatus: 409, error: /Brain HTTP 409/}],
  ['已接收的400', {firstStatus: 400, error: /Brain HTTP 400/}],
  ['已接收的503', {firstStatus: 503, error: /Brain HTTP 503/}],
  ['未收到成功头', {firstStatus: 'reset', error: /Brain request failed POST/}],
 ];
 for (const [name, options] of cases) {
  await t.test(name, async t => {
   const server = await serveCandidateRelease(t, options);
   const body = stagingReleaseRequest();
   options.change?.(body);
   const request = brainRequest(server.base, 'fixture-token', {
    candidateReleaseRecovery: options.noContext ? undefined : options.context ?? candidate,
   });
   await assert.rejects(request(options.path ?? candidateReleasePath, body), options.error ?? /Brain response invalid POST/);
   assert.equal(server.received.length, 1);
  });
 }
});

test('候选 release 恢复最多一次，保留恢复请求的409及再次截断错误', async t => {
 const {brainRequest} = await implementation();
 for (const [name, options, error] of [
  ['409', {retryStatus: 409}, /Brain HTTP 409/],
  ['截断', {truncateAgain: true}, /Brain response invalid POST/],
  ['传输中断', {retryStatus: 'reset'}, /Brain request failed POST/],
 ]) {
  await t.test(name, async t => {
   const server = await serveCandidateRelease(t, options);
   const request = brainRequest(server.base, 'fixture-token', {
    candidateReleaseRecovery: {sha, attemptKey: candidateAttempt},
   });
   await assert.rejects(request(candidateReleasePath, stagingReleaseRequest()), error);
   assert.equal(server.received.length, 2);
   assert.equal(server.ledger.size, 1);
  });
 }
});

test('候选 release 的回执恢复与原请求共用期限', async t => {
 const {brainRequest} = await implementation();
 const server = await serveCandidateRelease(t);
 const timeout = AbortSignal.timeout;
 t.after(() => { AbortSignal.timeout = timeout; });
 AbortSignal.timeout = ms => {
  assert.equal(ms, 30000);
  return timeout(200);
 };
 const request = brainRequest(server.base, 'fixture-token', {
  candidateReleaseRecovery: {sha, attemptKey: candidateAttempt},
 });
 await assert.rejects(request(candidateReleasePath, stagingReleaseRequest()), /Brain response invalid POST/);
 assert.equal(server.received.length, 1);
 assert.equal(server.ledger.size, 1);
});

registerSkillSupportTests(centralPlanFixture);
registerAliasedSkillSupportTests(centralPlanFixture);
