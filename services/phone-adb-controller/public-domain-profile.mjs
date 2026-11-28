import {freezePhonePeerSsh} from './official-phone-peer-transport.mjs';
import {validatePhoneExecution} from './official-phone-execution.mjs';
// Offline assembly only. The dispatcher creates the first internal binding;
// this builder never starts a run, writes Brain, creates grants or issues ACKs.
import {readFileSync,lstatSync,realpathSync} from 'node:fs';
import {join,isAbsolute} from 'node:path';
import {digest,canonical} from './runtime-definition.mjs';
import {releaseHasArchiveBinding} from './runtime-release.mjs';
import {preflightPgDeployment,preflightPgLockIdentity} from './preflight-pg-dependencies.mjs';
import {freezePreflightProfile} from './preflight-control-scope.mjs';
import {freezePublicPreflightRoute} from './public-preflight-route.mjs';
import {epochCompatibilityRecordScope,isCloudEpochSourceCompatibility} from './epoch-source-compatibility.mjs';
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const HASH=/^[a-f0-9]{64}$/;
const need=(ok,reason)=>{if(!ok)throw Error('PUBLIC_DOMAIN_PROFILE_'+reason);};
const same=(a,b)=>canonical(a)===canonical(b);
const safe=p=>typeof p==='string'&&!isAbsolute(p)&&p.split('/').every(v=>v&&v!=='.'&&v!=='..');
const versionDigest=v=>digest({source:{repo:v.source_repo,path:v.source_path,commit:v.source_commit},payload:v.payload});
const clone=v=>structuredClone(v);
function file(root,name,expected){
 need(safe(name)&&HASH.test(expected),'FILE_PATH');const path=join(root,name),stat=lstatSync(path);
 need(stat.isFile()&&!stat.isSymbolicLink()&&!(stat.mode&0o022)&&realpathSync(path)===path,'FILE_SOURCE');
 const bytes=readFileSync(path);need(digest(bytes)===expected,'FILE_DIGEST');return bytes;
}
function checkedVersion(v,source){
 need(UUID.test(v?.id||'')&&v.source_commit===source&&v.source_repo==='perfectuser21/zenithjoy-workspace'
  &&typeof v.source_path==='string'&&v.payload_sha256===versionDigest(v),'VERSION');
}
function metadataFor(w,ref,av,entry,entryHash,skill){
 const c=av.payload.contract,base=`activity-definition:${av.id}`,version=c.version;
 need(typeof version==='string'&&version&&c.promise!==undefined&&c.preconditions!==undefined&&c.inputs!==undefined
  &&c.outputs!==undefined&&c.postconditions!==undefined&&c.failure!==undefined,'QUESTIONS');
 const declarations={A1:{promise:c.promise},A2:{inputs:c.inputs,preconditions:c.preconditions},A3:{outputs:c.outputs},
  A4:{postconditions:c.postconditions},A5:{budget:c.budget},A6:{failure:c.failure,idempotency:c.idempotency??null},
  B1:{implementation_bindings:av.payload.implementation_bindings??c.implementation_bindings??[],steps:av.payload.steps??[]}};
 return {activity_id:ref.activity_id,executor_kind:skill?'agent':'code',...(skill?{skill}:{}),identity:{identity_protocol:2,workflow_id:w.payload.workflow_id,
  reference_id:ref.reference_id,workflow_definition_version_id:w.id,activity_definition_version_id:av.id},
  implementation:{kind:skill?'agent':'code',entry,sha256:entryHash,source_activity_definition_version_id:av.id},
  questions:Object.fromEntries(Object.entries(declarations).map(([key,declared])=>[key,{ref:base+'#'+key,version,declared:clone(declared)}]))};
}
/** Inputs are original readbacks. All identities/versions/budgets derive from them. */
export function buildPublicDomainProfile(options={}){
 need(!['standaloneSkill','standalone','direct'].some(key=>Object.hasOwn(options,key)),'STANDALONE_OPTIONS');
 return buildProfile(options,null);
}
/** 新方法仅编译单步工具资料；原AV是业务合同输入，不冒充其旧执行方法。 */
export function buildStandaloneSkillProfile(options={}){
 need(options.commander===undefined&&(options.primaryHost===undefined||options.primaryHost==='codex-exec-v1')
  &&!['standalone','direct'].some(key=>Object.hasOwn(options,key)),'STANDALONE_OPTIONS');
 const skill=clone(options.standaloneSkill);
 need(skill&&Object.keys(skill).sort().join(',')==='name,path,sha256,source_commit,version'
  &&/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(skill.name||'')&&typeof skill.version==='string'&&skill.version.trim()===skill.version&&skill.version.length>0&&skill.version.length<=80&&!/[\r\n\0]/.test(skill.version)
  &&/^[a-f0-9]{40}$/.test(skill.source_commit||'')&&safe(skill.path)&&skill.path.startsWith('skill/')&&skill.path.endsWith('/SKILL.md')&&HASH.test(skill.sha256||''),'STANDALONE_SKILL');
 return buildProfile({...options,primaryHost:'codex-exec-v1'},skill);
}
// 新 Mac Studio 手机必须同时满足发布内手机身份及受保护的托管实例。
export function matchesStandalonePhone(hosts, resources, scope, workflow='douyin_video_discovery'){
 if(!['douyin_video_discovery','douyin_video_processing','douyin_lead_outreach'].includes(workflow))return false;
 const rows=Array.isArray(hosts)?hosts.filter(row=>row.target==='mmv'&&row.profile===resources.profile
  &&row.serial===resources.serial&&row.expected_account===resources.account
  &&row.workflow_keys?.includes(workflow)):[];
 if(rows.length!==1||!scope||scope.policy?.schema_version!==2||!scope.policy.instance_id)return false;
 const row=rows[0];
 return ['target','profile','serial','expected_account','evidence_root'].every(key=>scope[key]===row[key])
  &&['host_id','transport','adb_bin','adb_realpath','adb_sha256'].every(key=>typeof row.policy?.[key]==='string'&&scope.policy[key]===row.policy[key])
  &&scope.policy.host_id==='mmv'&&scope.policy.transport==='tcp';
}
function buildProfile({sourceRoot,frozen,observation,gate,resources,company,commander,profileId,env={},primaryHost,phoneExecution}={},standaloneSkill){
 need(isAbsolute(sourceRoot||'')&&realpathSync(sourceRoot)===sourceRoot,'SOURCE_ROOT');
 need(/^[a-z][a-z0-9-]{0,63}$/.test(profileId||''),'PROFILE_ID');
 const f=clone(frozen),r=f?.release,d=f?.deployment,w=f?.workflow_version;
 need(r&&d&&w&&UUID.test(r.id)&&UUID.test(d.observation_id)&&/^[a-f0-9]{40}$/.test(d.source_commit||''),'FROZEN');
 const {snapshot_sha256,...body}=f;need(HASH.test(snapshot_sha256||'')&&snapshot_sha256===digest(body),'FROZEN_DIGEST');
 need(r.manifest_sha256===digest({environment:r.environment,target:r.target,payload:r.payload})&&d.release_id===r.id
  &&d.environment===r.environment&&d.target===r.target,'RELEASE');
 need(observation?.id===d.observation_id&&observation.release_id===r.id&&observation.payload?.environment===d.environment
  &&observation.payload?.target===d.target&&same(observation.payload?.components,r.payload.components),'OBSERVATION');
 need(gate?.deployed===true&&gate.actual_matches===true&&gate.current_observation_id===observation.id
  &&Array.isArray(gate.gaps)&&gate.gaps.length===0,'OBSERVATION_GATE');
 checkedVersion(w,d.source_commit);need(r.payload.workflows.some(v=>same(v,w)),'WORKFLOW_RELEASE');
 const outreach=w.payload.key==='douyin_lead_outreach';
 need(['douyin_video_discovery','douyin_video_processing','douyin_comment_scoring'].includes(w.payload.key)
  ||outreach&&standaloneSkill&&!phoneExecution,'WORKFLOW');
 const refs=w.payload.activities;need(Array.isArray(refs)&&refs.length&&refs.length===f.activities?.length,'ACTIVITIES');
 const target=({'us-mac-m4':'mmv','xian-mac-m4':'xian-m4'})[resources?.machine];
 need(target&&r.target===target&&resources.line&&resources.profile&&resources.serial&&resources.account,'RESOURCE');
 if(w.payload.key==='douyin_comment_scoring')need(resources.profile==='mmv-scoring'&&resources.serial==='none','SCORING_RESOURCE');
 const phoneScope=outreach?f.outreach_phone_scope:w.payload.key==='douyin_video_discovery'?f.discovery_phone_scope:f.collection_phone_scope;
 const registeredStandalonePhone=Boolean(target==='mmv'&&!phoneExecution&&standaloneSkill
   &&['douyin_video_discovery','douyin_video_processing','douyin_lead_outreach'].includes(w.payload.key)
   &&!(resources.profile==='cloud-phone-test'&&resources.serial==='47.100.213.173:10001'&&resources.account==='77980009922'));
 if(w.payload.key!=='douyin_comment_scoring'&&target==='mmv'&&!phoneExecution&&!registeredStandalonePhone)
  need(resources.profile==='cloud-phone-test'&&resources.serial==='47.100.213.173:10001'&&resources.account==='77980009922','PHONE_RESOURCE');
 need(UUID.test(company?.company_id||'')&&UUID.test(company?.tenant_id||'')&&Number.isSafeInteger(company.version)&&company.version>0&&company.policy_id,'COMPANY');
 if(outreach)need(registeredStandalonePhone&&phoneScope&&!f.discovery_phone_scope&&!f.collection_phone_scope,'OUTREACH_PHONE_RESOURCE');
 const files={};
 for(const row of d.files||[]){need(!Object.hasOwn(files,row.deployed_path),'DUPLICATE_FILE');file(sourceRoot,row.deployed_path,row.content_sha256);files[row.deployed_path]=row.content_sha256;}
 for(const [path,hash] of Object.entries(f.files||{}))if(path.startsWith('runtime/')){const name=path.slice(8);file(sourceRoot,name,hash);need(!files[name]||files[name]===hash,'FROZEN_FILE');files[name]=hash;}
 need(Object.keys(files).length&&files['leadgen-public-domain.mjs']&&files['public-domain-authority.mjs']&&files['public-domain-pg.mjs'],'DOMAIN_SOURCE');
 if(registeredStandalonePhone){
  const registry='config/collection-phone-hosts.json';
  need(files[registry],'PHONE_REGISTRY');
  const hosts=JSON.parse(file(sourceRoot,registry,files[registry])).hosts;
  need(matchesStandalonePhone(hosts,resources,phoneScope,w.payload.key),'PHONE_RESOURCE');
 }
 if(target==='xian-m4'&&w.payload.key!=='douyin_comment_scoring'){
  const scope=f[w.payload.key==='douyin_video_discovery'?'discovery_phone_scope':'collection_phone_scope'];
  const path='config/collection-phone-hosts.json';need(files[path],'PHONE_REGISTRY');
  const rows=JSON.parse(file(sourceRoot,path,files[path])).hosts?.filter(h=>h.target===target&&h.profile===resources.profile&&h.serial===resources.serial&&h.expected_account===resources.account&&h.workflow_keys?.includes(w.payload.key));
  need(rows?.length===1&&scope&&['target','profile','serial','expected_account'].every(k=>scope[k]===rows[0][k])&&same(scope.policy,rows[0].policy)&&scope.policy.schema_version===1&&scope.policy.transport==='usb'&&scope.policy.endpoint==='tcp:127.0.0.1:5037','PHONE_RESOURCE');
 }
 const manifest=JSON.parse(file(sourceRoot,'deployment-manifest.json',files['deployment-manifest.json']));need(same(manifest,d),'DEPLOYMENT_FILE');
 const pg=preflightPgDeployment({runtimeRoot:sourceRoot,sourceCommit:d.source_commit});
 need(same(pg,d.dependencies?.preflight_pg),'PG_DEPLOYMENT');
 for(const row of pg.files){file(sourceRoot,row.deployed_path,row.content_sha256);files[row.deployed_path]=row.content_sha256;}
 need(primaryHost===undefined||primaryHost===(standaloneSkill?'codex-exec-v1':'official-child-v1'),'PRIMARY_HOST');
 const executionMode=primaryHost?'agent':f.execution_mode??'code';need(['code','agent'].includes(executionMode),'EXECUTION_MODE');
 const entry=standaloneSkill?'standalone-skill-runtime.mjs':'leadgen-public-domain.mjs',metadata={},preconditions={},validators={},activities=[],expected_path=[];
 need(files[entry],'DOMAIN_SOURCE');
 const runtime_snapshot_sha256=digest(files);
 for(const ref of refs){
  need(UUID.test(ref.reference_id||'')&&UUID.test(ref.activity_id||'')&&UUID.test(ref.activity_version_id||'')&&typeof ref.slot_key==='string'&&!metadata[ref.slot_key],'ACTIVITY_IDENTITY');
  const original=f.activities.find(a=>a.reference.slot_key===ref.slot_key);need(original&&same(original.reference,ref),'FROZEN_ACTIVITY');
  const av=original.version;checkedVersion(av,d.source_commit);need(av.id===ref.activity_version_id&&av.payload.activity_id===ref.activity_id&&r.payload.activities.some(v=>same(v,av)),'ACTIVITY_RELEASE');
  const c=clone(av.payload.contract);need(Number.isSafeInteger(c.budget?.max_duration_s)&&c.budget.max_duration_s>0&&c.budget.max_duration_s<=14400
   &&Number.isSafeInteger(c.budget.heartbeat_s)&&c.budget.heartbeat_s>0&&c.budget.heartbeat_s<=c.budget.max_duration_s,'ACTIVITY_BUDGET');
  need(['setup','source','per_item','batch_end','finalize'].includes(c.runtime?.phase),'ACTIVITY_PHASE');
  // Native handlers already own their frozen whole-batch iteration. Match the
  // mature leadgen adapter: public Runner invokes each handler once; original
  // phase/foreach policy stays intact in the snapshot and declared metadata.
  const runtime={...c.runtime,protocol:'json-stdio-v1',phase:c.runtime.phase==='finalize'?'finalize':'source',entry};
  delete runtime.per_item;
  activities.push({...c,key:ref.slot_key,runtime});
  let skill;
  if(standaloneSkill){skill={...clone(standaloneSkill),entry:standaloneSkill.path};}
  else if(executionMode==='agent'){
   const primarySkill=b=>b.kind==='skill'&&!(r.environment===`staging:${d.source_commit}`&&b.purpose==='foundation_host'
    &&b.revision!==d.source_commit&&b.status==='verified'&&b.repo===av.source_repo&&releaseHasArchiveBinding(r,b));
   const bindings=(av.payload.implementation_bindings||[]).filter(primarySkill);
   const verified=(original.implementations||[]).filter(b=>primarySkill(b)&&b.execution_verification==='verified_local');
   need(bindings.length===1&&verified.length===1,'SKILL_BINDING');const b=bindings[0],v=verified[0],prefix='services/phone-adb-controller/';
   need(b.status==='verified'&&b.repo===av.source_repo&&b.revision===d.source_commit&&b.path?.startsWith(prefix+'skills/')&&b.path===v.path&&b.version===v.version&&b.name===v.name,'SKILL_BINDING');
   const name=b.path.slice(prefix.length),expected=b.content_sha256||b.digest?.replace(/^sha256:/,'');
   need(v.execution_path==='runtime/'+name&&v.actual_content_sha256===expected&&files[name]===expected,'SKILL_SOURCE');
   const text=file(sourceRoot,name,expected).toString('utf8');
   if(primaryHost)need(/(?:^|\n)  primary_hosts: *\[official-child-v1\] *(?:\n|$)/.test(text)||/(?:^|\n)  primary_hosts: *\n    - official-child-v1 *(?:\n|$)/.test(text),'SKILL_PRIMARY_HOST');
   need(text.includes('  primary_execution: agent-v1')&&text.includes('  version: '+b.version),'SKILL_PRIMARY');skill={entry:name,version:b.version};
  }
  const m=metadataFor(w,ref,av,entry,files[entry],skill);m.runtime_snapshot_sha256=runtime_snapshot_sha256;
  if(standaloneSkill){m.implementation.method_origin='standalone-skill';m.input_evidence={role:'business_contract_input',workflow_definition_version_id:w.id,activity_definition_version_id:av.id,implementation_bindings:clone(av.payload.implementation_bindings??[])};}
  metadata[ref.slot_key]=m;
  preconditions[ref.slot_key]={entry,timeout_s:Math.min(30,c.budget.max_duration_s),acceptance:{ref:m.questions.A2.ref}};
  validators[ref.slot_key]={entry,timeout_s:Math.min(30,c.budget.max_duration_s),acceptance:{ref:m.questions.A4.ref}};
  expected_path.push({reference_id:ref.reference_id,activity_id:ref.activity_id,activity_definition_version_id:av.id});
  for(const step of av.payload.steps||[]){need(UUID.test(step.step_id||'')&&step.locator?.activity_id===ref.activity_id,'STEP_IDENTITY');expected_path.push({reference_id:ref.reference_id,activity_id:ref.activity_id,activity_definition_version_id:av.id,step_id:step.step_id});}
 }
 const cleanup=activities.filter(a=>a.runtime.phase==='finalize'),work=activities.filter(a=>a.runtime.phase!=='finalize');
 const sum=xs=>xs.reduce((n,a)=>n+a.budget.max_duration_s,0),policy=w.payload.contract.recovery;
 const cleanup_grace_s=Math.min(cleanup.length?sum(cleanup):Math.min(30,sum(work)-1),policy?.cleanup_timeout_sec??(cleanup.length?sum(cleanup):Math.min(30,sum(work)-1)));
 const max_duration_s=Math.min(sum(work),policy?.total_timeout_sec!==undefined?policy.total_timeout_sec-cleanup_grace_s:(cleanup.length?sum(work):sum(work)-cleanup_grace_s));
 need(Number.isSafeInteger(max_duration_s)&&max_duration_s>0&&Number.isSafeInteger(cleanup_grace_s)&&cleanup_grace_s>0&&max_duration_s+cleanup_grace_s<=14400,'WORKFLOW_BUDGET');
 if(!standaloneSkill){
 need(commander?.kind==='openclaw'&&commander.skill?.version&&files[commander.skill?.entry]
  &&Number.isSafeInteger(commander.timeout_s)&&commander.timeout_s>0&&commander.timeout_s<=300,'COMMANDER');
 const skill=file(sourceRoot,commander.skill.entry,files[commander.skill.entry]).toString('utf8');
 need(new RegExp('(?:^|\\n) *(?:version|version:)').test(skill)&&skill.includes(commander.skill.version),'COMMANDER_VERSION');
 }
 const step_spec=`plans/${w.payload.key}.steps.json`;need(files[step_spec],'STEP_SPEC');
 validators.workflow={entry,timeout_s:30,acceptance:{ref:`workflow-definition:${w.id}#acceptance`}};
 // cleanup is also an Activity key: retain its original AV A4 acceptance
 // for both per-Activity validation and the aggregate cleanup scope.
 const remote=phoneExecution?validatePhoneExecution(phoneExecution,{sourceCommit:d.source_commit,workflow:w.payload.key,resources}):null;
 need(!remote||target==='mmv'&&primaryHost==='official-child-v1','PHONE_PEER_WORKER');
 const template={...f,...(primaryHost?{execution_mode:'agent',primary_host:primaryHost}:{}),public_pg:preflightPgLockIdentity({runtimeRoot:sourceRoot})};
 if(primaryHost){for(const key of ['agent_input','native_claim','native_task_lease','execution_transport','max_turns'])delete template[key];}
 const domainEnv=clone(env);delete domainEnv.ZJ_ADB_HOST_CONFIG;
 if(remote){template.phone_peer_ssh=freezePhonePeerSsh();template.phone_execution=remote;for(const key of ['discovery_phone_scope','collection_phone_scope','preflight_profile'])if(remote.snapshot[key])template[key]=clone(remote.snapshot[key]);}
 if(!remote&&w.payload.key!=='douyin_comment_scoring')template.preflight_profile=freezePreflightProfile({env:{...env,P:resources.profile,SERIAL:resources.serial}});
 if(w.payload.key!=='douyin_comment_scoring'){
  const scope=template.discovery_phone_scope||template.collection_phone_scope||template.outreach_phone_scope;
  if(scope){
   domainEnv.DOUYIN_ADB_PORT=scope.policy.endpoint.split(':').at(-1);domainEnv.ADB_SERVER_SOCKET=scope.policy.endpoint;
   if(target==='mmv'&&!remote)domainEnv.LEADGEN_MMV_DEVICE_RUNTIME='1';else delete domainEnv.LEADGEN_MMV_DEVICE_RUNTIME;
   // 构建时只验证原record视图；运行时仍须fresh Brain审核及完整源码兼容准入。
   if(standaloneSkill&&template.epoch_source_compatibility!==undefined)need(UUID.test(scope.task_id||''),'COMPATIBILITY_TASK');
   const cloudSuccessor=isCloudEpochSourceCompatibility(template.epoch_source_compatibility);
   if(cloudSuccessor)need(!standaloneSkill&&!primaryHost&&!remote
    &&template.epoch_source_compatibility.receipt.candidate_manifest_sha256===digest(files),'COMPATIBILITY_SOURCE');
   const recordScope=standaloneSkill?epochCompatibilityRecordScope({...template,standalone_skill:{protocol:'codex-exec-v1',task_id:scope.task_id}})
    :cloudSuccessor?epochCompatibilityRecordScope(template):scope;
   const route=remote?null:freezePublicPreflightRoute({root:sourceRoot,files,scope:recordScope});
   if(route){need(same(route,scope.policy_binding),'SCOPE_ROUTE_BINDING');template.public_preflight_route=route;}
  }
 }
 const profile={cwd:sourceRoot,cleanup_required:cleanup.length>0,resources:cleanup.length?[clone(resources)]:[],files,metadata,preconditions,validators,...(standaloneSkill?{}:{commander:clone(commander)}),
  contract:{...clone(w.payload.contract),workflow:w.payload.key,activities},domain_adapter:{protocol:standaloneSkill?'codex-skill-tools/v1':'workflow-domain/v1',entry,export_name:standaloneSkill?'startStandaloneSkillRuntime':'createWorkflowDomain',budget:{max_duration_s,cleanup_grace_s},
   config:{workflow_key:w.payload.key,execution_mode:executionMode,...(standaloneSkill?{standalone_skill:clone(standaloneSkill)}:{}),...(executionMode==='agent'?{primary_host:primaryHost??(f.execution_transport==='raw-model-v1'?'raw-model-v1':'official-child-v1')}:{}),resources:clone(resources),...(remote?{phone_execution:remote,phone_peer_ssh:template.phone_peer_ssh}:{}),company:clone(company),env:domainEnv,step_spec,snapshot:template}}};
 const profile_sha256=digest(profile);
 const definition={release_id:r.id,observation_id:d.observation_id,workflow_id:w.payload.workflow_id,workflow_definition_version_id:w.id,snapshot_sha256:w.payload_sha256,runtime_snapshot_sha256,expected_path};
 const route={machine_id:resources.machine,profile_sha256};
 return {profile,profile_sha256,definition,route,worker_config:{schema_version:1,profiles:{[profileId]:profile}},brain_profiles:{profiles:{[profileId]:route}}};
}
