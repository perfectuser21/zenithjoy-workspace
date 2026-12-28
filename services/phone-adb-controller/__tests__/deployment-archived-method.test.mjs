import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {copyFileSync,readFileSync,mkdtempSync,mkdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {verifyBusinessAdmission} from '../deployment-business-admission.mjs';
import {inspect} from '../../../scripts/release-gate/replay.mjs';
import {digest} from '../runtime-definition.mjs';
import {bindingComponents,verifyTargetRelease} from '../deployment-targets.mjs';
import {DEPLOY_REPO as repo,WORKFLOWS,validateDeploymentEvidence} from '../deployment-preflight.mjs';
import {readArchivedDeploymentSource,pinnedSkillSupportVerifier} from '../deployment-fixed-source.mjs';

const central='perfectuser21/zenithjoy-skills',key='douyin_video_processing';
const name='douyin-leadgen-activity-102-preflight',version='0.14.2';
const path='services/phone-adb-controller/skills/'+name+'/SKILL.md',source='business-skills/zenithjoy/'+path;
const support='services/phone-adb-controller/skills/douyin-leadgen-102/references/activity-methods.json';
const supportHash=digest(Buffer.from('{}'));
const profilePath='services/phone-adb-controller/registered-activity/profiles/'+key+'.json';
const uuid=i=>'11111111-1111-4111-8111-'+String(i).padStart(12,'0');
function put(dir,file,value){
 mkdirSync(dirname(join(dir,file)),{recursive:true});
 writeFileSync(join(dir,file),typeof value==='string'?value:JSON.stringify(value));
}
function git(dir,...args){
 return execFileSync('git',['-C',dir,'-c','core.hooksPath=/dev/null','-c','user.name=test','-c','user.email=test@example.invalid',...args],{encoding:'utf8'}).trim();
}
function commit(dir){
 git(dir,'add','.');
 git(dir,'commit','-qm','fixture');
 return git(dir,'rev-parse','HEAD');
}
const consumer='douyin_video_discovery';
function writeContract(root,workflow,profile_ref,activities){
 const lines=['brain_workflow_key: '+workflow,'runtime: '+JSON.stringify({profile_ref}),'activities:'];
 for(const activity of activities){
  if(activity.ref)lines.push('  - ref: '+activity.ref);
  else{
   lines.push('  - key: '+activity.key,'    implementation_bindings:');
   for(const b of activity.implementation_bindings){
    lines.push('      - kind: '+b.kind);
    for(const [k,v] of Object.entries(b))if(k!=='kind')lines.push('        '+k+': '+v);
   }
  }
 }
 put(root,'product-map/contracts/'+workflow+'.yaml',lines.join('\n')+'\n');
}
function rehash(definitions){
 for(const row of [...definitions.activities,...definitions.workflows]){
  const source={repo:row.source_repo,path:row.source_path,commit:row.source_commit};
  row.payload_sha256=digest({source,payload:row.payload});
 }
}

function fixture(t,shared=false,registered=false){
 const root=mkdtempSync(join(tmpdir(),'fixed-method-')),cache=join(root,'.skills-source');
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 git(root,'init','-q');put(root,'.gitignore','.skills-source/');
 mkdirSync(cache);git(cache,'init','-q');
 const text=['---','name: '+name,'metadata:','  version: '+version,'  activity_ref: '+key+'.preflight','---',''].join('\n');
 const hash=digest(Buffer.from(text));
 put(cache,'distribution/skills_source.py','loader');
 put(cache,source,text);
 put(cache,'business-skills/zenithjoy/'+support,'{}');
 put(cache,'distribution/catalog.json',{version:1,profiles:{zenithjoy:{origin:repo,files:[{path,source,sha256:hash},{path:support,source:'business-skills/zenithjoy/'+support,sha256:supportHash}]}}});
 const localName='douyin-leadgen-activity-101-collect-videos',localPath=path.replace(name,localName);
 const localText=text.replace(name,localName).replace(key+'.preflight',consumer+'.collect_videos');
 const localHash=digest(Buffer.from(localText));
 if(shared){
  const file='business-skills/zenithjoy/'+localPath;
  put(cache,file,localText);
  put(cache,'distribution/catalog.json',{version:1,profiles:{zenithjoy:{origin:repo,files:[
   {path,source,sha256:hash},{path:support,source:'business-skills/zenithjoy/'+support,sha256:supportHash},
   {path:localPath,source:file,sha256:localHash}]}}});
 }
 const pin=commit(cache);
 const lock={version:1,profile:'zenithjoy',repository:central,revision:pin,loader_sha256:digest(Buffer.from('loader'))};
 put(root,'.skills-source.json',lock);
 put(root,'product-map/workflow-skill-sources.json',{[key]:pin,[consumer]:pin});
 const profile={schema_version:1,contract:{workflow:key,activities:[{key:'preflight'}]},profile:{
  files:{[path]:hash,[support]:supportHash},workflow_agent:{support_files:[support]},skill_source:{repository:central,revision:pin},skill_runtime:{activities:{preflight:{skill:path}}}}};
 put(root,profilePath,profile);
 const localProfile=structuredClone(profile);
 localProfile.contract={workflow:consumer,activities:[{key:'preflight'},{key:'collect_videos'}]};
 localProfile.profile.files[localPath]=localHash;
 localProfile.profile.skill_runtime.activities.collect_videos={skill:localPath};
 const localProfilePath=profilePath.replace(key,consumer);
 if(shared)put(root,localProfilePath,localProfile);
 const revision=commit(root);
 put(cache,source,'different root bytes');
 put(root,'.skills-source.json',{...lock,revision:commit(cache)});

 const ref={repo,path:profilePath,revision,digest:'sha256:'+digest(Buffer.from(JSON.stringify(profile)))};
 const method={kind:'skill',repo,path,name,version,revision};
 const host={kind:'skill',repo,path,revision,purpose:'foundation_host',digest:'sha256:'+hash};
 const raw=[method,{kind:'code',...ref,purpose:'foundation_host'},host,{...host,path:support,digest:'sha256:'+supportHash}];
 const localRef={...ref,path:localProfilePath,digest:'sha256:'+digest(Buffer.from(JSON.stringify(localProfile)))};
 const localRaw=[{...method,name:localName,path:localPath},{kind:'code',...localRef,purpose:'foundation_host'},
  {...host,path:localPath,digest:'sha256:'+localHash},host,raw[3]];
 const localContract={key:'collect_videos',implementation_bindings:localRaw};
 const refs=[{ref:key+'.preflight'},localContract];
 writeContract(root,key,ref,[{key:'preflight',implementation_bindings:raw}]);
 if(shared)writeContract(root,consumer,localRef,refs);
 const sha=commit(root);
 const normalize=rows=>rows.map((b,index)=>({...b,index,raw:structuredClone(b),field:'implementation_bindings',scope:'activity',status:'verified',
  content_sha256:(b.digest??'sha256:'+(b.path===localPath?localHash:hash)).slice(7),digest:b.digest??'sha256:'+(b.path===localPath?localHash:hash),
  ...b.kind==='skill'?{resolved_source:{repo:central,path:'business-skills/zenithjoy/'+b.path,revision:pin}}:{},
  ...b.path===path?{name,version}:b.path===localPath?{name:localName,version}:{}}));
 if(registered){
  for(const b of [...raw,...localRaw])if(b.kind==='skill'){
   b.resolved_source={repo:central,path:'business-skills/zenithjoy/'+b.path,revision:pin};
  }
 }
 const bindings=normalize(raw);
 const contract={key:'preflight',implementation_bindings:raw};
 const activity={id:uuid(1),activity_id:uuid(2),payload:{activity_id:uuid(2),definition_key:key+'.preflight',contract,implementation_bindings:bindings}};
 const workflows=WORKFLOWS.map((workflow_id,i)=>({id:uuid(10+i),workflow_id,payload:{workflow_id,key:i===1?key:'other'+i,activities:i===1?[{activity_id:uuid(2),activity_version_id:uuid(1),slot_key:'preflight'}]:[]}}));
 workflows[1].payload.contract={runtime:{profile_ref:ref},activities:[structuredClone(contract)]};
 const definitions={workflows,activities:[activity]};
 if(shared){
  Object.assign(workflows[0].payload,{key:consumer,contract:{runtime:{profile_ref:localRef},activities:refs},
   activities:[...structuredClone(workflows[1].payload.activities),{activity_id:uuid(4),activity_version_id:uuid(3),slot_key:'collect_videos'}]});
  definitions.activities.push({id:uuid(3),activity_id:uuid(4),payload:{activity_id:uuid(4),definition_key:consumer+'.collect_videos',
   contract:localContract,implementation_bindings:normalize(localRaw)}});
 }
 for(const row of [...workflows,...definitions.activities]){
  const source={repo,path:'product-map/contracts/'+(row.payload.key??row.payload.definition_key.split('.')[0])+'.yaml',commit:sha};
  Object.assign(row,{source_path:source.path,source_commit:sha,source_repo:repo,payload_sha256:digest({source,payload:row.payload})});
 }
 const snapshot={schema_version:1,scope:'zenithjoy',repo,revision:sha,status:'verified',gaps:[],definitions};
 snapshot.snapshot_sha256=digest(snapshot);
 const plan={scope:'zenithjoy',source:{repo,head_revision:sha},definition_versions:definitions,expected_usages:[key],required_assertions:[{}],assertion_source:'current_registration'};
 const report={...plan,protocol:'pilot_release_verification_v1',purpose:'release_verification',verification_status:'verified',gaps:[],snapshot_sha256:snapshot.snapshot_sha256,assertion_plan_sha256:digest(plan)};
 const receipt={purpose:report.purpose,actor:'pilot_release_verification',scope:'declared_pilot_regressions',business_runtime_status:'not_evaluated',verdict:'PASS',source:plan.source,snapshot_sha256:snapshot.snapshot_sha256,assertion_plan_sha256:digest(plan),report_sha256:digest(Buffer.from(JSON.stringify(report))),assertions:[{source_repo:repo,source_revision:sha,exit_code:0,test_sha256:hash}]};
 return {root,sha,definitions,bundle:{snapshot,report,receipt},read:(p,r)=>readArchivedDeploymentSource(root,r,p)};
}

test('预发与生产只接受独立固定档案核对过的方法和宿主',t=>{
 const {root,sha,definitions,bundle,read}=fixture(t);
 const options={archiveFoundation:true,root,verifySupport:pinnedSkillSupportVerifier(root)};
 const {components}=validateDeploymentEvidence(bundle,sha,read,options);
 assert.equal(components.filter(c=>c.path===path).length,1);
 assert.deepEqual(bindingComponents(definitions,sha,options),components);
 const payload={...definitions,components,verification:{status:'verified'}};
 const release={target:'xian-m4',environment:'staging:'+sha,payload};
 release.manifest_sha256=digest(release);
 verifyTargetRelease(release,release.target,sha,{definitions,components},release.environment,root);
 const production={root,verifySupport:options.verifySupport};
 assert.deepEqual(validateDeploymentEvidence(bundle,sha,read,production).components,components);
 assert.deepEqual(bindingComponents(definitions,sha,{root}),components);
 const verify=copy=>{
  const row={target:release.target,environment:'production',payload:{...payload,...copy}};
  row.manifest_sha256=digest(row);
  return verifyTargetRelease(row,row.target,sha,undefined,row.environment,root);
 };
 assert.equal(verify(definitions).environment,'production');
 assert.throws(()=>verifyTargetRelease(release,release.target,sha,undefined,'production',root),/目标/);
 for(const mutate of [
  b=>b[0].version='1.0.0',b=>b[0].resolved_source.repo='unknown/repo',
  b=>b[0].digest='sha256:'+'0'.repeat(64),b=>b[1].revision='a'.repeat(40),
  b=>b.push({...b[1],path:'services/phone-adb-controller/other.mjs'}),
 ]){
  const copy=structuredClone(definitions);
  mutate(copy.activities[0].payload.implementation_bindings);
  rehash(copy);
  assert.throws(()=>verify(copy),/固定档案|固定binding/);
 }
 const extra=structuredClone(definitions);
 const host=extra.activities[0].payload.implementation_bindings[1];
 extra.activities.push({id:uuid(8),payload:{definition_key:'other2.extra',implementation_bindings:[{...host,path:'extra.mjs'}]}});
 assert.throws(()=>bindingComponents(extra,sha,{root}),/固定binding/);
 for(const mutate of [
  b=>b.shift(),b=>b.splice(0,2),b=>{b.shift();delete b[1].raw;},
  b=>b.pop(),b=>b.splice(2,1),b=>b[3].resolved_source.revision=sha,b=>b.splice(1,1),b=>b.push(b[2]),b=>delete b[0].resolved_source,
  b=>b[0].purpose='other',b=>b[0].scope='step',b=>b[0].version='1.0.0',
  b=>b[2].resolved_source.revision=sha,b=>b[0].digest='sha256:'+'1'.repeat(64),
  (b,w)=>w.contract.runtime.profile_ref.revision=sha,(b,w)=>w.activities[0].slot_key='dedup',
  (b,w)=>w.contract.activities[0].implementation_bindings[0].name='other',
  (b,w,a)=>a.contract.implementation_bindings[0].revision=sha,
 ]){
  const copy=structuredClone(definitions),a=copy.activities[0].payload;
  mutate(a.implementation_bindings,copy.workflows[1].payload,a);
  rehash(copy);
  assert.throws(()=>bindingComponents(copy,sha,options),String(mutate));
 }
 rmSync(join(root,'.skills-source'),{recursive:true});
 assert.throws(()=>bindingComponents(definitions,sha,options));
});

test('101 显式引用 102 的同一活动版本，不能替换引用或借用宿主',t=>{
 const {root,sha,definitions}=fixture(t,true);
 const options={archiveFoundation:true,root};
 assert.equal(bindingComponents(definitions,sha,options).filter(c=>c.path===path).length,1);
 for(const change of [
  w=>w.contract.activities.push(w.contract.activities[0]),
  w=>w.contract.activities.push({ref:'unknown.other'}),
  w=>w.activities.push(w.activities[0]),
  w=>w.contract.activities[0].ref='douyin_video_processing.cleanup',
  w=>w.activities[0].activity_id=uuid(5),
  w=>w.activities[0].activity_version_id=uuid(6),
  w=>w.activities[0].slot_key='cleanup',
  w=>w.key='douyin_lead_outreach',
 ]){
  const copy=structuredClone(definitions);
  change(copy.workflows[0].payload);
  rehash(copy);
  assert.throws(()=>bindingComponents(copy,sha,options));
 }
 const file='product-map/contracts/'+consumer+'.yaml';
 const original=git(root,'show',sha+':'+file);
 put(root,file,original.replace('ref: '+key+'.preflight','ref: unknown.preflight'));
 const changed=commit(root);
 const stale=structuredClone(definitions);
 for(const row of [...stale.workflows,...stale.activities])row.source_commit=changed;
 rehash(stale);
 assert.throws(()=>bindingComponents(stale,changed,options));
 assert.equal(bindingComponents(definitions,sha,options).filter(c=>c.path===path).length,1);
 const forged=structuredClone(definitions);
 forged.workflows[0].payload.contract.activities[0].ref='unknown.preflight';
 rehash(forged);
 assert.throws(()=>bindingComponents(forged,sha,options));
 const foreign=structuredClone(definitions.activities[0]);
 foreign.id=uuid(7);
 foreign.payload.implementation_bindings=definitions.activities[0].payload.implementation_bindings.splice(1);
 definitions.activities.push(foreign);
 rehash(definitions);
 assert.throws(()=>bindingComponents(definitions,sha,options));
});

test('回放与业务准入使用传入的固定仓库，读到部署后仍要求真实业务证据',async t=>{
 const {root,sha,definitions}=fixture(t);
 const components=bindingComponents(definitions,sha,{archiveFoundation:true,root});
 await assert.rejects(verifyBusinessAdmission({root,sha,targets:{'xian-m4':{definitions,components}},runIds:[]}),/真实候选run/);
 const payload={...definitions,components,verification:{status:'verified'}};
 const target='xian-m4',environment='staging:'+sha,id=uuid(99);
 const release={id,target,environment,payload,manifest_sha256:digest({target,environment,payload})};
 const request=async path=>{
  if(path.endsWith('/gate'))return {release_id:id,manifest_sha256:release.manifest_sha256,deployed:true,actual_matches:true,current_observation_id:'obs'};
  if(path.endsWith('/definition'))return {binding:{run_id:'run',id:'binding',release_id:id,observation_id:'obs',
   workflow_definition_version_id:uuid(11),workflow_id:WORKFLOWS[1],snapshot_sha256:definitions.workflows[1].payload_sha256}};
  if(path.endsWith('/reconciliation'))return {};
  return {release};
 };
 const refs={release_ids:{[target]:id},observation_ids:{[target]:'obs'}};
 const report=await inspect(sha,['phone'],refs,request,undefined,root);
 assert.deepEqual(report.targets.phone.deployments[target],{id,observation:'obs'});
 assert.deepEqual(report.pending,['phone']);
 await assert.rejects(verifyBusinessAdmission({root,sha,targets:{[target]:{definitions}},runIds:['run'],request}),/业务对账身份不符/);
});

test('设备发布文件能独立加载维护候选和云端观测入口',t=>{
 const dir=mkdtempSync(join(tmpdir(),'runtime-import-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const script=readFileSync(new URL('../deploy.sh',import.meta.url),'utf8');
 for(const [,list] of script.matchAll(/^(?:DEVICE_NODE_FILES|MMV_JS_FILES)=\(([^)]+)\)/gm)){
  for(const file of list.split(/\s+/).filter(f=>/^[a-zA-Z0-9_./-]+\.(m?js|json)$/.test(f))){
   mkdirSync(dirname(join(dir,file)),{recursive:true});
   copyFileSync(new URL('../'+file,import.meta.url),join(dir,file));
  }
 }
 execFileSync(process.execPath,['--input-type=module','-e',
  "import './qualification-maintenance-candidate.mjs';import './device-epoch-fence-cloud-host-reads.mjs'"],{cwd:dir});
});

test('归档组件拒绝活动行来源漂移及内容摘要失效',t=>{
 const {root,sha,definitions}=fixture(t);
 for(const change of [
  a=>a.source_commit='0'.repeat(40),a=>a.source_path='wrong.yaml',a=>a.source_repo='wrong',
  a=>a.payload_sha256='0'.repeat(64),a=>a.payload.contract.extra=true,
 ]){
  const copy=structuredClone(definitions);
  change(copy.activities[0]);
  assert.throws(()=>bindingComponents(copy,sha,{root,archiveFoundation:true}));
 }
});

test('登记回填的中央来源必须逐项匹配固定 Git 原件',t=>{
 const {root,sha,definitions,bundle,read}=fixture(t,false,true);
 const options={root,archiveFoundation:true,verifySupport:pinnedSkillSupportVerifier(root)};
 const {components}=validateDeploymentEvidence(bundle,sha,read,options);
 assert.deepEqual(bindingComponents(definitions,sha,options),components);
 assert.throws(()=>validateDeploymentEvidence(bundle,sha,read,{root}));
 for(const change of [{repo:'other/skills'},{path:'wrong/SKILL.md'},{revision:sha},{extra:true}]){
  const copy=structuredClone(definitions),a=copy.activities[0].payload;
  const method=a.implementation_bindings[0];
  for(const b of [method.raw,a.contract.implementation_bindings[0],copy.workflows[1].payload.contract.activities[0].implementation_bindings[0]]){
   Object.assign(b.resolved_source,change);
  }
  rehash(copy);
  assert.throws(()=>bindingComponents(copy,sha,options));
  Object.assign(method.resolved_source,change);
  rehash(copy);
  assert.throws(()=>bindingComponents(copy,sha,options));
 }
});
