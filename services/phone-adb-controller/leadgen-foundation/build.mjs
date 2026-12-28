// Offline packaging of the profile revisions actually declared by registered workflow sources.
import fs from 'node:fs';import path from 'node:path';import {execFileSync} from 'node:child_process';import {fileURLToPath} from 'node:url';import {parse} from 'yaml';
import {hash,canonical,need} from './context.mjs';import {relative} from './freeze.mjs';
import {validateLeadgenVerification} from '../../../scripts/product-map/leadgen-verification.mjs';
import {contractsDigest} from '../../../scripts/product-map/contracts-lib.mjs';
import {partitionFoundationBindings} from '../../../scripts/product-map/foundation-host-bindings.mjs';
import {workflowPins,skillOwner,resolvePinnedSkill} from '../deployment-fixed-source.mjs';
import {verifyAgentProfile} from './profile-contract.mjs';
import {registeredProfilePath, verifyRegisteredProfile} from '../registered-activity/profile-definition.mjs';
// definition.mjs 计算自身校验值时还会读取 activity.mjs。
const verificationFiles=[
 'workflow-verification/scripts/local.mjs','workflow-verification/scripts/originals.mjs',
 'activity-authoring/scripts/definition.mjs','activity-authoring/scripts/activity.mjs',
];
const PREFIX='services/phone-adb-controller/leadgen-foundation';
const REPO='perfectuser21/zenithjoy-workspace',SKILLS='perfectuser21/zenithjoy-skills',SKILL_PREFIX='services/phone-adb-controller/skills/';
export const WORKFLOWS={'101':'douyin_video_discovery','102':'douyin_video_processing','103':'douyin_comment_scoring','104':'douyin_lead_outreach'};
const git=(root,args)=>execFileSync('git',['--no-replace-objects','-C',root,...args],{maxBuffer:10*1024*1024});
const read=(root,revision,p)=>git(root,['show',revision+':'+relative(p)]);
function repoIdentity(root,expected){
 const remote=git(root,['remote','get-url','origin']).toString().trim();
 need([`https://github.com/${expected}`,`https://github.com/${expected}.git`,`git@github.com:${expected}`,`git@github.com:${expected}.git`].includes(remote),'BUILD_REPO');
}
export const LIGHTWEIGHT_101={
 key:'douyin_video_discovery_lightweight',
 definitionPath: PREFIX+'/sources/101-lightweight.json',
 profilePath: PREFIX+'/profiles/101-lightweight.json',
};
export const SINGLE_CHECK_101={
 key:'douyin_video_discovery_single_check',
 definitionPath: PREFIX+'/sources/101-single-check.json',
 profilePath: PREFIX+'/profiles/101-single-check.json',
};
export function verifySingleCheck101Policy(profile){
 need(profile.leadgen.checker_policy==='workflow_preflight_once'&&profile.leadgen.discovery_variant===undefined,'BUILD_SINGLE_CHECK_PROFILE');
 const phases=Object.fromEntries(Object.entries(profile.skill_runtime.activities).map(([key,activity])=>[key,activity.checker?.phase_policy??null]));
 need(canonical(phases)===canonical({preflight:null,collect_videos:'completion_with_inputs',cleanup:'completion_with_inputs'}),'BUILD_SINGLE_CHECK_PROFILE');
}
function readonly104Revision(repoRoot,head){
 const pin=JSON.parse(read(repoRoot,head,'product-map/contracts/variants/douyin_lead_outreach.readonly.json'));
 const revision=pin?.revision,key=WORKFLOWS['104'];
 need(typeof revision==='string'&&/^[a-f0-9]{40}$/.test(revision)&&Object.keys(pin).length===1,'BUILD_READONLY_REVISION');
 git(repoRoot,['merge-base','--is-ancestor',revision,head]);
 const current=workflowPins(repoRoot,head)[key];
 need(current&&workflowPins(repoRoot,revision)[key]===current,'BUILD_READONLY_SOURCE');
 return revision;
}
export function buildFoundationBundle({repoRoot,skillsRepo,outputRoot,lightweight101=false,singleCheck101=false,readonly104=false,workflowKeys}){
 repoIdentity(repoRoot,REPO);repoIdentity(skillsRepo,SKILLS);
 need(git(repoRoot,['status','--porcelain','--untracked-files=normal']).length===0,'BUILD_DIRTY');
 const head=git(repoRoot,['rev-parse','HEAD']).toString().trim();need(/^[a-f0-9]{40}$/.test(head),'BUILD_REVISION');
 need(path.isAbsolute(outputRoot)&&!fs.existsSync(outputRoot),'BUILD_TARGET');
 need(!readonly104||(!workflowKeys&&!lightweight101&&!singleCheck101),'BUILD_READONLY_VARIANT');
 const revision=readonly104?readonly104Revision(repoRoot,head):head;
 const selected=readonly104?[WORKFLOWS['104']]:workflowKeys??Object.values(WORKFLOWS);
 const contractPathFor=key=>`product-map/contracts/${key}.yaml`;
 need(Array.isArray(selected)&&selected.length>0&&selected.length<=100&&new Set(selected).size===selected.length&&selected.every(key=>typeof key==='string'&&/^[a-z][a-z0-9_]{0,99}$/.test(key)),'BUILD_WORKFLOW_KEYS');
 need(!workflowKeys||!lightweight101&&!singleCheck101,'BUILD_DISCOVERY_VARIANT');
 const authority=Object.create(null);
 function loadAuthority(key){
  if(Object.hasOwn(authority,key))return;
  need(/^[a-z][a-z0-9_]{0,99}$/.test(key)&&Object.keys(authority).length<100,'BUILD_ACTIVITY_REF');
  const doc=parse(read(repoRoot,revision,contractPathFor(key)).toString());
  if(readonly104)need(doc.contract_key===key&&canonical(doc.activities.map(a=>a.key))===canonical(['preflight','cleanup']),'BUILD_READONLY_STEPS');
  authority[key]=doc;
  for(const slot of doc.activities)if(slot.ref)loadAuthority(slot.ref.split('.')[0]);
 }
 selected.forEach(loadAuthority);
 if(readonly104){
  const key=WORKFLOWS['104'];
  const generated=JSON.parse(read(repoRoot,revision,'product-map/generated/contracts.json'));
  const expected=contractsDigest({contracts:authority,objectTypes:{}});
  need(canonical(generated.capabilities[key])===canonical(expected.capabilities[key]),'BUILD_READONLY_DIGEST');
 }
 need(!(lightweight101&&singleCheck101),'BUILD_DISCOVERY_VARIANT');
 const variant=lightweight101?LIGHTWEIGHT_101:singleCheck101?SINGLE_CHECK_101:null;
 const independent=variant?JSON.parse(read(repoRoot,revision,variant.definitionPath).toString()):null;
 if(independent)need(independent.key===variant.key&&independent.workflow===WORKFLOWS['101'],'BUILD_LIGHTWEIGHT_DEFINITION');
 const targets=independent?[['101',WORKFLOWS['101']]]:selected.map(key=>[Object.keys(WORKFLOWS).find(id=>WORKFLOWS[id]===key)??key,key]);
 const files=new Map(),origins={},workflows=[],revisions=new Set([revision]);
 const add=(sourceRevision,name,bytes,origin,kind=name.endsWith('/SKILL.md')?'skill':'code')=>{relative(name);need(bytes.length<=1024*1024,'BUILD_FILE_SIZE');const key=sourceRevision+':'+name;
  if(files.has(key))need(files.get(key).bytes.equals(bytes)&&files.get(key).kind===kind,'BUILD_COLLISION');else files.set(key,{revision:sourceRevision,name,bytes,kind});origins[key]=origin;};
 const locks=new Map(),bindingCache=new Map();
 function sources(commit){
  if(!locks.has(commit)){
   const lock=JSON.parse(read(repoRoot,commit,'.skills-source.json'));
   need(lock.version===1&&lock.repository===SKILLS&&lock.profile==='zenithjoy'&&typeof lock.revision==='string'&&/^[a-f0-9]{40}$/.test(lock.revision),'BUILD_SKILL_LOCK');
   locks.set(commit,{lock,pins:workflowPins(repoRoot,commit)});
  }
  return locks.get(commit);
 }
 function skillFile(commit,name){
  const {lock,pins}=sources(commit),pin=pins[skillOwner(name)];
  if(pin){
   const resolvedRevision=commit===revision?pin:lock.revision;
   return {...resolvePinnedSkill(skillsRepo,{...lock,revision:resolvedRevision},name),resolvedRevision,sourceRepo:SKILLS};
  }
  const catalog=JSON.parse(read(skillsRepo,lock.revision,'distribution/catalog.json'));
  need(catalog.version===1&&Array.isArray(catalog.profiles?.zenithjoy?.files),'BUILD_SKILL_CATALOG');
  const matches=catalog.profiles.zenithjoy.files.filter(x=>x.path===name);
  need(matches.length===1,'BUILD_SKILL_ALIAS');
  const sourcePath=matches[0].source,bytes=read(skillsRepo,lock.revision,sourcePath);
  need(hash(bytes)===matches[0].sha256,'BUILD_SOURCE_DRIFT');
  return {bytes,sourcePath,resolvedRevision:lock.revision,sourceRepo:SKILLS};
 }
 function installBinding(b){
  need(b&&['code','skill'].includes(b.kind)&&b.repo===REPO,'BUILD_BINDING');
  const sourceRevision=b.revision==='contract'?revision:b.revision;need(/^[a-f0-9]{40}$/.test(sourceRevision??''),'BUILD_BINDING_REVISION');relative(b.path);
  const id=[b.kind,sourceRevision,b.path].join(':');let item=bindingCache.get(id);
  if(!item){
   item=b.kind==='skill'?skillFile(sourceRevision,b.path):{bytes:read(repoRoot,sourceRevision,b.path),sourcePath:b.path,resolvedRevision:sourceRevision,sourceRepo:REPO};
   bindingCache.set(id,item);
  }
  const digest='sha256:'+hash(item.bytes);need((b.digest===undefined||b.digest===digest)&&(b.sha256===undefined||b.sha256===digest.slice(7)),'BUILD_BINDING_DIGEST');
  revisions.add(sourceRevision);add(sourceRevision,b.path,item.bytes,{repo:item.sourceRepo,revision:item.resolvedRevision,path:item.sourcePath,digest},b.kind);
  return {kind:b.kind,repo:REPO,revision:sourceRevision,path:b.path,digest};
 }
 const current=sources(revision);
 if(!variant)for(const [key,document] of Object.entries(authority)){
  const ref=document.runtime?.profile_ref;
  if(ref||readonly104)need(/^[a-f0-9]{40}$/.test(ref?.revision??''),'BUILD_RUNTIME');
  if(readonly104)git(repoRoot,['merge-base','--is-ancestor',ref.revision,revision]);
  if(!readonly104&&!current.pins[key]&&(!ref||!sources(ref.revision).pins[key]))continue;
  need(ref?.path===registeredProfilePath(key)&&document.contract_key===key,'BUILD_SKILL_OWNER');
  partitionFoundationBindings({
   document,repoRoot,read:name=>read(repoRoot,revision,name),
   sources:{pins:current.pins,cache:skillsRepo,read:name=>skillFile(revision,name).bytes},
   resolveDocument:owner=>authority[owner],
  });
 }
 for(const [workflow,key]of targets){
  const contractPath=variant?.definitionPath??contractPathFor(key);
  const contract=independent??authority[key],runtime=contract.runtime,ref=runtime?.profile_ref;
  const registered=!variant&&ref?.path===registeredProfilePath(key);
  const profilePath=registered?registeredProfilePath(key):variant?.profilePath??`${PREFIX}/profiles/${workflow}.json`;
  need(runtime?.kind==='commander-foundation-v1'&&ref?.repo===REPO&&ref.path===profilePath&&/^[a-f0-9]{40}$/.test(ref.revision??'')&&/^sha256:[a-f0-9]{64}$/.test(ref.digest??''),'BUILD_RUNTIME');
  const profileRevision=ref.revision,bytes=read(repoRoot,profileRevision,profilePath);need('sha256:'+hash(bytes)===ref.digest,'BUILD_PROFILE_DIGEST');
  const document=JSON.parse(bytes),profile=document.profile;
  const method=registered?profile.skill_source:{repository:profile.leadgen?.method_repository,revision:profile.leadgen?.method_revision};
  // Independent variants retain the contract against which their immutable profile was published.
  const documents=variant?Object.fromEntries(Object.values(WORKFLOWS).map(name=>[name,parse(read(repoRoot,profileRevision,'product-map/contracts/'+name+'.yaml').toString())])):authority;
  (registered?verifyRegisteredProfile:verifyAgentProfile)(document,{documents,workflow:key});revisions.add(profileRevision);
  need(document.schema_version===1&&document.contract.workflow===key&&(registered||profile.leadgen.workflow===workflow)&&method.repository===SKILLS,'BUILD_PROFILE');
  if(independent)need((lightweight101?profile.leadgen.discovery_variant==='lightweight-host-script-v1':profile.leadgen.checker_policy==='workflow_preflight_once')
    &&canonical(document.contract.activities.map(a=>a.key))===canonical(independent.activities.map(a=>a.key)),'BUILD_LIGHTWEIGHT_PROFILE');
  if(singleCheck101)verifySingleCheck101Policy(profile);
  const {lock,pins}=sources(profileRevision);
  const pinned=!variant&&(pins[key]||current.pins[key]);
  need(method.revision===lock.revision,'BUILD_METHOD_UNREGISTERED');
  const entries=Object.entries(profile.files);need(entries.length>0&&entries.length<=200,'BUILD_FILE_LIMIT');let size=bytes.length;
  const implementation_bindings=[{kind:'code',repo:REPO,path:profilePath,revision:profileRevision,digest:ref.digest}];
  for(const [name,digest]of entries){
   const kind=name.startsWith(SKILL_PREFIX)?'skill':'code';
   implementation_bindings.push(installBinding({kind,repo:REPO,path:name,revision:profileRevision,digest:'sha256:'+digest}));
   size+=files.get(profileRevision+':'+name).bytes.length;
   const owner=skillOwner(name);
   if(registered&&!pinned&&owner&&owner!==key&&pins[owner]!==current.pins[owner])
    need(hash(skillFile(revision,name).bytes)===digest,'BUILD_SHARED_SKILL_DRIFT');
  }
  const index=registered&&profile.workflow_agent?.support_files?.find(name=>name.endsWith('/references/activity-methods.json'));
  if(index){
   const id=profileRevision+':'+index;
   const manifest=JSON.parse(files.get(id).bytes);
   if(validateLeadgenVerification(manifest).length){
    const origin=origins[id];
    need(manifest.workflow_key===key&&origin.repo===SKILLS&&origin.revision===method.revision,'BUILD_VERIFICATION_SOURCE');
    for(const name of verificationFiles){
     const source=read(skillsRepo,origin.revision,name);
     add(profileRevision,name,source,{repo:SKILLS,revision:origin.revision,path:name,digest:'sha256:'+hash(source)});
     size+=source.length;
    }
   }
  }
  need(size<=8*1024*1024,'BUILD_BYTES_LIMIT');add(profileRevision,profilePath,bytes,{repo:REPO,revision:profileRevision,path:profilePath,digest:ref.digest});
  const schemaPath=registered?contract.input_schema?.$ref:`${PREFIX}/schemas/${workflow}.json`;
  const input_schema=JSON.parse(read(repoRoot,profileRevision,schemaPath));need(canonical(input_schema)===canonical(runtime.input_schema),'BUILD_INPUT_SCHEMA');
  workflows.push({workflow,key:independent?.key??key,implementation_bindings,contract_source:{repo:REPO,path:contractPath,revision},runtime});
 }
 // The existing publisher checks every definition binding, including business files at B.
 // Resolve only the four fixed contract documents and their explicit shared Activity refs.
 const documents=new Map(workflows.map(w=>[w.key,parse(read(repoRoot,revision,w.contract_source.path).toString())]));
 const resolveActivity=(owner,activity,trail=[])=>{
  if(!activity.ref)return activity;
  need(typeof activity.ref==='string'&&/^[\w-]+\.[\w-]+$/.test(activity.ref)&&!trail.includes(activity.ref),'BUILD_ACTIVITY_REF');
  const [key,slot]=activity.ref.split('.'),matches=(documents.get(key)??authority[key])?.activities?.filter(a=>(a.key??a.ref?.split('.')[1])===slot)??[];
  need(matches.length===1,'BUILD_ACTIVITY_REF');return resolveActivity(key,matches[0],[...trail,activity.ref]);
 };
 const visit=value=>[...(value.implementation_bindings??[]),...(value.runtime?.kind?[value.runtime]:[]),...(value.implementation?.kind?[value.implementation]:[]),...(value.steps??[]).flatMap(visit)];
 for(const w of workflows){
  const declared=(documents.get(w.key).activities??[]).flatMap(a=>visit(resolveActivity(w.key,a)));
  w.definition_bindings=declared.map(installBinding);
  if(independent)need(w.implementation_bindings.every(item=>w.definition_bindings.some(binding=>canonical(binding)===canonical(item))),'BUILD_LIGHTWEIGHT_BINDINGS');
 }
 need([...files.values()].reduce((n,f)=>n+f.bytes.length,0)<=64*1024*1024,'BUILD_PUBLISH_BYTES_LIMIT');
 // Validate every declared source before writing. This does not register, activate or publish anything.
 fs.mkdirSync(outputRoot,{mode:0o700});
 for(const {name,bytes,revision:sourceRevision}of files.values()){
  const file=path.join(outputRoot,REPO,sourceRevision,name);fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});fs.writeFileSync(file,bytes,{flag:'wx',mode:0o600});
 }
 const components=[...[...revisions].map(revision=>({kind:'repo',repo:REPO,revision})),...[...files.values()].map(({name,bytes,revision,kind})=>({kind,repo:REPO,revision,path:name,digest:'sha256:'+hash(bytes)}))];
 const receipt={schema:'leadgen-foundation-bundle/v1',status:'built_not_registered',repo:REPO,revision,workflows,components,source_origins:origins};
 fs.writeFileSync(path.join(outputRoot,'bundle.json'),JSON.stringify(receipt,null,2)+'\n',{flag:'wx',mode:0o600});return receipt;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const [repoRoot,skillsRepo,outputRoot,...rest]=process.argv.slice(2);
 const keys=rest[0]==='--workflow'?rest.slice(1):undefined;
 need(repoRoot&&skillsRepo&&outputRoot&&(keys?.length||rest.length===0||rest.length===1&&['--lightweight-101','--single-check-101','--readonly-104'].includes(rest[0])),'BUILD_USAGE');
 const result=buildFoundationBundle({repoRoot:path.resolve(repoRoot),skillsRepo:path.resolve(skillsRepo),outputRoot:path.resolve(outputRoot),lightweight101:rest[0]==='--lightweight-101',singleCheck101:rest[0]==='--single-check-101',readonly104:rest[0]==='--readonly-104',workflowKeys:keys});
 console.log(JSON.stringify({status:result.status,revision:result.revision,workflows:result.workflows.map(w=>w.key),components:result.components.length}));
}
