import {execFileSync} from 'node:child_process';import {createHash} from 'node:crypto';
import {parse} from 'yaml';
import {readImplementationSource} from '../ci/implementation-skill-source.mjs';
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
function readCentralProfileSkill(root,revision,skillPath){
 need(safe(skillPath)&&/^[0-9a-f]{40}$/.test(revision),'SKILL_ORIGIN');
 const local=execFileSync('git',['--no-replace-objects','-C',root,'ls-tree','-z',revision,'--',skillPath],
  {maxBuffer:1024*1024,stdio:['ignore','pipe','pipe']});
 need(local.length===0,'SKILL_ORIGIN');
 return readImplementationSource(root,revision,skillPath,{source:process.env.SKILLS_SOURCE_DIR});
}
/** Deployment dependencies are independently pinned; they never replace a business method binding. */
export function partitionFoundationBindings({document,repoRoot,read,resolveActivity,historical=false,
 readPinnedSkill=(revision,path)=>readCentralProfileSkill(repoRoot,revision,path),
}){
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
 if(!host.length&&document.runtime?.kind!=='commander-foundation-v1')return parts;
 const ref=document.runtime?.profile_ref;need(document.runtime?.kind==='commander-foundation-v1'&&ref?.repo===repo&&/^sha256:[a-f0-9]{64}$/.test(ref.digest??''),'PROFILE');
 const bytes=fixed(repoRoot,ref.revision,ref.path);need('sha256:'+hash(bytes)===ref.digest,'PROFILE_DIGEST');
 const profile=JSON.parse(bytes),p=profile.profile;need(p?.files&&p.skill_runtime?.activities,'PROFILE');
 const expected=[{kind:'code',repo,path:ref.path,revision:ref.revision,digest:ref.digest},...Object.entries(p.files).map(([path,digest])=>{
  need(safe(path)&&/^[a-f0-9]{64}$/.test(digest),'PROFILE');return {kind:path.startsWith(skillPrefix)?'skill':'code',repo,path,revision:ref.revision,digest:'sha256:'+digest};
 })],wanted=new Set(expected.map(key));
 need(wanted.size===expected.length&&host.length===wanted.size&&new Set(host.map(key)).size===host.length,'COMPONENT_SET');
 for(const b of host)need(Object.keys(b).sort().join(',')==='digest,kind,path,purpose,repo,revision'&&wanted.has(key(b)),'COMPONENT');
 const originalLock=JSON.parse(fixed(repoRoot,ref.revision,'.skills-source.json')),currentLock=JSON.parse(read('.skills-source.json'));
 const method=p.skill_source??{repository:p.leadgen?.method_repository,revision:p.leadgen?.method_revision};
 const sameOrigin=['version','repository','profile','loader_sha256'].every(k=>originalLock[k]!==undefined&&originalLock[k]===currentLock[k]);
 const scoped=originalLock.revision!==currentLock.revision;
 const native=profile.schema_version===1&&p.workflow_agent
  &&p.workflow_agent.resource_provider===undefined&&p.workflow_agent.result_verifier===undefined
  &&p.adapter===undefined&&Object.values(p.skill_runtime.activities).every(a=>a&&Object.keys(a).join(',')==='skill');
 need(sameOrigin&&(!scoped||native)&&method?.repository===originalLock.repository&&method?.revision===originalLock.revision,'SKILL_ORIGIN');
 const slots=document.activities.map(a=>a.key??a.ref.split('.')[1]);
 need(JSON.stringify(profile.contract?.activities?.map(a=>a.key))===JSON.stringify(slots)&&Object.keys(p.skill_runtime.activities).length===slots.length,'ACTIVITY_SET');
 for(const item of document.activities){
  const activity=item.ref?resolveActivity?.(item.ref):item;need(activity,'ACTIVITY');
  const business=(activity.implementation_bindings??[]).filter(b=>b.purpose===undefined),skills=business.filter(b=>b.kind==='skill');
  need(skills.length===1,'BUSINESS_SKILL');const b=skills[0],executed=p.skill_runtime.activities[activity.key]?.skill;
  need(b.revision==='contract'&&b.repo===repo&&executed===b.path,'EXECUTED_SKILL');
  const bytes=scoped?readPinnedSkill(ref.revision,executed):read(executed);
  need(p.files[executed]===hash(bytes),'EXECUTED_SKILL');
  if(scoped){
   const fields=/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(bytes.toString());
   const front=fields&&parse(fields[1]);
   need(front?.name===b.name&&(front?.metadata?.version??front?.version)===b.version,'EXECUTED_SKILL');
  }
 }
 return parts;
}
