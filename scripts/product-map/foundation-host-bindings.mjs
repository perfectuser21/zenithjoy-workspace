import {execFileSync} from 'node:child_process';import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {existsSync} from 'node:fs';
import {workflowPins, skillOwner, readPinnedSkill} from '../../services/phone-adb-controller/deployment-fixed-source.mjs';
const repo='perfectuser21/zenithjoy-workspace',skillPrefix='services/phone-adb-controller/skills/';
const deploymentLock='services/phone-adb-controller/preflight-pg-lock.json';
const hash=x=>createHash('sha256').update(x).digest('hex');
const need=(v,code)=>{if(!v)throw Error('FOUNDATION_HOST_'+code);};
const key=b=>JSON.stringify([b.kind,b.repo,b.revision,b.path,b.digest]);
const safe=p=>typeof p==='string'&&/^[a-zA-Z0-9_./-]+$/.test(p)&&!p.startsWith('/')&&!p.split('/').some(x=>!x||x==='.'||x==='..');
function fixed(root,revision,p){
 need(/^[a-f0-9]{40}$/.test(revision??'')&&safe(p),'SOURCE');
 try{return execFileSync('git',['--no-replace-objects','-C',root,'show',revision+':'+p],{encoding:'utf8',maxBuffer:1024*1024,stdio:['ignore','pipe','pipe']});}catch{throw Error('FOUNDATION_HOST_FIXED_SOURCE');}
}
export function workflowSources(root, read, revision, skillSource) {
 const pins = workflowPins(root, revision);
 const local = join(root, '.skills-source');
 const cache = skillSource || (existsSync(local) ? local : process.env.SKILLS_SOURCE_DIR || local);
 const files = new Map();
 return {pins, cache, read(path) {
  const pin = pins[skillOwner(path)];
  if (!pin) return read(path);
  if (!files.has(path)) {
   const lock = JSON.parse(read('.skills-source.json'));
   files.set(path, readPinnedSkill(cache, {...lock, revision:pin}, path));
  }
  return files.get(path);
 }};
}
export function businessSkillRevision(document, pin, rootRevision) {
 if (!pin) return 'contract';
 const ref = document.runtime?.profile_ref;
 need(ref?.repo===repo && /^[a-f0-9]{40}$/.test(ref.revision??''),'SKILL_ORIGIN');
 return pin === rootRevision ? 'contract' : ref.revision;
}
/** Deployment dependencies are independently pinned; they never replace a business method binding. */
export function partitionFoundationBindings({document,repoRoot,read,resolveDocument,historical=false,sources=workflowSources(repoRoot,read)}){
 const own=document.activities.filter(a=>!a.ref),parts=new Map(),host=[],deploymentLocks=[];
 for(const a of own){
  const bindings=a.implementation_bindings??[];
  need(bindings.every(b=>b.purpose===undefined||['foundation_host','deployment_lock'].includes(b.purpose)),'PURPOSE');
  parts.set(a.key,bindings.filter(b=>b.purpose===undefined));
  const isHistoricalLock=b=>historical&&b.purpose==='foundation_host'&&b.path===deploymentLock&&b.revision==='contract';
  host.push(...bindings.filter(b=>b.purpose==='foundation_host'&&!isHistoricalLock(b)));
  deploymentLocks.push(...bindings.filter(b=>b.purpose==='deployment_lock'||isHistoricalLock(b)));
 }
 // The dependency descriptor follows the release commit; archived host files stay on their original profile.
 need(deploymentLocks.length<=1&&deploymentLocks.every(b=>b.kind==='code'&&b.repo===repo
  &&b.path===deploymentLock&&b.revision==='contract'
  &&Object.keys(b).sort().join(',')==='kind,path,purpose,repo,revision'&&read(b.path).length>0),'DEPLOYMENT_LOCK');
 if(!host.length&&!sources.pins[document.contract_key]&&document.runtime?.kind!=='commander-foundation-v1')return parts;
 const ref=document.runtime?.profile_ref;need(document.runtime?.kind==='commander-foundation-v1'&&ref?.repo===repo&&/^sha256:[a-f0-9]{64}$/.test(ref.digest??''),'PROFILE');
 // #2778 压缩合并前的档案与来源锁在主线合并提交中逐字节相同。仅历史对账读取该归档。
 const archive=historical&&ref.revision==='3f372c0207ac30c42d1e70645f6133d871c2660c'
  ?'8a111480f4e6f2f0caf171c89d67a569037e76e0':ref.revision;
 const bytes=fixed(repoRoot,archive,ref.path);need('sha256:'+hash(bytes)===ref.digest,'PROFILE_DIGEST');
 const profile=JSON.parse(bytes),p=profile.profile;need(p?.files&&p.skill_runtime?.activities,'PROFILE');
 const expected=[{kind:'code',repo,path:ref.path,revision:ref.revision,digest:ref.digest},...Object.entries(p.files).map(([path,digest])=>{
  need(safe(path)&&/^[a-f0-9]{64}$/.test(digest),'PROFILE');return {kind:path.startsWith(skillPrefix)?'skill':'code',repo,path,revision:ref.revision,digest:'sha256:'+digest};
 })],wanted=new Set(expected.map(key));
 need(wanted.size===expected.length&&host.length===wanted.size&&new Set(host.map(key)).size===host.length,'COMPONENT_SET');
 for(const b of host)need(Object.keys(b).sort().join(',')==='digest,kind,path,purpose,repo,revision'&&wanted.has(key(b)),'COMPONENT');
 const originalLock=JSON.parse(fixed(repoRoot,archive,'.skills-source.json')),currentLock=JSON.parse(read('.skills-source.json'));
 const method=p.skill_source??{repository:p.leadgen?.method_repository,revision:p.leadgen?.method_revision};
 const archived = workflowPins(repoRoot, archive), workflow = document.contract_key;
 const pin = sources.pins[workflow];
 need(archived[workflow]===pin && ['version','repository','profile','loader_sha256'].every(k=>originalLock[k]===currentLock[k])
  &&originalLock.revision===(pin ?? currentLock.revision)
  &&method?.repository===originalLock.repository&&method?.revision===originalLock.revision,'SKILL_ORIGIN');
 if (pin || archived[profile.contract?.workflow] || sources.pins[profile.contract?.workflow]) {
  need(p.skill_source && profile.contract?.workflow===workflow && ref.path==='services/phone-adb-controller/registered-activity/profiles/'+workflow+'.json'
   && skillOwner(p.workflow_agent?.workflow_skill)===workflow && Object.hasOwn(p.files,p.workflow_agent.workflow_skill)
   && [originalLock,currentLock].every(lock=>typeof lock.revision==='string' && /^[a-f0-9]{40}$/.test(lock.revision)),'SKILL_WORKFLOW');
 }
 for (const [path, digest] of Object.entries(p.files)) {
  if (!path.startsWith(skillPrefix)) {
   if (pin) need(hash(fixed(repoRoot,archive,path))===digest,'COMPONENT_DIGEST');
   continue;
  }
  const owner = skillOwner(path);
  if (pin) need(owner===workflow || document.activities.some(a=>a.ref && a.ref.split('.')[0]===owner),'SKILL_OWNER');
  if (pin || archived[owner] || sources.pins[owner]) {
   need(hash(sources.read(path))===digest,'SKILL_DIGEST');
   const revisions = new Set([originalLock.revision, archived[owner] ?? originalLock.revision]);
   revisions.delete(sources.pins[owner] ?? currentLock.revision);
   for (const revision of revisions) {
    need(hash(readPinnedSkill(sources.cache, {...originalLock, revision}, path))===digest,'SKILL_ARCHIVE');
   }
  }
 }
 const slots=document.activities.map(a=>a.key??a.ref.split('.')[1]);
 need(JSON.stringify(profile.contract?.activities?.map(a=>a.key))===JSON.stringify(slots)&&Object.keys(p.skill_runtime.activities).length===slots.length,'ACTIVITY_SET');
 for(const item of document.activities){
  const [owner,slot]=item.ref?.split('.') ?? [workflow,item.key];
  const source=item.ref?resolveDocument?.(owner):document;
  const activity=item.ref?source?.activities.find(a=>a.key===slot):item;need(activity,'ACTIVITY');
  const business=(activity.implementation_bindings??[]).filter(b=>b.purpose===undefined),skills=business.filter(b=>b.kind==='skill');
  need(skills.length===1,'BUSINESS_SKILL');const b=skills[0],executed=p.skill_runtime.activities[activity.key]?.skill;
  if (pin || sources.pins[owner]) need(source.contract_key===owner && skillOwner(executed)===owner,'SKILL_OWNER');
  const revision=businessSkillRevision(source,sources.pins[owner],currentLock.revision);
  need(b.revision===revision&&b.repo===repo&&executed===b.path&&p.files[executed]===hash(sources.read(b.path)),'EXECUTED_SKILL');
 }
 return parts;
}
