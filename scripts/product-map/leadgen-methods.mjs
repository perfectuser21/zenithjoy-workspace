import {validateLeadgenVerification} from './leadgen-verification.mjs';
import {workflowPins} from '../../services/phone-adb-controller/deployment-fixed-source.mjs';
import {registeredProfilePath} from '../../services/phone-adb-controller/registered-activity/profile-definition.mjs';
import {businessSkillRevision, partitionFoundationBindings, workflowSources} from './foundation-host-bindings.mjs';
import {readFileSync,writeFileSync,lstatSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {resolve,join,posix} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parse} from 'yaml';
import {readImplementationSource} from '../ci/implementation-skill-source.mjs';

const repository='perfectuser21/zenithjoy-workspace';
const prefix='services/phone-adb-controller/';
export const LOCK_PATH='product-map/contracts/leadgen-activity-methods.lock.json';
const owners=['douyin_video_discovery','douyin_video_processing','douyin_comment_scoring','douyin_lead_outreach'];
const slots=[['douyin_video_processing.preflight','douyin_video_discovery.collect_videos','douyin_video_processing.cleanup'],['preflight','dedup','qualification','collection','cleanup'].map(k=>owners[1]+'.'+k),['scoring','mark_leads'].map(k=>owners[2]+'.'+k),['preflight','send_dm','write_back','cleanup'].map(k=>owners[3]+'.'+k)];
const outreach=owners[3],readonlySkill='douyin-leadgen-104-readonly';
const readonlySlots=['preflight','cleanup'].map(k=>outreach+'.'+k);
const canonical=x=>Array.isArray(x)?x.map(canonical):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,canonical(x[k])])):x;
const same=(a,b)=>JSON.stringify(canonical(a))===JSON.stringify(canonical(b));
const digest=x=>createHash('sha256').update(typeof x==='string'||Buffer.isBuffer(x)?x:JSON.stringify(canonical(x))).digest('hex');
const fail=(code,detail)=>{throw new Error(code+(detail?': '+detail:''));};
function safePath(path){if(typeof path!=='string'||path.startsWith('/')||path.includes('\\')||path.split('/').some(s=>!s||s==='.'||s==='..'))fail('METHOD_PATH_INVALID',String(path));return path;}
function version(v){if(typeof v!=='string'||! /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(v))fail('METHOD_VERSION_INVALID',String(v));const parts=v.split('.').map(Number);if(!parts.every(Number.isSafeInteger))fail('METHOD_VERSION_INVALID',v);return parts;}
export function advanced(now,old){const a=version(now),b=version(old);for(let i=0;i<3;i++)if(a[i]!==b[i])return a[i]>b[i];return false;}
function front(text,path){const m=text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);if(!m)fail('SKILL_FRONTMATTER_MISSING',path);return parse(m[1]);}
function reader(root){return path=>{safePath(path);let current=root;for(const part of path.split('/')){current=join(current,part);if(lstatSync(current).isSymbolicLink())fail('METHOD_SYMLINK_REJECTED',path);}return readFileSync(current);};}
function json(read,path){return JSON.parse(read(path).toString());}
function optional(read,path){try{return read(path);}catch(e){if(e.code==='ENOENT'||e.status===128)return null;throw e;}}
function linkedFiles(text,path){return [...text.matchAll(/\[[^\]]*\]\(([^\s)#]+)(?:#[^\s)]*)?\)/g)].map(m=>m[1]).filter(p=>! /^[a-z]+:/i.test(p)&&!p.startsWith('#')).map(p=>safePath(posix.normalize(posix.join(posix.dirname(path),p))));}
function skill(read,path,name){
  safePath(path);const bytes=read(path),text=bytes.toString(),f=front(text,path),v=f.metadata?.version??f.version;version(v);
  if(f.name!==name)fail('SKILL_NAME_MISMATCH',path);
  const declared=f.metadata?.support_files??[];if(!Array.isArray(declared)||new Set(declared).size!==declared.length)fail('SKILL_SUPPORT_FILES_INVALID',path);
  // Parent Workflow and full contract links are context, not this method's body.
  // Only declared support and links inside this Skill directory form its closure.
  const inside=p=>p.startsWith(posix.dirname(path)+'/');
  const pending=[...declared.map(safePath),...linkedFiles(text,path).filter(inside)],seen=new Set([path]),support=[];
  while(pending.length){const p=pending.shift();if(seen.has(p))continue;seen.add(p);const b=read(p);support.push({path:p,sha256:digest(b)});if(p.endsWith('.md'))pending.push(...linkedFiles(b.toString(),p).filter(inside));}
  support.sort((a,b)=>a.path.localeCompare(b.path));
  return {record:{name,version:v,path,sha256:digest(bytes),support_files:support,content_digest:digest({sha256:digest(bytes),support_files:support})},front:f,text};
}

/** Offline source declaration only. No Activity executor, phone or fallback call. */
export function collectMethods(root,{read:raw=reader(root),historical=false,base,skillSource}={}){
  const sources=workflowSources(root,raw,base,skillSource);
  const {read}=sources;
  const docs=Object.fromEntries(owners.map(key=>[key,parse(read('product-map/contracts/'+key+'.yaml').toString())]));
  const readonly=docs[outreach].implementation?.foundation_registration?.workflow_agent?.workflow_skill===prefix+'skills/'+readonlySkill+'/SKILL.md';
  const layout=readonly?slots.with(3,readonlySlots):slots;
  const activities={},workflows={};
  for(let i=0;i<owners.length;i++){
    const owner=owners[i],doc=docs[owner],methodBindings=partitionFoundationBindings({document:doc,repoRoot:root,read,sources,historical,resolveDocument:key=>docs[key]});
    if(doc.contract_key!==owner)fail('ACTIVITY_OWNER_INVALID',owner);
    const actual=doc.activities.map(a=>a.ref||owner+'.'+a.key);
    if(!same(actual,layout[i]))fail('ACTIVITY_SLOT_LAYOUT_MISMATCH',owner);
    const pin=sources.pins[owner];
    const revision=businessSkillRevision(doc,pin,pin && json(read,'.skills-source.json').revision);
    for(const a of doc.activities.filter(a=>!a.ref)){
      const ref=owner+'.'+a.key,bindings=methodBindings.get(a.key),methods=bindings?.filter(b=>b.kind==='skill');
      if(methods?.length!==1)fail('ACTIVITY_METHOD_BINDING_INVALID',ref);
      const b=methods[0],name='douyin-leadgen-activity-'+(101+i)+'-'+a.key.replaceAll('_','-'),path=prefix+'skills/'+name+'/SKILL.md';
      if(b.repo!==repository||b.revision!==revision||b.name!==name||b.path!==path)fail('ACTIVITY_METHOD_BINDING_INVALID',ref);
      const s=skill(read,path,name);version(a.version);
      if(s.front.metadata?.activity_ref!==ref||s.front.metadata?.activity_version!==a.version)fail('ACTIVITY_METHOD_CONTRACT_MISMATCH',ref);
      if(b.version!==s.record.version)fail('ACTIVITY_METHOD_VERSION_MISMATCH',ref);
      const registered=doc.runtime?.profile_ref?.path==='services/phone-adb-controller/registered-activity/profiles/'+owner+'.json';
      if(!historical&&registered&&s.front.metadata?.instruction_dependencies!=='self-contained')fail('ACTIVITY_SELF_CONTAINED_METHOD_REQUIRED',ref);
      if(s.front.metadata?.instruction_dependencies==='self-contained'){
        if(s.front.metadata.method_role!=='single-activity'||!['执行上下文与工具边界','输入与交付','操作','成功条件','副作用','结果与验收'].every(h=>s.text.includes('## '+h+'\n')))fail('ACTIVITY_SELF_CONTAINED_METHOD_INVALID',ref);
      }else if(!Array.isArray(s.front.metadata?.support_files)||!s.front.metadata.support_files.includes(prefix+'skills/leadgen-activity-execution.md'))fail('ACTIVITY_SHARED_POLICY_MISSING',ref);
      const code=bindings.filter(b=>b.kind==='code').map(b=>{if(b.repo!==repository||b.revision!=='contract')fail('CODE_BINDING_SOURCE_INVALID',ref);return {...b,sha256:digest(read(safePath(b.path)))};});
      if(registered&&code.length)fail('ACTIVITY_BUSINESS_CODE_REJECTED',ref);
      if(!registered&&!code.length)fail('CODE_BINDING_MISSING',ref);
      const contract={...a};delete contract.implementation_bindings;
      activities[ref]={activity_version:a.version,contract_digest:digest(contract),method_version:s.record.version,skill:s.record,code_bindings:code,code_digest:digest(code)};
    }
  }
  for(let i=0;i<owners.length;i++){
    const owner=owners[i],doc=docs[owner],name=owner===outreach&&readonly?readonlySkill:'douyin-leadgen-'+(101+i);
    const dir=prefix+'skills/'+name+'/';
    const business=skill(read,dir+'SKILL.md',name),commanderPath=prefix+'commander/skills/wf-'+owner+'/SKILL.md',commander=skill(read,commanderPath,'wf-'+owner);
    if(doc.commander_skill?.name!==commander.record.name||doc.commander_skill?.version!==commander.record.version)fail('COMMANDER_BINDING_MISMATCH',owner);
    const dependencyPath=dir+'references/activity-methods.json',dependency=json(read,dependencyPath);
    const expected=layout[i].map(ref=>{const a=activities[ref];return {activity_ref:ref,skill_name:a.skill.name,skill_version:a.method_version,skill_path:a.skill.path};});
    const businessDependency={...dependency};
    delete businessDependency.verification;
    if(!same(businessDependency,{workflow_key:owner,activities:expected}))fail('WORKFLOW_METHOD_DEPENDENCY_MISMATCH',owner);
    validateLeadgenVerification(dependency);
    if(!business.text.includes('references/activity-methods.json')||!commander.text.includes('references/activity-methods.json'))fail('WORKFLOW_METHOD_DEPENDENCY_UNREFERENCED',owner);
    workflows[owner]={workflow_skill:business.record,commander_skill:commander.record,dependency_file:{path:dependencyPath,sha256:digest(read(dependencyPath))},activities:expected};
  }
  return {schema_version:1,activities,workflows};
}

function validateAssessment(a,old,ref){
  const c=a.code_compatibility;
  if(!c||c.kind!=='internal_compatible'||typeof c.reason!=='string'||c.reason.trim().length<12||typeof c.reviewed_by!=='string'||!c.reviewed_by.trim()||!/^[a-f0-9]{64}$/.test(c.previous_code_digest)||old&&c.previous_code_digest!==old.code_digest||c.current_code_digest!==a.code_digest)fail('CODE_COMPATIBILITY_REQUIRED',ref);
  if(!same(Object.keys(c).sort(),['kind','reason','reviewed_by','previous_code_digest','current_code_digest'].sort()))fail('CODE_COMPATIBILITY_INVALID',ref);
}
function validateMethodAssessment(a,old,ref){
  const c=a.method_compatibility;
  if(!c||c.kind!=='contract_preserving'||typeof c.reason!=='string'||c.reason.trim().length<12||typeof c.reviewed_by!=='string'||!c.reviewed_by.trim()||!/^[a-f0-9]{64}$/.test(c.previous_skill_digest)||old&&c.previous_skill_digest!==old.skill.content_digest||c.current_skill_digest!==a.skill.content_digest||c.contract_digest!==a.contract_digest)fail('METHOD_COMPATIBILITY_REQUIRED',ref);
  if(!same(Object.keys(c).sort(),['kind','reason','reviewed_by','previous_skill_digest','current_skill_digest','contract_digest'].sort()))fail('METHOD_COMPATIBILITY_INVALID',ref);
}
export function verifyRollbackSource(root,rollback,pin,base){
  const {workflow,workspace}=rollback;
  if(!same(Object.keys(rollback).sort(),['workflow','workspace'])||typeof workflow!=='string'
    ||typeof workspace!=='string'||!/^[a-f0-9]{40}$/.test(workspace)||!pin)fail('ROLLBACK_TARGET_INVALID');
  const git=(...args)=>execFileSync('git',['--no-replace-objects','-C',root,...args],{stdio:'pipe'});
  git('merge-base','--is-ancestor',workspace,base);
  if(workflowPins(root,base)[workflow]===pin)fail('ROLLBACK_UNCHANGED',workflow);
  const pins=workflowPins(root,workspace);
  if(!Object.hasOwn(pins,workflow)||pins[workflow]!==pin)fail('ROLLBACK_PIN_MISMATCH',workflow);
  const path=registeredProfilePath(workflow),bytes=git('show',workspace+':'+path);
  const ref=parse(git('show',workspace+':product-map/contracts/'+workflow+'.yaml').toString()).runtime.profile_ref;
  const {profile,contract}=JSON.parse(bytes);
  if(contract.workflow!==workflow||profile.skill_source?.revision!==pin||ref.repo!==repository||
    profile.skill_source.repository!=='perfectuser21/zenithjoy-skills'||ref.path!==path||!/^[a-f0-9]{40}$/.test(ref.revision)||
    ref.digest!=='sha256:'+digest(bytes)||!git('show',ref.revision+':'+path).equals(bytes))fail('ROLLBACK_PROFILE_MISMATCH',workflow);
  return JSON.parse(git('show',workspace+':'+LOCK_PATH));
}

export function canReuseRollbackAssessment(previous,current){
  return previous.method_compatibility?.previous_skill_digest===current.skill.content_digest;
}

function evolution(now,before,readBase,restored){
  for(const [ref,a] of Object.entries(now.activities)){
    const old=before?.activities?.[ref];if(!old)continue;
    const contractChanged=a.contract_digest!==old.contract_digest;
    if(contractChanged&&!advanced(a.activity_version,old.activity_version))fail('ACTIVITY_CONTRACT_VERSION_NOT_ADVANCED',ref);
    const methodChanged=a.skill.content_digest!==old.skill.content_digest||a.method_version!==old.method_version||a.activity_version!==old.activity_version||contractChanged;
    const restoredMethod=restored && ref.startsWith(now.rollback.workflow+'.') && restored.activities[ref];
    if(restoredMethod){
      if(contractChanged||a.code_digest!==old.code_digest||!same(a.skill,restoredMethod.skill)||
        (methodChanged&&!advanced(old.method_version,a.method_version))||
        a.contract_digest!==restoredMethod.contract_digest)fail('ROLLBACK_METHOD_MISMATCH',ref);
      continue;
    }
    if(methodChanged&&!advanced(a.method_version,old.method_version))fail('SKILL_VERSION_NOT_ADVANCED',ref);
    if(!methodChanged&&a.code_digest!==old.code_digest)validateAssessment(a,old,ref);
    if(a.method_version!==old.method_version&&!advanced(a.method_version,old.method_version))fail('SKILL_VERSION_NOT_ADVANCED',ref);
  }
  for(const [key,w] of Object.entries(now.workflows)){
    const old=before?.workflows?.[key],changed=old&&!same(w.activities,old.activities);
    if(restored && key===now.rollback.workflow){
      if(!same(w,restored.workflows[key])||['workflow_skill','commander_skill'].some(field=>
        !same(w[field],old[field])&&!advanced(old[field].version,w[field].version)))fail('ROLLBACK_WORKFLOW_MISMATCH',key);
      continue;
    }
    for(const [field,code] of [['workflow_skill','WORKFLOW_SKILL_VERSION_NOT_ADVANCED'],['commander_skill','COMMANDER_SKILL_VERSION_NOT_ADVANCED']]){
      const s=w[field],prior=old?.[field];
      // Initial adoption still checks the actual old Workflow/Commander Skill,
      // rather than blessing old same-version text because no lock existed yet.
      const oldBytes=prior?null:optional(readBase,s.path);
      const priorVersion=prior?.version??(oldBytes?(front(oldBytes.toString(),s.path).metadata?.version??front(oldBytes.toString(),s.path).version):null);
      const textChanged=prior?s.content_digest!==prior.content_digest:oldBytes&&digest(oldBytes)!==s.sha256;
      if(priorVersion&&((changed||textChanged)&&!advanced(s.version,priorVersion)||s.version!==priorVersion&&!advanced(s.version,priorVersion)))fail(code,key);
    }
  }
  // Version/hash checks cannot establish semantic compatibility of natural-language methods.
  for(const [ref,a]of Object.entries(now.activities)){
    const old=before?.activities?.[ref];
    if(old&&a.contract_digest===old.contract_digest&&a.skill.content_digest!==old.skill.content_digest){
      if(restored && ref.startsWith(now.rollback.workflow+'.') && !a.method_compatibility &&
        canReuseRollbackAssessment(old,a))validateMethodAssessment(old,a,ref);
      else validateMethodAssessment(a,old,ref);
    }
  }
}

export function writeMethodsLock(root,{compatibility={},methodCompatibility={},rollback}={}){
  if(!compatibility||Array.isArray(compatibility)||typeof compatibility!=='object')fail('CODE_COMPATIBILITY_INVALID');
  if(!methodCompatibility||Array.isArray(methodCompatibility)||typeof methodCompatibility!=='object')fail('METHOD_COMPATIBILITY_INVALID');
  const current=collectMethods(root),read=reader(root),oldBytes=optional(read,LOCK_PATH),old=oldBytes?JSON.parse(oldBytes):null;
  for(const ref of Object.keys(compatibility))if(!current.activities[ref])fail('CODE_COMPATIBILITY_ACTIVITY_UNKNOWN',ref);
  for(const ref of Object.keys(methodCompatibility))if(!current.activities[ref])fail('METHOD_COMPATIBILITY_ACTIVITY_UNKNOWN',ref);
  for(const [ref,a] of Object.entries(current.activities)){
    const prior=old?.activities?.[ref];
    // Code-only review belongs to one method identity. A versioned method
    // upgrade is checked by evolution(), not by its predecessor's approval.
    const unchanged=prior&&a.method_version===prior.method_version&&a.skill.content_digest===prior.skill.content_digest&&a.activity_version===prior.activity_version&&a.contract_digest===prior.contract_digest;
    const assessment=compatibility[ref]??(unchanged?prior.code_compatibility:undefined);
    if(assessment)a.code_compatibility=assessment;
    const methodAssessment=methodCompatibility[ref]??(unchanged?prior.method_compatibility:undefined);
    if(methodAssessment){a.method_compatibility=methodAssessment;validateMethodAssessment(a,null,ref);}
  }
  if(rollback)current.rollback=rollback;
  writeFileSync(join(root,LOCK_PATH),JSON.stringify(current,null,2)+'\n');return current;
}
function readonlyBaseline(root,base,readBase,read,skillSource,before){
  const pin='product-map/contracts/variants/douyin_lead_outreach.readonly.json';
  const bytes=readBase(pin),source=JSON.parse(bytes),{revision}=source;
  if(typeof revision!=='string'||!/^[a-f0-9]{40}$/.test(revision)||Object.keys(source).length!==1||!read(pin).equals(bytes))fail('READONLY_SOURCE_DRIFT',pin);
  execFileSync('git',['--no-replace-objects','merge-base','--is-ancestor',revision,base],{cwd:root});
  const archive=path=>readImplementationSource(root,revision,path,{source:skillSource});
  const contract='product-map/contracts/'+outreach+'.yaml';
  const doc=parse(archive(contract).toString());
  const lock='.skills-source.json',pins='product-map/workflow-skill-sources.json';
  for(const path of [lock,pins]){
    if(!read(path).equals(readBase(path)))fail('READONLY_SOURCE_DRIFT',path);
  }
  const methodPin=json(readBase,pins)[outreach];
  if(!methodPin||methodPin!==json(archive,pins)[outreach])fail('READONLY_SOURCE_DRIFT',pins);
  let expected=archive(contract).toString();
  if(methodPin===json(readBase,lock).revision){
    for(const {key} of doc.activities){
      const name='\n        name: douyin-leadgen-activity-104-'+key;
      expected=expected.replace('revision: '+doc.runtime.profile_ref.revision+name,'revision: contract'+name);
    }
  }
  if(!read(contract).equals(Buffer.from(expected)))fail('READONLY_SOURCE_DRIFT',contract);
  for(const path of [doc.runtime.profile_ref.path,doc.input_schema.$ref]){
    if(!read(path).equals(archive(path)))fail('READONLY_SOURCE_DRIFT',path);
  }
  const previous=collectMethods(root,{read:archive,base:revision,skillSource});
  if(previous.workflows[outreach].workflow_skill.name!==readonlySkill)fail('READONLY_SOURCE_DRIFT',contract);
  for(const owner of owners.slice(0,3)){
    if(!same(previous.workflows[owner],before.workflows[owner]))fail('READONLY_BASE_DRIFT',owner);
    for(const {activity_ref:ref} of before.workflows[owner].activities){
      if(!same(previous.activities[ref],before.activities[ref]))fail('READONLY_BASE_DRIFT',ref);
    }
  }
  return previous;
}

export function checkMethods(root,{base=null,skillSource}={}){
  const read=reader(root),actual=collectMethods(root,{skillSource}),lock=json(read,LOCK_PATH),stripped=structuredClone(lock);
  for(const a of Object.values(stripped.activities??{})){delete a.code_compatibility;delete a.method_compatibility;}
  const rollback=lock.rollback;
  if(rollback)delete stripped.rollback;
  if(!same(actual,stripped))fail('METHOD_LOCK_DRIFT','run explicit lock generation and review source changes');
  for(const [ref,a] of Object.entries(lock.activities))if(a.code_compatibility)validateAssessment(a,null,ref);
  for(const [ref,a] of Object.entries(lock.activities))if(a.method_compatibility)validateMethodAssessment(a,null,ref);
  if(base){
    if(!/^[a-f0-9]{40}$/.test(base))fail('BASE_SHA_INVALID');
    try{execFileSync('git',['rev-parse','--verify',base+'^{commit}'],{cwd:root,stdio:'pipe'});}catch{fail('BASE_COMMIT_UNAVAILABLE',base);}
    const centralLock=execFileSync('git',['ls-tree',base,'--','.skills-source.json'],{cwd:root,stdio:['ignore','pipe','pipe']}).toString();
    const readBase=path=>{safePath(path);
      // Before migration, preserve ordinary Git absence for first method adoption.
      // With a historical source lock, every Skill read remains pinned and strict.
      if(path===LOCK_PATH||!centralLock)return execFileSync('git',['show',base+':'+path],{cwd:root,stdio:['ignore','pipe','pipe'],maxBuffer:32*1024*1024});
      return readImplementationSource(root,base,path,{source:skillSource});
    };
    const bytes=optional(readBase,LOCK_PATH);let before=null;
    if(bytes){
      before=JSON.parse(bytes);
      const baseActual=collectMethods(root,{read:readBase,historical:true,base,skillSource}),strippedBase=structuredClone(before);
      for(const a of Object.values(strippedBase.activities??{})){delete a.code_compatibility;delete a.method_compatibility;}
      delete strippedBase.rollback;
      if(!same(baseActual,strippedBase))fail('BASE_METHOD_LOCK_DRIFT');
      if(before.workflows[outreach].workflow_skill.name!==readonlySkill&&actual.workflows[outreach].workflow_skill.name===readonlySkill){
        before=readonlyBaseline(root,base,readBase,read,skillSource,baseActual);
      }
    }
    const restored=rollback && !same(rollback,before?.rollback)
      ? verifyRollbackSource(root,rollback,workflowPins(root)[rollback.workflow],base) : null;
    evolution(lock,before,readBase,restored);
  }
  return {status:'PASS',activities:Object.keys(actual.activities).length,workflow_slots:Object.values(actual.workflows).reduce((n,w)=>n+w.activities.length,0),base,execution_verified:false};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{
    const args=process.argv.slice(2);let root=fileURLToPath(new URL('../../',import.meta.url)),base=null,write=false,compatibility={},methodCompatibility={};
    for(let i=0;i<args.length;i++){const a=args[i];if(a==='--root')root=resolve(args[++i]);else if(a==='--base'){base=args[++i];if(!/^[a-f0-9]{40}$/.test(base??''))fail('BASE_SHA_INVALID');}else if(a==='--write')write=true;else if(a==='--compatibility')compatibility=JSON.parse(readFileSync(resolve(root,args[++i]),'utf8'));else if(a==='--method-compatibility')methodCompatibility=JSON.parse(readFileSync(resolve(root,args[++i]),'utf8'));else fail('METHOD_OPTION_INVALID',a);}
    if(write){if(base)fail('METHOD_OPTION_INVALID','--write and --base cannot be combined');writeMethodsLock(root,{compatibility,methodCompatibility});console.log('method lock generated; generation is not compatibility approval');}
    else console.log(JSON.stringify(checkMethods(root,{base,skillSource:process.env.SKILLS_SOURCE_DIR})));
  }catch(e){console.error(e.message);process.exitCode=1;}
}
