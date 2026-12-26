import {digest} from './runtime-definition.mjs';
import {skillOwner,workflowPins,readArchivedDeploymentSource,resolvePinnedSkill} from './deployment-fixed-source.mjs';
import {join} from 'node:path';

const repo='perfectuser21/zenithjoy-workspace';
const need=value=>{if(!value)throw Error('预发方法与固定档案不符');};
const same=(a,b)=>a&&b&&digest(a)===digest(b);
function only(rows){
 need(rows.length===1);
 return rows[0];
}

function verifyDeclaration(activity,workflow,binding){
 const {contract,definition_key}=activity.payload;
 const {index,raw}=binding;
 const declared=only(workflow.contract.activities.filter(a=>a.key===contract.key));
 need(definition_key===workflow.key+'.'+contract.key&&binding.scope==='activity'&&binding.status==='verified'
  &&binding.field==='implementation_bindings'&&Number.isSafeInteger(index)&&index>=0
  &&same(raw,contract.implementation_bindings[index])&&same(raw,declared.implementation_bindings[index])
  &&Object.entries(raw).every(([k,v])=>binding[k]===v||same(v,binding[k]))
  &&binding.purpose===raw.purpose);
}

function verifyWorkflow(root,sha,workflow,activities,accepted){
 const {key,contract}=workflow,ref=contract.runtime.profile_ref;
 const path='services/phone-adb-controller/registered-activity/profiles/'+key+'.json';
 need(ref.repo===repo&&ref.path===path&&/^[a-f0-9]{40}$/.test(ref.revision)&&ref.revision!==sha);
 const bytes=readArchivedDeploymentSource(root,ref.revision,path);
 need(ref.digest==='sha256:'+digest(bytes)&&readArchivedDeploymentSource(root,sha,path).equals(bytes));
 const doc=JSON.parse(bytes),{profile}=doc;
 const pin=workflowPins(root,sha)[key];
 const lock=JSON.parse(readArchivedDeploymentSource(root,ref.revision,'.skills-source.json'));
 need(doc.schema_version===1&&doc.contract.workflow===key&&pin&&pin===lock.revision
  &&workflowPins(root,ref.revision)[key]===pin&&profile.skill_source.repository===lock.repository
  &&profile.skill_source.revision===pin);
 const hosts=[];
 for(const a of activities){
  if(!a.payload.definition_key.startsWith(key+'.'))continue;
  for(const b of a.payload.implementation_bindings.filter(b=>b.purpose==='foundation_host')){
   verifyDeclaration(a,workflow,b);
   need(b.repo===repo&&b.revision===ref.revision&&b.digest==='sha256:'+b.content_sha256);
   hosts.push(b);
  }
 }
 const descriptor=only(hosts.filter(b=>b.path===path));
 need(descriptor.kind==='code'&&descriptor.digest===ref.digest);
 const nodes=profile.skill_runtime.activities;
 const paths=[...Object.values(nodes).map(node=>node.skill),profile.workflow_agent.workflow_skill,
  ...profile.workflow_agent.support_files].filter(Boolean);
 need(new Set(paths).size===paths.length&&hosts.length===paths.length+1);
 const originals=new Map();
 for(const file of paths){
  const host=only(hosts.filter(h=>h.path===file));
  need(host.kind==='skill'&&host.content_sha256===profile.files[file]);
  const source=resolvePinnedSkill(join(root,'.skills-source'),lock,file);
  need(source.sourcePath==='business-skills/zenithjoy/'+file&&digest(source.bytes)===host.content_sha256
   &&same(host.resolved_source,{repo:lock.repository,revision:pin,path:source.sourcePath}));
  originals.set(file,source.bytes);
  accepted.add(host);
 }
 need(doc.contract.activities.length===activities.length&&Object.keys(nodes).length===activities.length);
 for(const a of activities){
  const slot=a.payload.contract.key;
  only(doc.contract.activities.filter(c=>c.key===slot));
  const method=only(a.payload.implementation_bindings.filter(b=>b.kind==='skill'&&b.purpose===undefined));
  const owner=skillOwner(method.path);
  need(a.payload.definition_key===owner+'.'+slot);
  if(owner===key)verifyDeclaration(a,workflow,method);
  else need(key==='douyin_video_discovery'&&owner==='douyin_video_processing'
   &&['preflight','cleanup'].includes(slot)&&contract.activities.some(c=>same(c,{ref:a.payload.definition_key})));
  const {path,name,version,content_sha256,resolved_source}=method;
  need(nodes[slot].skill===path&&path.endsWith('/SKILL.md')
   &&method.repo===repo&&(owner!==key||method.revision===ref.revision)&&profile.files[path]===content_sha256
   &&method.digest==='sha256:'+content_sha256&&same(method.raw,{kind:'skill',repo,path,name,version,revision:method.revision===sha?'contract':method.revision}));
  const host=only(hosts.filter(h=>h.path===path));
  need(host.kind==='skill'&&host.digest===method.digest&&host.name===name&&host.version===version
   &&(owner!==key||same(host.resolved_source,resolved_source)));
  const header=originals.get(path).toString('utf8').split(/^---\s*$/m)[1];
  need(header&&/^name: (.+)$/m.exec(header)?.[1]===name&&/^  version: (.+)$/m.exec(header)?.[1]===version
   &&/^  activity_ref: (.+)$/m.exec(header)?.[1]===a.payload.definition_key);
  if(owner===key)accepted.add(method);
 }
}

export function archivedMethods(definitions,sha,root=process.cwd()){
 const accepted=new Set(),checked=new Set();
 for(const a of definitions.activities){
  for(const b of a.payload.implementation_bindings||[]){
   if(b.kind!=='skill'||b.revision===sha)continue;
   if(b.purpose==='foundation_host'&&(!b.raw||b.raw.purpose==='foundation_host')){
    const declared=a.payload.contract?.implementation_bindings?.[b.index];
    if(declared)need(declared.purpose===b.purpose&&same(declared,b.raw));
    continue;
   }
   const users=definitions.workflows.filter(({payload:w})=>w.activities.some(r=>r.activity_version_id===a.id)
    ||w.contract?.activities?.some(c=>c.ref===a.payload.definition_key));
   const {payload:w}=only(users.filter(w=>w.payload.key===skillOwner(b.path)));
   for(const {payload:user} of users){
    if(user===w)continue;
    const ref=only(user.activities.filter(r=>r.slot_key===a.payload.contract.key));
    need(user.key==='douyin_video_discovery'&&w.key==='douyin_video_processing'
     &&ref.activity_id===a.activity_id&&ref.activity_version_id===a.id
     &&['preflight','cleanup'].includes(ref.slot_key)
     &&user.contract.activities.some(c=>same(c,{ref:a.payload.definition_key})));
   }
   if(!checked.has(w)){
    const activities=w.activities.map(r=>only(definitions.activities.filter(row=>row.id===r.activity_version_id
     &&row.activity_id===r.activity_id&&row.payload.contract.key===r.slot_key)));
    need(new Set(activities).size===activities.length);
    verifyWorkflow(root,sha,w,activities,accepted);
    checked.add(w);
   }
   need(accepted.has(b));
  }
 }
 return accepted;
}
