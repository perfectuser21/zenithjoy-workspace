import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
const source=new URL('../public-domain-profile.mjs',import.meta.url);
test('public profile builder exists as a product entry rather than handwritten runtime configuration',async()=>{
 assert.ok(existsSync(source),'release/frozen public profile builder missing');
 const module=await import(source.href);assert.equal(typeof module.buildPublicDomainProfile,'function');
});
test('profile builder rejects missing original deployment and formal identities',async()=>{
 assert.ok(existsSync(source),'release/frozen public profile builder missing');
 const {buildPublicDomainProfile}=await import(source.href);
 assert.throws(()=>buildPublicDomainProfile({}),/PUBLIC_DOMAIN_PROFILE_/);
});

import {mkdtempSync,writeFileSync,mkdirSync,rmSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {digest} from '../runtime-definition.mjs';
import {candidateArchivePath} from '../runtime-release.mjs';
import {parse as parseYaml} from 'yaml';
import {installPreflightPg,preflightPgDeployment} from '../preflight-pg-dependencies.mjs';
const uuid=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const sha='a'.repeat(40);
const version=(id,payload,extra={})=>{const v={id:uuid(id),source_repo:'perfectuser21/zenithjoy-workspace',source_path:'product-map/contracts/test.yaml',source_commit:sha,payload,...extra};v.payload_sha256=digest({source:{repo:v.source_repo,path:v.source_path,commit:sha},payload});return v;};
async function fixture(){
 const root=realpathSync(mkdtempSync(join(tmpdir(),'public-profile-')));
 await installPreflightPg({runtimeRoot:root,sourceCommit:sha});
 const names={'leadgen-public-domain.mjs':'export const fixed=1;','public-domain-authority.mjs':'export const authority=1;','public-domain-pg.mjs':'export const pool=1;','skills/runner-commander/SKILL.md':'---\nversion: 1.1.0\n---\n固定Commander','plans/douyin_comment_scoring.steps.json':'{}'};
 for(const [name,text]of Object.entries(names)){mkdirSync(join(root,name,'..'),{recursive:true});writeFileSync(join(root,name),text,{mode:0o600});}
 const av=version(3,{activity_id:uuid(4),contract:{key:'scoring',version:'1.2.3',promise:'原评分政策',preconditions:['原评论已提交'],inputs:['Comment'],outputs:['Score'],postconditions:['原政策持久化读回'],failure:{empty_ok:[],retryable:[],fatal:['error'],needs_human:{cases:[]}},budget:{max_duration_s:90,heartbeat_s:10},runtime:{phase:'source',entry:'original.mjs'}},steps:[],implementation_bindings:[]},{activity_id:uuid(4)});
 const ref={reference_id:uuid(5),activity_id:uuid(4),activity_version_id:uuid(3),slot_key:'scoring',sequence_no:1};
 const resources={machine:'us-mac-m4',profile:'mmv-scoring',serial:'none',line:'yuesheng',account:'none'};
 const w=version(1,{key:'douyin_comment_scoring',workflow_id:uuid(2),activities:[ref],contract:{resources,input_schema:{type:'object'},recovery:{total_timeout_sec:90,cleanup_timeout_sec:20}}},{workflow_id:uuid(2)});
 const release={id:uuid(6),target:'mmv',environment:'staging:'+sha,payload:{components:[{kind:'repo',repo:'perfectuser21/zenithjoy-workspace',revision:sha}],workflows:[w],activities:[av]}};
 release.manifest_sha256=digest({target:release.target,environment:release.environment,payload:release.payload});
 const pg=preflightPgDeployment({runtimeRoot:root,sourceCommit:sha});
 const deployment={release_id:release.id,observation_id:uuid(7),source_commit:sha,target:'mmv',environment:release.environment,files:[...Object.entries(names).map(([deployed_path,text])=>({deployed_path,content_sha256:digest(text)})),{deployed_path:'preflight-pg-lock.json',content_sha256:digest(readFileSync(join(root,'preflight-pg-lock.json')))}],dependencies:{preflight_pg:pg}};
 const manifest=JSON.stringify(deployment);writeFileSync(join(root,'deployment-manifest.json'),manifest,{mode:0o600});
 const frozen={release,deployment,workflow_version:w,activities:[{reference:ref,version:av}],files:{'runtime/deployment-manifest.json':digest(manifest)}};frozen.snapshot_sha256=digest(frozen);
 return {sourceRoot:root,frozen,observation:{id:uuid(7),release_id:release.id,payload:{environment:release.environment,target:'mmv',components:release.payload.components}},gate:{deployed:true,actual_matches:true,current_observation_id:uuid(7),gaps:[]},resources,company:{company_id:uuid(8),tenant_id:uuid(9),version:26,policy_id:'original-v26'},profileId:'cloud-103',commander:{kind:'openclaw',skill:{entry:'skills/runner-commander/SKILL.md',version:'1.1.0'},timeout_s:30},env:{P:'mmv-scoring',SERIAL:'none',LEADGEN_LINE:'yuesheng',LEADGEN_SOURCE_RUN:'upstream102',WFR_TAG:'current103',LEADGEN_LIMIT:'1'}};
}
test('assembles formal source identity and original budgets with offline verified fourteen-package PG closure',async()=>{
 const {buildPublicDomainProfile}=await import(source.href),input=await fixture();
 try{
  const before=digest(input.frozen),out=buildPublicDomainProfile(input),p=out.profile;
  assert.equal(digest(input.frozen),before);assert.equal(out.profile_sha256,digest(p));
  assert.equal(p.metadata.scoring.identity.reference_id,uuid(5));assert.equal(p.metadata.scoring.identity.activity_definition_version_id,uuid(3));
  assert.equal(p.preconditions.scoring.acceptance.ref,p.metadata.scoring.questions.A2.ref);assert.equal(p.validators.scoring.acceptance.ref,p.metadata.scoring.questions.A4.ref);
  assert.deepEqual(p.contract.activities[0].budget,{max_duration_s:90,heartbeat_s:10});
  assert.equal(p.domain_adapter.budget.max_duration_s,70);assert.equal(p.domain_adapter.budget.cleanup_grace_s,20);
  assert.equal(p.cleanup_required,false);assert.deepEqual(p.resources,[]);
  assert.equal(out.definition.release_id,uuid(6));assert.equal(out.definition.workflow_definition_version_id,uuid(1));assert.equal(out.route.machine_id,'us-mac-m4');assert.deepEqual(out.brain_profiles,{profiles:{'cloud-103':{machine_id:'us-mac-m4',profile_sha256:out.profile_sha256}}});
  const noPolicy=structuredClone(input);delete noPolicy.frozen.workflow_version.payload.contract.recovery;const w=noPolicy.frozen.workflow_version;w.payload_sha256=digest({source:{repo:w.source_repo,path:w.source_path,commit:w.source_commit},payload:w.payload});noPolicy.frozen.release.payload.workflows=[w];const r=noPolicy.frozen.release;r.manifest_sha256=digest({target:r.target,environment:r.environment,payload:r.payload});delete noPolicy.frozen.snapshot_sha256;noPolicy.frozen.snapshot_sha256=digest(noPolicy.frozen);const b=buildPublicDomainProfile(noPolicy).profile.domain_adapter.budget;assert.ok(b.max_duration_s+b.cleanup_grace_s<=90,'no source budget can be enlarged to reserve close time');
  assert.equal(Object.values(p.files).every(v=>/^[a-f0-9]{64}$/.test(v)),true);assert.ok(Object.keys(p.files).some(k=>k.includes('_dependencies/preflight-pg/node_modules/pg/')));
  const cases=[x=>x.gate.current_observation_id=uuid(999),x=>x.observation.payload.components=[],x=>x.company.version=0,x=>x.commander.skill.version='9.9.9'];
  for(const change of cases){const x=structuredClone(input);change(x);assert.throws(()=>buildPublicDomainProfile(x),/PUBLIC_DOMAIN_PROFILE_/);}
  const tampered=structuredClone(input);tampered.frozen.activities[0].version.payload.contract.budget.max_duration_s=3601;delete tampered.frozen.snapshot_sha256;tampered.frozen.snapshot_sha256=digest(tampered.frozen);
  assert.throws(()=>buildPublicDomainProfile(tampered),/PUBLIC_DOMAIN_PROFILE_/);
  writeFileSync(join(input.sourceRoot,'_dependencies/preflight-pg/node_modules/pg/package.json'),'{}',{mode:0o600});
  assert.throws(()=>buildPublicDomainProfile(input),/PREFLIGHT_PG_/);
 }finally{rmSync(input.sourceRoot,{recursive:true,force:true});}
});


import {parseActivityContract} from '../common-runner/activity-contract.js';
// Shapes independently read from the real 1255614a release; fixture identities
// remain deterministic test identities and never stand in for a real ACK.
const original125Shapes={
 douyin_video_discovery:[['preflight','setup',300,60],['collect_videos','source',2400,60],['cleanup','finalize',120,30]],
 douyin_video_processing:[['preflight','setup',300,60],['dedup','batch_end',600,60],['qualification','per_item',1800,60],['collection','per_item',7200,300],['cleanup','finalize',120,30]],
 douyin_comment_scoring:[['scoring','batch_end',1800,120],['mark_leads','batch_end',1800,120]],
};
function sign(v){v.payload_sha256=digest({source:{repo:v.source_repo,path:v.source_path,commit:v.source_commit},payload:v.payload});}
function reseal(x){
 const f=x.frozen,r=f.release;r.manifest_sha256=digest({target:r.target,environment:r.environment,payload:r.payload});
 const raw=JSON.stringify(f.deployment);writeFileSync(join(x.sourceRoot,'deployment-manifest.json'),raw,{mode:0o600});f.files['runtime/deployment-manifest.json']=digest(raw);
 delete f.snapshot_sha256;f.snapshot_sha256=digest(f);
}
function originalShape(x,flow,shape=original125Shapes[flow]){
 const f=x.frozen,w=f.workflow_version,prototype=structuredClone(f.activities[0].version);
 w.payload.key=flow;delete w.payload.contract.recovery;
 f.activities=shape.map(([key,phase,max_duration_s,heartbeat_s],i)=>{
  const av=structuredClone(prototype);av.id=uuid(100+i);av.activity_id=uuid(200+i);av.payload.activity_id=av.activity_id;
  const c=av.payload.contract;c.key=key;c.order=i+1;c.budget={max_duration_s,heartbeat_s};
  c.runtime={phase,entry:'leadgen-activity.sh',args:'WORKFLOW_KEY ACTIVITY_KEY PROFILE SERIAL LINE RUN_TAG'};sign(av);
  const reference={reference_id:uuid(300+i),activity_id:av.activity_id,activity_version_id:av.id,slot_key:key,sequence_no:i+1};
  return {reference,version:av};
 });
 w.payload.activities=f.activities.map(a=>a.reference);sign(w);f.release.payload.workflows=[w];f.release.payload.activities=f.activities.map(a=>a.version);
 const step='plans/'+flow+'.steps.json';writeFileSync(join(x.sourceRoot,step),'{}',{mode:0o600});
 if(!f.deployment.files.some(row=>row.deployed_path===step))f.deployment.files.push({deployed_path:step,content_sha256:digest('{}')});
 if(flow!=='douyin_comment_scoring'){
  x.resources={machine:'us-mac-m4',profile:'cloud-phone-test',serial:'47.100.213.173:10001',line:'yuesheng',account:'77980009922'};
  const registry=join(x.sourceRoot,'profiles.tsv');writeFileSync(registry,'profile\tserial\tmodel\twidth\theight\tenabled\ncloud-phone-test\t47.100.213.173:10001\tFixture\t720\t1280\ttrue\n',{mode:0o600});x.env.DOUYIN_PHONE_REGISTRY=registry;
 }
 reseal(x);return x;
}
for(const [flow,total,work,cleanupGrace]of [['douyin_video_discovery',2880,2400,480],['douyin_video_processing',2880,2400,480]])test('frozen '+flow+' keeps the work budget and applies its own cleanup window',async()=>{
 const load=key=>parseYaml(readFileSync(new URL('../../../product-map/contracts/'+key+'.yaml',import.meta.url),'utf8'));
 const owner=load('douyin_video_processing'),declaration=load(flow),preflight=owner.activities.find(a=>a.key==='preflight'),cleanup=owner.activities.find(a=>a.key==='cleanup');
 assert.equal(preflight.budget.max_duration_s * 1000,declaration.runtime.timeout_ms);assert.equal(cleanup.budget.max_duration_s,480);
 assert.deepEqual(declaration.recovery,{total_timeout_sec:total,cleanup_timeout_sec:cleanupGrace});
 const x=originalShape(await fixture(),flow);
 try{
  for(const a of x.frozen.activities){const actual=declaration.activities.find(c=>c.key===a.reference.slot_key)||owner.activities.find(c=>c.key===a.reference.slot_key);a.version.payload.contract.budget=structuredClone(actual.budget);a.version.payload.contract.version=actual.version;sign(a.version);}
  x.frozen.workflow_version.payload.contract.recovery=structuredClone(declaration.recovery);sign(x.frozen.workflow_version);x.frozen.release.payload.workflows=[x.frozen.workflow_version];x.frozen.release.payload.activities=x.frozen.activities.map(a=>a.version);reseal(x);
  const before=digest(x.frozen),p=(await import(source.href)).buildPublicDomainProfile(x).profile;
  assert.equal(digest(x.frozen),before);assert.deepEqual(p.domain_adapter.budget,{max_duration_s:work,cleanup_grace_s:cleanupGrace});assert.equal(p.domain_adapter.budget.max_duration_s+p.domain_adapter.budget.cleanup_grace_s,total);
  assert.equal(p.contract.activities.find(a=>a.key==='preflight').budget.max_duration_s * 1000,declaration.runtime.timeout_ms);assert.equal(p.contract.activities.find(a=>a.key==='cleanup').budget.max_duration_s,480);
  assert.equal(p.contract.activities.find(a=>a.key===(flow==='douyin_video_discovery'?'collect_videos':'collection')).budget.max_duration_s * 1000,declaration.runtime.timeout_ms);
 }finally{rmSync(x.sourceRoot,{recursive:true,force:true});}
});
for(const flow of Object.keys(original125Shapes))test('real '+flow+' AV shapes compile through the public contract parser without inventing foreach bindings',async()=>{
 const {buildPublicDomainProfile}=await import(source.href),x=originalShape(await fixture(),flow);
 try{
  const original=structuredClone(x.frozen.activities),p=buildPublicDomainProfile(x).profile;
  const parsed=parseActivityContract(p.contract);
  assert.equal(parsed.activities.length,original.length);
  for(let i=0;i<original.length;i++){
   const sourceContract=original[i].version.payload.contract,a=parsed.activities[i];
   assert.equal(a.runtime.protocol,'json-stdio-v1');
   assert.equal(a.runtime.phase,sourceContract.runtime.phase==='finalize'?'finalize':'source');
   assert.equal(a.runtime.per_item,undefined,'whole-batch native handlers own their original iteration');
   assert.deepEqual(a.budget,sourceContract.budget,'including collection 7200s must not be silently cut');
   assert.deepEqual(p.domain_adapter.config.snapshot.activities[i],original[i],'original AV and declared business contract remain immutable');
  }
  const b=p.domain_adapter.budget,total=original.reduce((n,a)=>n+a.version.payload.contract.budget.max_duration_s,0);
  assert.ok(b.max_duration_s+b.cleanup_grace_s<=total);
  if(flow==='douyin_comment_scoring'){assert.deepEqual(b,{max_duration_s:3570,cleanup_grace_s:30});assert.equal(p.cleanup_required,false);assert.equal(p.contract.activities.some(a=>a.runtime.phase==='finalize'),false);}
 }finally{rmSync(x.sourceRoot,{recursive:true,force:true});}
});
test('workflow total timeout includes reserved cleanup rather than adding cleanup to the total',async()=>{
 const {buildPublicDomainProfile}=await import(source.href),x=await fixture();
 try{const p=buildPublicDomainProfile(x).profile,b=p.domain_adapter.budget;
  assert.ok(b.max_duration_s+b.cleanup_grace_s<=90,'source recovery total is 90s including the original 20s cleanup reserve');
  assert.equal(b.cleanup_grace_s,20);assert.equal(b.max_duration_s,70);
 }finally{rmSync(x.sourceRoot,{recursive:true,force:true});}
});

test('all Activity recorder metadata carries the exact source inventory digest declared in the internal run binding',async()=>{
 const {buildPublicDomainProfile}=await import(source.href),x=originalShape(await fixture(),'douyin_video_processing');
 try{
  const out=buildPublicDomainProfile(x),expected=digest(out.profile.files);
  assert.equal(out.definition.runtime_snapshot_sha256,expected);
  for(const [key,m]of Object.entries(out.profile.metadata))assert.equal(m.runtime_snapshot_sha256,expected,key+' must satisfy the original Brain span provenance binding');
 }finally{rmSync(x.sourceRoot,{recursive:true,force:true});}
});

test('workflow cleanup scope shares the original cleanup Activity A4 acceptance instead of overwriting its validator',async()=>{
 const {buildPublicDomainProfile}=await import(source.href),x=originalShape(await fixture(),'douyin_video_discovery');
 try{
  const p=buildPublicDomainProfile(x).profile;
  assert.equal(p.validators.cleanup.acceptance.ref,p.metadata.cleanup.questions.A4.ref,'validateActivity and validateWorkflow use this same cleanup key');
 }finally{rmSync(x.sourceRoot,{recursive:true,force:true});}
});

for(const flow of ['douyin_video_discovery','douyin_video_processing'])test(flow+' public profile freezes real registry bytes/model/dimensions for shared Code preflight',async()=>{
 const {buildPublicDomainProfile}=await import(source.href),x=originalShape(await fixture(),flow);
 try{
  const p=buildPublicDomainProfile(x).profile,fixed=p.domain_adapter.config.snapshot.preflight_profile;
  assert.deepEqual(fixed,{schema_version:1,path:x.env.DOUYIN_PHONE_REGISTRY,sha256:digest(readFileSync(x.env.DOUYIN_PHONE_REGISTRY)),profile:x.resources.profile,serial:x.resources.serial,model:'Fixture',width:720,height:1280,enabled:true});
  writeFileSync(x.env.DOUYIN_PHONE_REGISTRY,'profile\tserial\tmodel\twidth\theight\tenabled\ncloud-phone-test\tOTHER\tFixture\t720\t1280\ttrue\n');
  assert.throws(()=>buildPublicDomainProfile(x),/PREFLIGHT_PROFILE_INVALID/);
 }finally{rmSync(x.sourceRoot,{recursive:true,force:true});}
});

for(const flow of ['douyin_video_discovery','douyin_video_processing'])test(flow+' derives whole-run ADB environment from frozen declared instance instead of stale assembly env',async()=>{
 const {buildPublicDomainProfile}=await import(source.href),{freezePublicPreflightRoute}=await import('../public-preflight-route.mjs'),x=originalShape(await fixture(),flow);
 try{
  const policy={schema_version:2,instance_id:'mmv-cloud-epoch2',host_id:'mmv',transport:'tcp',endpoint:'tcp:127.0.0.1:5042',forbidden_ports:[],adb_bin:'/fixed/adb',adb_realpath:'/fixed/adb',adb_sha256:'a'.repeat(64)},privatePath=join(x.sourceRoot,'epoch2.json');
  writeFileSync(privatePath,JSON.stringify(policy),{mode:0o600});mkdirSync(join(x.sourceRoot,'config'),{recursive:true});const relative='config/adb-host-instances.json';
  const raw=JSON.stringify({schema_version:1,instances:[{instance_id:policy.instance_id,kind:'managed',policy_path:privatePath,policy,coexists_with:['legacy']}]});writeFileSync(join(x.sourceRoot,relative),raw);
  x.frozen.deployment.files.push({path:'services/phone-adb-controller/'+relative,deployed_path:relative,content_sha256:digest(raw)});
  const scope={target:'mmv',profile:x.resources.profile,serial:x.resources.serial,expected_account:x.resources.account,policy};scope.policy_binding=freezePublicPreflightRoute({root:x.sourceRoot,files:{[relative]:digest(raw)},scope});
  x.frozen[flow==='douyin_video_discovery'?'discovery_phone_scope':'collection_phone_scope']=scope;Object.assign(x.env,{DOUYIN_ADB_PORT:'5041',ADB_SERVER_SOCKET:'tcp:127.0.0.1:5041',ZJ_ADB_HOST_CONFIG:'/request-must-not-select-policy'});reseal(x);
  const p=buildPublicDomainProfile(x).profile,cfg=p.domain_adapter.config;
  assert.equal(cfg.env.DOUYIN_ADB_PORT,'5042');assert.equal(cfg.env.ADB_SERVER_SOCKET,policy.endpoint);assert.equal(cfg.env.ZJ_ADB_HOST_CONFIG,undefined);
  assert.deepEqual(cfg.snapshot.public_preflight_route,scope.policy_binding);assert.deepEqual(cfg.snapshot[flow==='douyin_video_discovery'?'discovery_phone_scope':'collection_phone_scope'].policy,policy);assert.equal(x.env.DOUYIN_ADB_PORT,'5041','builder does not mutate caller assembly input');
 }finally{rmSync(x.sourceRoot,{recursive:true,force:true});}
});

// Only source packaging is exercised: synthetic definition IDs issue no grant,
// epoch record, ACK or device operation. Every E dependency is real fixed Git bytes.
test('official builder and public snapshot preserve the real epoch closure in per-run runtime',async()=>{
 const {reviewSource}=await import('../device-epoch-fence-review.mjs');
 const {preparePublicDomainSnapshot}=await import('../public-domain-snapshot.mjs');
 const {pathToFileURL}=await import('node:url');
 const actual=reviewSource(),input=await fixture();
 try{
  rmSync(join(input.sourceRoot,'_dependencies'),{recursive:true,force:true});
  await installPreflightPg({runtimeRoot:input.sourceRoot,sourceCommit:actual.commit});
  const names=new Set([...input.frozen.deployment.files.map(r=>r.deployed_path),...Object.keys(actual.files).map(p=>p.slice('services/phone-adb-controller/'.length))]);
  for(const name of names){const path=new URL('../'+name,import.meta.url);if(!existsSync(path))continue;mkdirSync(join(input.sourceRoot,name,'..'),{recursive:true});writeFileSync(join(input.sourceRoot,name),readFileSync(path),{mode:0o600});}
  const f=input.frozen;for(const v of [f.workflow_version,...f.activities.map(a=>a.version)]){v.source_commit=actual.commit;v.payload_sha256=digest({source:{repo:v.source_repo,path:v.source_path,commit:actual.commit},payload:v.payload});}
  f.release.environment='staging:'+actual.commit;f.release.payload.components[0].revision=actual.commit;
  Object.assign(f.deployment,{source_repo:'perfectuser21/zenithjoy-workspace',source_commit:actual.commit,environment:f.release.environment,files:[...names].map(name=>({path:'services/phone-adb-controller/'+name,deployed_path:name,content_sha256:digest(readFileSync(join(input.sourceRoot,name)))})),dependencies:{preflight_pg:preflightPgDeployment({runtimeRoot:input.sourceRoot,sourceCommit:actual.commit})}});
  input.observation.payload.environment=f.release.environment;input.observation.payload.components=f.release.payload.components;reseal(input);
  const {profile}= (await import('../public-domain-profile.mjs')).buildPublicDomainProfile(input);
  const identity={run_id:uuid(900),task_id:uuid(901),machine_id:'us-mac-m4',profile_sha256:digest(profile),input:{upstream:{run_id:uuid(902),task_id:uuid(903),run_directory:'/fixture/upstream',profile_sha256:'b'.repeat(64)}},run_binding:{workflow_id:f.workflow_version.payload.workflow_id,workflow_definition_version_id:f.workflow_version.id,activities:Object.fromEntries(f.activities.map(a=>[a.reference.slot_key,{reference_id:a.reference.reference_id,activity_id:a.reference.activity_id,activity_definition_version_id:a.version.id}]))}};
  const prepared=preparePublicDomainSnapshot({identity,profile,runDirectory:join(input.sourceRoot,'isolated-run'),deadline_ms:Date.now()+70000,cleanup_deadline_ms:Date.now()+90000});
  const loaded=await import(pathToFileURL(join(prepared.runtime,'device-epoch-fence-review.mjs')));
  const proof=loaded.reviewSource({runtimeRoot:prepared.runtime,repositoryRoot:'/no-git'});
  assert.equal(proof.commit,actual.commit);assert.deepEqual(proof.files,actual.files);
  const mf=JSON.parse(readFileSync(join(prepared.runtime,'deployment-manifest.json')));
  for(const [name,hash] of Object.entries(actual.files)){const row=mf.files.find(r=>r.path===name);assert.ok(row,name);assert.equal(row.content_sha256,hash);assert.equal(digest(readFileSync(join(prepared.runtime,row.deployed_path))),hash);}
 }finally{rmSync(input.sourceRoot,{recursive:true,force:true});}
});

for(const [phone,serial,account] of [['xiaolongxia','ANGYVB4311010223','90915521618'],['yueshengyun-work','e6c7ef34','37358506855']])test('formal xian-mac-m4 builder preserves released USB scope '+phone,async()=>{
 const {buildPublicDomainProfile}=await import(source.href),x=originalShape(await fixture(),'douyin_video_discovery');
 try{
  const relative='config/collection-phone-hosts.json',raw=readFileSync(new URL('../'+relative,import.meta.url)),row=JSON.parse(raw).hosts.find(h=>h.profile===phone);
  mkdirSync(join(x.sourceRoot,'config'),{recursive:true});writeFileSync(join(x.sourceRoot,relative),raw,{mode:0o600});
  x.frozen.deployment.files.push({deployed_path:relative,content_sha256:digest(raw)});
  x.resources={machine:'xian-mac-m4',profile:phone,serial,line:'yuesheng',account};
  x.frozen.deployment.target=x.frozen.release.target=x.observation.payload.target='xian-m4';
  x.frozen.discovery_phone_scope=structuredClone(row);
  writeFileSync(x.env.DOUYIN_PHONE_REGISTRY,'profile\tserial\tmodel\twidth\theight\tenabled\n'+phone+'\t'+serial+'\tFixture\t720\t1280\ttrue\n');reseal(x);
  const {profile}=buildPublicDomainProfile(x),cfg=profile.domain_adapter.config;
  assert.equal(cfg.resources.machine,'xian-mac-m4');assert.equal(cfg.env.DOUYIN_ADB_PORT,'5037');assert.equal(cfg.env.ADB_SERVER_SOCKET,row.policy.endpoint);assert.equal(cfg.env.LEADGEN_MMV_DEVICE_RUNTIME,undefined);
  const {preparePublicDomainSnapshot}=await import('../public-domain-snapshot.mjs'),f=x.frozen;
  const identity={run_id:uuid(920),task_id:uuid(921),machine_id:'xian-mac-m4',profile_sha256:digest(profile),input:{},run_binding:{workflow_id:f.workflow_version.payload.workflow_id,workflow_definition_version_id:f.workflow_version.id,activities:Object.fromEntries(f.activities.map(a=>[a.reference.slot_key,{reference_id:a.reference.reference_id,activity_id:a.reference.activity_id,activity_definition_version_id:a.version.id}]))}};
  Object.assign(cfg.env,{P:phone,SERIAL:serial});identity.profile_sha256=digest(profile);
  const prepared=preparePublicDomainSnapshot({identity,profile,runDirectory:join(x.sourceRoot,'usb-run'),deadline_ms:Date.now()+70000,cleanup_deadline_ms:Date.now()+90000});assert.equal(prepared.env.WFR_HOSTKEY,'xian-m4');assert.equal(prepared.env.DOUYIN_ADB_PORT,'5037');assert.equal(prepared.snapshot.discovery_phone_scope.expected_account,account);
  for(const change of [y=>y.resources.account='borrowed',y=>y.frozen.discovery_phone_scope.policy.endpoint='tcp:127.0.0.1:5041',y=>y.resources.machine='us-mac-m4']){const y=structuredClone(x);change(y);reseal(y);assert.throws(()=>buildPublicDomainProfile(y),/PUBLIC_DOMAIN_PROFILE_/);}
 }finally{rmSync(x.sourceRoot,{recursive:true,force:true});}
});

test('104 standalone profile requires an explicitly registered USB sender identity',async()=>{
 const {buildStandaloneSkillProfile}=await import(source.href),flow='douyin_lead_outreach';
 const x=originalShape(await fixture(),flow,[
  ['preflight','setup',300,60],['send_dm','source',1500,60],['write_back','batch_end',1500,60],['cleanup','finalize',120,30],
 ]);
 try{
  const f=x.frozen,relative='config/collection-phone-hosts.json';
  const {hosts}=JSON.parse(readFileSync(new URL('../'+relative,import.meta.url)));
  const row=structuredClone(hosts.find(h=>h.target==='xian-m4'&&h.profile==='yueshengyun-work'));
  x.resources={machine:'xian-mac-m4',profile:row.profile,serial:row.serial,line:'yuesheng',account:row.expected_account};
  f.deployment.target=f.release.target=x.observation.payload.target='xian-m4';
  const entry='standalone-skill-runtime.mjs',content='export const startStandaloneSkillRuntime=()=>{};';
  writeFileSync(join(x.sourceRoot,entry),content,{mode:0o600});
  f.deployment.files.push({deployed_path:entry,content_sha256:digest(content)});
  writeFileSync(x.env.DOUYIN_PHONE_REGISTRY,'profile\tserial\tmodel\twidth\theight\tenabled\n'+row.profile+'\t'+row.serial+'\tFixture\t720\t1280\ttrue\n');
  mkdirSync(join(x.sourceRoot,'config'),{recursive:true});
  const register=workflows=>{
   const raw=JSON.stringify({version:1,hosts:[{...row,workflow_keys:workflows}]});
   writeFileSync(join(x.sourceRoot,relative),raw,{mode:0o600});
   f.deployment.files=f.deployment.files.filter(file=>file.deployed_path!==relative);
   f.deployment.files.push({deployed_path:relative,content_sha256:digest(raw)});
   f.outreach_phone_scope={...structuredClone(row),workflow_keys:[...workflows]};
   reseal(x);
  };
  x.standaloneSkill={name:'douyin-leadgen-direct',path:'skill/douyin-leadgen-direct/SKILL.md',sha256:'b'.repeat(64),source_commit:'c'.repeat(40),version:'0.1.0'};
  delete x.commander;
  register(row.workflow_keys);
  const {profile}=buildStandaloneSkillProfile(x),cfg=profile.domain_adapter.config;
  assert.equal(cfg.resources.machine,'xian-mac-m4');
  assert.equal(cfg.snapshot.outreach_phone_scope.policy.transport,'usb');
  assert.equal(cfg.env.ADB_SERVER_SOCKET,'tcp:127.0.0.1:5037');
  assert.throws(()=>buildStandaloneSkillProfile({...x,resources:{...x.resources,account:'borrowed'}}),/PHONE_RESOURCE/);
  f.outreach_phone_scope.evidence_root='/tmp/unregistered-outreach';reseal(x);
  assert.throws(()=>buildStandaloneSkillProfile(x),/PHONE_RESOURCE/);
  register(['douyin_video_processing']);
  assert.throws(()=>buildStandaloneSkillProfile(x),/PHONE_RESOURCE/);
 }finally{rmSync(x.sourceRoot,{recursive:true,force:true});}
});

test('103 public preparation consumes committed queue without a parent run',async()=>{
 const {buildPublicDomainProfile}=await import(source.href),{preparePublicDomainSnapshot}=await import('../public-domain-snapshot.mjs'),x=await fixture();
 try{
  delete x.env.LEADGEN_SOURCE_RUN;const {profile}=buildPublicDomainProfile(x),f=x.frozen;
  const identity={run_id:uuid(910),task_id:uuid(911),machine_id:'us-mac-m4',profile_sha256:digest(profile),input:{},run_binding:{workflow_id:f.workflow_version.payload.workflow_id,workflow_definition_version_id:f.workflow_version.id,activities:Object.fromEntries(f.activities.map(a=>[a.reference.slot_key,{reference_id:a.reference.reference_id,activity_id:a.reference.activity_id,activity_definition_version_id:a.version.id}]))}};
  const args={identity,profile,runDirectory:join(x.sourceRoot,'queue-run'),deadline_ms:Date.now()+70000,cleanup_deadline_ms:Date.now()+90000};
  const result=preparePublicDomainSnapshot(args);assert.equal(result.env.LEADGEN_SOURCE_RUN,undefined);assert.equal(result.snapshot.public_domain.upstream,undefined);
  identity.input={source_run:'partial102'};assert.throws(()=>preparePublicDomainSnapshot({...args,runDirectory:join(x.sourceRoot,'bad-run')}),/PUBLIC_DOMAIN_UPSTREAM/);
 }finally{rmSync(x.sourceRoot,{recursive:true,force:true});}
});

test('agent-first public metadata binds a verified business Skill and rejects an unverified or code-only method',async()=>{
 const {buildPublicDomainProfile}=await import(source.href),x=await fixture();
 try{
  const path='skills/douyin-leadgen-activity-103-scoring/SKILL.md',text='---\nname: douyin-leadgen-activity-103-scoring\nmetadata:\n  version: 0.12.0\n  primary_execution: agent-v1\n  execution_transport: raw-model-v1\n  primary_hosts: [official-child-v1]\n---\n原评分政策';
  mkdirSync(join(x.sourceRoot,path,'..'),{recursive:true});writeFileSync(join(x.sourceRoot,path),text,{mode:0o600});
  const f=x.frozen,a=f.activities[0],b={kind:'skill',status:'verified',repo:'perfectuser21/zenithjoy-workspace',revision:sha,path:'services/phone-adb-controller/'+path,name:'douyin-leadgen-activity-103-scoring',version:'0.12.0',content_sha256:digest(text)};
  a.version.payload.implementation_bindings=[b];sign(a.version);a.implementations=[{...b,execution_verification:'verified_local',actual_content_sha256:digest(text),execution_path:'runtime/'+path}];
  f.execution_mode='agent';f.execution_transport='raw-model-v1';f.max_turns=12;f.deployment.files.push({deployed_path:path,content_sha256:digest(text)});reseal(x);
  const p=buildPublicDomainProfile(x).profile;
  const offline=structuredClone(x);delete offline.frozen.execution_mode;delete offline.frozen.execution_transport;delete offline.frozen.max_turns;delete offline.frozen.snapshot_sha256;offline.frozen.snapshot_sha256=digest(offline.frozen);
  const planned=buildPublicDomainProfile({...offline,primaryHost:'official-child-v1'}).profile;assert.equal(planned.metadata.scoring.executor_kind,'agent');assert.equal(planned.domain_adapter.config.primary_host,'official-child-v1');assert.equal(planned.domain_adapter.config.snapshot.execution_mode,'agent');assert.equal(planned.domain_adapter.config.snapshot.agent_input,undefined);
  assert.equal(p.metadata.scoring.executor_kind,'agent');assert.deepEqual(p.metadata.scoring.skill,{entry:path,version:'0.12.0'});
  assert.equal(p.metadata.scoring.implementation.kind,'agent');assert.equal(p.domain_adapter.config.execution_mode,'agent');
  const bad=structuredClone(x);bad.frozen.activities[0].implementations[0].execution_verification='unknown';delete bad.frozen.snapshot_sha256;bad.frozen.snapshot_sha256=digest(bad.frozen);
  assert.throws(()=>buildPublicDomainProfile(bad),/SKILL/);
  const revision='c'.repeat(40),archiveText='# Archived host evidence\n',archiveDigest=digest(archiveText),archivePath=candidateArchivePath(revision,b.path);
  const archive={...b,revision,purpose:'foundation_host',content_sha256:archiveDigest};
  mkdirSync(join(x.sourceRoot,archivePath,'..'),{recursive:true});writeFileSync(join(x.sourceRoot,archivePath),archiveText,{mode:0o600});
  f.deployment.files.push({path:b.path,deployed_path:archivePath,source_revision:revision,content_sha256:archiveDigest});
  f.release.payload.components.push({kind:'skill',repo:b.repo,path:b.path,revision,digest:`sha256:${archiveDigest}`});
  a.version.payload.implementation_bindings.push(archive);sign(a.version);
  const implementation={...archive,execution_verification:'verified_local',actual_content_sha256:archiveDigest,execution_path:`runtime/${archivePath}`};
  a.implementations.push(implementation);reseal(x);
  const withArchive=buildPublicDomainProfile(x).profile;
  assert.deepEqual(withArchive.metadata.scoring.skill,p.metadata.scoring.skill);
  assert.equal(withArchive.files[archivePath],archiveDigest);
  delete archive.purpose;delete implementation.purpose;sign(a.version);reseal(x);
  assert.throws(()=>buildPublicDomainProfile(x),/SKILL_BINDING/);
 }finally{rmSync(x.sourceRoot,{recursive:true,force:true});}
});

function standaloneInput(x){
 const entry='standalone-skill-runtime.mjs',text='export const startStandaloneSkillRuntime=()=>{throw Error("not executed in compiler");};';
 writeFileSync(join(x.sourceRoot,entry),text,{mode:0o600});x.frozen.deployment.files.push({deployed_path:entry,content_sha256:digest(text)});reseal(x);delete x.commander;
 x.standaloneSkill={name:'douyin-leadgen-direct',version:'0.1.0',source_commit:'b'.repeat(40),path:'skill/SKILL.md',sha256:digest('new standalone Skill')};return x;
}
test('independent Skill compiler fixes the Codex tool host without Commander or old Skill host declarations',async()=>{
 const {buildStandaloneSkillProfile}=await import(source.href),x=standaloneInput(await fixture());
 try{
  const frozenDigest=digest(x.frozen),out=buildStandaloneSkillProfile(x),p=out.profile,cfg=p.domain_adapter.config;
  assert.equal(digest(x.frozen),frozenDigest);assert.equal(out.profile_sha256,digest(p));assert.equal(out.route.profile_sha256,digest(p));
  assert.equal(Object.hasOwn(p,'commander'),false);assert.equal(p.domain_adapter.protocol,'codex-skill-tools/v1');assert.equal(p.domain_adapter.entry,'standalone-skill-runtime.mjs');assert.equal(p.domain_adapter.export_name,'startStandaloneSkillRuntime');
  assert.equal(cfg.primary_host,'codex-exec-v1');assert.equal(cfg.snapshot.primary_host,'codex-exec-v1');assert.equal(cfg.execution_mode,'agent');
  assert.equal(cfg.snapshot.execution_transport,undefined);assert.equal(cfg.snapshot.max_turns,undefined);
  assert.deepEqual(p.metadata.scoring.skill,{...x.standaloneSkill,entry:x.standaloneSkill.path});
  assert.equal(p.metadata.scoring.implementation.entry,'standalone-skill-runtime.mjs');assert.equal(p.metadata.scoring.implementation.method_origin,'standalone-skill');
  assert.deepEqual(p.metadata.scoring.input_evidence.implementation_bindings,x.frozen.activities[0].version.payload.implementation_bindings);
  assert.deepEqual(cfg.snapshot.activities,x.frozen.activities);assert.equal(p.metadata.scoring.questions.A4.declared.postconditions[0],'原政策持久化读回');
 }finally{rmSync(x.sourceRoot,{recursive:true,force:true});}
});
test('standalone and old profile entry points cannot impersonate one another or bypass source checks',async()=>{
 const {buildStandaloneSkillProfile,buildPublicDomainProfile}=await import(source.href),x=standaloneInput(await fixture());
 try{
  for(const change of [v=>v.primaryHost='raw-model-v1',v=>v.primaryHost='official-child-v1',v=>v.standaloneSkill.source_commit='untracked',v=>v.standaloneSkill.sha256='bad',v=>v.standaloneSkill.path='../foreign/SKILL.md',v=>v.gate.actual_matches=false,v=>v.company.version=0]){
   const invalid=structuredClone(x);change(invalid);assert.throws(()=>buildStandaloneSkillProfile(invalid),/PUBLIC_DOMAIN_PROFILE_/);
  }
  assert.throws(()=>buildPublicDomainProfile(x),/PUBLIC_DOMAIN_PROFILE_/);
  const original=await fixture();try{assert.equal(buildPublicDomainProfile(original).profile.commander.kind,'openclaw');assert.throws(()=>buildPublicDomainProfile({...original,direct:true}),/PUBLIC_DOMAIN_PROFILE_/);}finally{rmSync(original.sourceRoot,{recursive:true,force:true});}
  writeFileSync(join(x.sourceRoot,'standalone-skill-runtime.mjs'),'changed runtime source');assert.throws(()=>buildStandaloneSkillProfile(x),/PUBLIC_DOMAIN_PROFILE_FILE_DIGEST/);
 }finally{rmSync(x.sourceRoot,{recursive:true,force:true});}
});

// 离线构造真实文件的不同source epoch；不注册Brain审核、不发ACK、不操作设备。
async function standaloneEpochInput(){
 const {userInfo}=await import('node:os'),{randomUUID}=await import('node:crypto'),{freezePublicPreflightRoute}=await import('../public-preflight-route.mjs'),{freezeFenceReference}=await import('../device-epoch-fence-reference.mjs');
 const x=standaloneInput(originalShape(await fixture(),'douyin_video_discovery'));
 const policy={schema_version:2,instance_id:'fixture-standalone-epoch',host_id:'mmv',transport:'tcp',endpoint:'tcp:127.0.0.1:5042',forbidden_ports:[],adb_bin:'/fixed/adb',adb_realpath:'/fixed/adb',adb_sha256:'a'.repeat(64)},policyPath=join(x.sourceRoot,'epoch-policy.json'),registryPath='config/adb-host-instances.json';
 const rawPolicy=JSON.stringify(policy);writeFileSync(policyPath,rawPolicy,{mode:0o600});mkdirSync(join(x.sourceRoot,'config'),{recursive:true});
 const registry=JSON.stringify({schema_version:1,instances:[{instance_id:policy.instance_id,kind:'managed',policy_path:policyPath,policy,coexists_with:[]}]});writeFileSync(join(x.sourceRoot,registryPath),registry,{mode:0o600});
 x.frozen.deployment.files.push({path:'services/phone-adb-controller/'+registryPath,deployed_path:registryPath,content_sha256:digest(registry)});
 const businessTask=uuid(901),epochId=randomUUID(),sourceBefore={commit:'c'.repeat(40),files:{'services/phone-adb-controller/review.mjs':'1'.repeat(64)}},sourceAfter={commit:sha,files:{'services/phone-adb-controller/review.mjs':'2'.repeat(64)}};
 const scope={target:'mmv',profile:x.resources.profile,serial:x.resources.serial,expected_account:x.resources.account,source_commit:sha,task_id:businessTask,policy};
 scope.policy_binding=freezePublicPreflightRoute({root:x.sourceRoot,files:{[registryPath]:digest(registry)},scope});
 const record={protocol:'device-epoch-fence-record/v1',epoch_id:epochId,status:'fenced',authority_basis:'old-route-fenced-observed-noninterference/v1',original_execution_stopped:false,android_internal:'not_attested',resource:{serial:scope.serial,profile:scope.profile,expected_account:scope.expected_account,company:x.company},new_route:{instance_id:policy.instance_id,endpoint:policy.endpoint,policy_path:policyPath,policy_sha256:digest(rawPolicy)},runtime_source:sourceBefore};
 const recordDirectory=join(userInfo().homedir,'.local/share/zenithjoy/device-epoch-fences',scope.serial),createdDirectory=!existsSync(recordDirectory),recordPath=join(recordDirectory,epochId+'.json');mkdirSync(recordDirectory,{recursive:true,mode:0o700});const recordRaw=JSON.stringify(record);writeFileSync(recordPath,recordRaw,{mode:0o600,flag:'wx'});
 scope.policy_binding.epoch_fence=freezeFenceReference({scope:{...scope,source_commit:sourceBefore.commit},epochId});x.frozen.discovery_phone_scope=scope;
 const receipt={protocol:'epoch-source-compatibility/v1',original_record_sha256:digest(recordRaw),original_runtime_source:sourceBefore,candidate_runtime_source:sourceAfter,candidate_manifest_sha256:'e'.repeat(64),release_id:x.frozen.release.id,observation_id:x.frozen.deployment.observation_id,serial:scope.serial,instance_id:policy.instance_id,policy_sha256:digest(rawPolicy),changes:[{path:'services/phone-adb-controller/review.mjs',before_sha256:'1'.repeat(64),after_sha256:'2'.repeat(64)}],evidence_refs:['fixture://independent-source-review'],actor:'fixture-independent-reviewer'};
 x.frozen.epoch_source_compatibility={review_task_id:uuid(902),receipt,receipt_sha256:digest(receipt)};
 Object.assign(x.env,{P:scope.profile,SERIAL:scope.serial,LEADGEN_SORT:'latest',LEADGEN_TIME_LAYER:'one_week',LEADGEN_LOCATION:'unlimited'});delete x.env.LEADGEN_SOURCE_RUN;reseal(x);
 const runtimeFiles={...Object.fromEntries(x.frozen.deployment.files.map(row=>[row.deployed_path,row.content_sha256])),...Object.fromEntries(Object.entries(x.frozen.files).filter(([p])=>p.startsWith('runtime/')).map(([p,h])=>[p.slice(8),h])),...Object.fromEntries(x.frozen.deployment.dependencies.preflight_pg.files.map(row=>[row.deployed_path,row.content_sha256]))};receipt.candidate_manifest_sha256=digest(runtimeFiles);x.frozen.epoch_source_compatibility.receipt_sha256=digest(receipt);reseal(x);
 const skillRoot=join(x.sourceRoot,'standalone-skill');mkdirSync(skillRoot,{mode:0o700});const skillPath=join(skillRoot,'SKILL.md'),skillBytes='new standalone Skill';writeFileSync(skillPath,skillBytes,{mode:0o600});
 return {x,recordPath,recordRaw,skillPath,businessTask,cleanup:async()=>{const {unlinkSync,rmdirSync}=await import('node:fs');unlinkSync(recordPath);if(createdDirectory)rmdirSync(recordDirectory);rmSync(x.sourceRoot,{recursive:true,force:true});}};
}
test('standalone profile to snapshot preserves the candidate source and immutable original epoch through compatibility construction',async()=>{
 const {buildStandaloneSkillProfile,buildPublicDomainProfile}=await import(source.href),{preparePublicDomainSnapshot}=await import('../public-domain-snapshot.mjs'),f=await standaloneEpochInput(),{x}=f;
 try{
  const {profile,profile_sha256}=buildStandaloneSkillProfile(x),scope=profile.domain_adapter.config.snapshot.discovery_phone_scope;
  assert.equal(scope.source_commit,sha);assert.equal(scope.policy_binding.epoch_fence.sha256,digest(f.recordRaw));assert.equal(x.frozen.epoch_source_compatibility.receipt.candidate_manifest_sha256,digest(profile.files));
  const identity={protocol:'codex-exec-v1',mode:'formal',task_id:f.businessTask,run_id:uuid(903),task_run_id:uuid(904),claimer:'fixture-direct-codex',claimed_at:new Date().toISOString(),machine_id:x.resources.machine,profile_sha256,approved_keywords:['AI办公'],skill:x.standaloneSkill,run_binding:{run_binding_id:uuid(905),workflow_id:x.frozen.workflow_version.payload.workflow_id,workflow_definition_version_id:x.frozen.workflow_version.id,attempt_key:'fixture:1',activities:Object.fromEntries(x.frozen.activities.map(a=>[a.reference.slot_key,{reference_id:a.reference.reference_id,activity_id:a.reference.activity_id,activity_definition_version_id:a.version.id}]))}};
  const out=preparePublicDomainSnapshot({identity,profile,runDirectory:join(x.sourceRoot,'direct-epoch-run'),standaloneSkillPath:f.skillPath,deadline_ms:Date.now()+2700000,cleanup_deadline_ms:Date.now()+2820000});
  assert.equal(out.snapshot.discovery_phone_scope.source_commit,sha);assert.deepEqual(out.snapshot.epoch_source_compatibility,x.frozen.epoch_source_compatibility);assert.equal(readFileSync(f.recordPath,'utf8'),f.recordRaw);
  const old={...x,commander:{kind:'openclaw',skill:{entry:'skills/runner-commander/SKILL.md',version:'1.1.0'},timeout_s:30}};delete old.standaloneSkill;assert.throws(()=>buildPublicDomainProfile(old),/EPOCH_RECORD_SCOPE/);
 }finally{await f.cleanup();}
});
test('standalone compatibility construction refuses missing or tampered proofs at profile and snapshot boundaries',async()=>{
 const {buildStandaloneSkillProfile}=await import(source.href),{preparePublicDomainSnapshot}=await import('../public-domain-snapshot.mjs'),f=await standaloneEpochInput(),{x}=f;
 try{
  for(const change of [v=>delete v.frozen.epoch_source_compatibility,v=>v.frozen.epoch_source_compatibility.receipt_sha256='0'.repeat(64),v=>v.frozen.epoch_source_compatibility.receipt.original_runtime_source.commit='d'.repeat(40)]){
   const bad=structuredClone(x);change(bad);reseal(bad);assert.throws(()=>buildStandaloneSkillProfile(bad),/EPOCH_RECORD_SCOPE|EPOCH_SOURCE_COMPATIBILITY/);
  }
  const {profile}=buildStandaloneSkillProfile(x),identity={protocol:'codex-exec-v1',task_id:f.businessTask,skill:x.standaloneSkill};
  for(const change of [p=>delete p.domain_adapter.config.snapshot.epoch_source_compatibility,p=>p.domain_adapter.config.snapshot.epoch_source_compatibility.receipt_sha256='0'.repeat(64)]){
   const bad=structuredClone(profile);change(bad);identity.profile_sha256=digest(bad);
   identity.machine_id=x.resources.machine;identity.run_binding={workflow_id:x.frozen.workflow_version.payload.workflow_id,workflow_definition_version_id:x.frozen.workflow_version.id,activities:Object.fromEntries(x.frozen.activities.map(a=>[a.reference.slot_key,{reference_id:a.reference.reference_id,activity_id:a.reference.activity_id,activity_definition_version_id:a.version.id}]))};
   assert.throws(()=>preparePublicDomainSnapshot({identity,profile:bad,runDirectory:join(x.sourceRoot,'never-written'),standaloneSkillPath:f.skillPath,deadline_ms:Date.now()+2700000,cleanup_deadline_ms:Date.now()+2820000}),/EPOCH_RECORD_SCOPE|EPOCH_SOURCE_COMPATIBILITY/);
  }
 }finally{await f.cleanup();}
});

test('独立 101 接受发布内登记的 Mac Studio 设备并拒绝借用其他实例',async()=>{
 const {matchesStandalonePhone}=await import(source.href);
 const row={target:'mmv',profile:'new_cloud',serial:'fixture-native-device',expected_account:'fixture-user',evidence_root:'/fixture/evidence',
  workflow_keys:['douyin_video_discovery'],policy:{host_id:'mmv',transport:'tcp',adb_bin:'/fixture/adb',adb_realpath:'/fixture/adb',adb_sha256:'a'.repeat(64)}};
 const resources={profile:row.profile,serial:row.serial,account:row.expected_account};
 const scope={...row,policy:{...row.policy,schema_version:2,instance_id:'fixture-5044',endpoint:'tcp:127.0.0.1:5044'}};
 assert.equal(matchesStandalonePhone([row],resources,scope),true);
 assert.equal(matchesStandalonePhone([row],resources,scope,'douyin_video_processing'),false);
 const approvedForCollection={...row,workflow_keys:[...row.workflow_keys,'douyin_video_processing']};
 assert.equal(matchesStandalonePhone([approvedForCollection],resources,scope,'douyin_video_processing'),true);
 assert.equal(matchesStandalonePhone([approvedForCollection],resources,scope,'douyin_lead_outreach'),false);

 assert.equal(matchesStandalonePhone([row],resources,{...scope,serial:'other-device'}),false);
 assert.equal(matchesStandalonePhone([row],resources,{...scope,policy:{...scope.policy,schema_version:1}}),false);
 assert.equal(matchesStandalonePhone([],resources,scope),false);
 assert.equal(matchesStandalonePhone([row,row],resources,scope),false);
});

test('104 only accepts a managed phone registered for outreach with the exact account',async()=>{
 const {matchesStandalonePhone}=await import('../public-domain-profile.mjs');
 const resources={profile:'cloud',serial:'PHONE',account:'sender'};
 const policy={schema_version:2,instance_id:'guarded',host_id:'mmv',transport:'tcp',adb_bin:'/fixed/adb',adb_realpath:'/fixed/adb',adb_sha256:'a'.repeat(64)};
 const scope={target:'mmv',profile:resources.profile,serial:resources.serial,expected_account:resources.account,evidence_root:'/fixed/evidence',policy};
 const registration={...scope,workflow_keys:['douyin_video_discovery']};
 assert.equal(matchesStandalonePhone([registration],resources,scope,'douyin_lead_outreach'),false);
 registration.workflow_keys.push('douyin_lead_outreach');
 assert.equal(matchesStandalonePhone([registration],resources,scope,'douyin_lead_outreach'),true);
 assert.equal(matchesStandalonePhone([registration],{...resources,account:'another'},scope,'douyin_lead_outreach'),false);
 assert.equal(matchesStandalonePhone([registration],resources,{...scope,policy:{...policy,schema_version:1}},'douyin_lead_outreach'),false);
});
