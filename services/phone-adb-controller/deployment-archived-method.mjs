import {digest} from './runtime-definition.mjs';
import {skillOwner,workflowPins,readArchivedDeploymentSource,resolvePinnedSkill} from './deployment-fixed-source.mjs';
import {join} from 'node:path';

const repo='perfectuser21/zenithjoy-workspace';
const need=value=>{if(!value)throw Error('发布方法与固定档案不符');};
const same=(a,b)=>a&&b&&digest(a)===digest(b);
function only(rows){
 need(rows.length===1);
 return rows[0];
}

function verifyDeclaration(activity,workflow,binding,sha){
 const {contract,definition_key}=activity.payload;
 const {index,raw}=binding;
 const declared=only(workflow.contract.activities.filter(a=>a.key===contract.key));
 need(definition_key===workflow.key+'.'+contract.key&&binding.scope==='activity'&&binding.status==='verified'
  &&binding.field==='implementation_bindings'&&Number.isSafeInteger(index)&&index>=0
  &&same(raw,contract.implementation_bindings[index])&&same(raw,declared.implementation_bindings[index])
  &&Object.entries(raw).every(([k,v])=>binding[k]===v||same(v,binding[k])||k==='revision'&&v==='contract'&&binding.revision===sha)
  &&binding.purpose===raw.purpose);
}

function verifyWorkflow(root,sha,workflow,activities,accepted,pin){
 const {key,contract}=workflow,ref=contract.runtime.profile_ref;
 const path='services/phone-adb-controller/registered-activity/profiles/'+key+'.json';
 need(ref.repo===repo&&ref.path===path&&/^[a-f0-9]{40}$/.test(ref.revision)&&ref.revision!==sha);
 const bytes=readArchivedDeploymentSource(root,ref.revision,path);
 need(ref.digest==='sha256:'+digest(bytes)&&readArchivedDeploymentSource(root,sha,path).equals(bytes));
 const doc=JSON.parse(bytes),{profile}=doc;
 const lock=JSON.parse(readArchivedDeploymentSource(root,ref.revision,'.skills-source.json'));
 need(doc.schema_version===1&&doc.contract.workflow===key&&pin&&pin===lock.revision
  &&workflowPins(root,ref.revision)[key]===pin&&profile.skill_source.repository===lock.repository
  &&profile.skill_source.revision===pin);
 const hosts=[];
 for(const a of activities){
  if(!a.payload.definition_key.startsWith(key+'.'))continue;
  for(const b of a.payload.implementation_bindings.filter(b=>b.purpose==='foundation_host')){
   verifyDeclaration(a,workflow,b,sha);
   need(b.repo===repo&&b.revision===ref.revision&&b.digest==='sha256:'+b.content_sha256);
   hosts.push(b);
  }
 }
 const descriptor=only(hosts.filter(b=>b.path===path));
 need(descriptor.kind==='code'&&descriptor.digest===ref.digest);
 accepted.add(descriptor);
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
  if(owner===key)verifyDeclaration(a,workflow,method,sha);
  const {path,name,version,content_sha256,resolved_source}=method;
  const expected={kind:'skill',repo,path,name,version,revision:method.revision===sha?'contract':method.revision};
  if(Object.hasOwn(method.raw,'resolved_source'))expected.resolved_source=resolved_source;
  need(nodes[slot].skill===path&&path.endsWith('/SKILL.md')
   &&method.repo===repo&&(owner!==key||method.revision===ref.revision||method.revision===sha)&&profile.files[path]===content_sha256
   &&method.digest==='sha256:'+content_sha256&&same(method.raw,expected));
  const host=only(hosts.filter(h=>h.path===path));
  need(host.kind==='skill'&&host.digest===method.digest&&host.name===name&&host.version===version
   &&(owner!==key||same(host.resolved_source,resolved_source)));
  const header=originals.get(path).toString('utf8').split(/^---\s*$/m)[1];
  need(header&&/^name: (.+)$/m.exec(header)?.[1]===name&&/^  version: (.+)$/m.exec(header)?.[1]===version
   &&/^  activity_ref: (.+)$/m.exec(header)?.[1]===a.payload.definition_key);
  if(owner===key)accepted.add(method);
 }
}

// 仅读取固定合同中生成器使用的单行 runtime 和活动声明格式，未知格式拒绝。
function verifyRow(row,sha,key){
 const source={repo,path:'product-map/contracts/'+key+'.yaml',commit:sha};
 need(row.source_repo===repo&&row.source_commit===sha&&row.source_path===source.path
  &&row.payload_sha256===digest({source,payload:row.payload}));
}

function fixedSlots(root,sha,row,pin){
 const {key,contract,activities}=row.payload;
 need(/^[a-z0-9_]+$/.test(key));
 verifyRow(row,sha,key);
 const lines=readArchivedDeploymentSource(root,sha,row.source_path).toString('utf8').split(/\r?\n/);
 const field=name=>only(lines.filter(line=>line.startsWith(name+':'))).slice(name.length+1).trim();
 need(field('brain_workflow_key')===key&&same(JSON.parse(field('runtime')).profile_ref,contract.runtime.profile_ref));
 need(field('activities')==='');
 const slots=[],bindings=new Map();
 let current;
 for(const line of lines.slice(lines.indexOf('activities:')+1)){
  if(/^\S/.test(line))break;
  if(line==='    implementation_bindings:'){
   need(slots.length&&!bindings.has(slots.at(-1)));
   current=[];
   bindings.set(slots.at(-1),current);
   continue;
  }
  if(current&&line.startsWith('      ')){
   const item=/^      - kind: (skill|code)$/.exec(line);
   if(item)current.push({kind:item[1]});
   else{
    const pair=/^        (name|version|repo|path|revision|purpose|digest): ([a-zA-Z0-9_.:/-]+)$/.exec(line);
    need(pair&&current.length&&!Object.hasOwn(current.at(-1),pair[1]));
    current.at(-1)[pair[1]]=pair[2];
   }
   continue;
  }
  current=undefined;
  if(!line.startsWith('  -'))continue;
  const match=/^  - (key|ref): ([a-z0-9_]+(?:\.[a-z0-9_]+)?)$/.exec(line);
  need(match);
  const [,kind,value]=match;
  const declaration=contract.activities[slots.length];
  if(kind==='ref')need(same(declaration,{ref:value})&&value.includes('.'));
  else need(declaration.key===value&&!value.includes('.')&&!Object.hasOwn(declaration,'ref'));
  slots.push(kind==='ref'?value:key+'.'+value);
 }
 need(slots.length===contract.activities.length&&slots.length===activities.length
  &&new Set(slots).size===slots.length&&new Set(activities.map(r=>r.slot_key)).size===slots.length);
 slots.forEach((identity,i)=>{
  const declaration=contract.activities[i];
  if(declaration.ref)need(!bindings.has(identity));
  else{
   const fixed=bindings.get(identity);
   need(fixed?.length===declaration.implementation_bindings.length);
   fixed.forEach((binding,index)=>{
    const registered=declaration.implementation_bindings[index];
    if(binding.kind==='skill'&&binding.revision!=='contract'&&Object.hasOwn(registered,'resolved_source')){
     binding.resolved_source={repo:'perfectuser21/zenithjoy-skills',path:'business-skills/zenithjoy/'+binding.path,revision:pin};
    }
    need(same(binding,registered));
   });
  }
 });
 return slots;
}

export function verifiedRevision(binding,sha,methods,archiveFoundation){
 return binding.revision===sha||(binding.status==='verified'&&/^[a-f0-9]{40}$/.test(binding.revision||'')
  &&(methods?.has(binding)||archiveFoundation&&binding.purpose==='foundation_host'));
}

export function archivedMethods(definitions,sha,root=process.cwd()){
 const accepted=new Set(),checked=new Set();
 function check(row){
  if(checked.has(row))return;
  const w=row.payload,pin=workflowPins(root,sha)[w.key],slots=fixedSlots(root,sha,row,pin);
  checked.add(row);
  const activities=slots.map((identity,index)=>{
   const [owner,slot]=identity.split('.');
   need(Boolean(w.contract.activities[index].ref)===(owner!==w.key));
   const ref=only(w.activities.filter(r=>r.slot_key===slot));
   const activity=only(definitions.activities.filter(a=>a.id===ref.activity_version_id));
   verifyRow(activity,sha,owner);
   need(activity.activity_id===ref.activity_id&&activity.payload.activity_id===ref.activity_id
    &&activity.payload.definition_key===identity&&activity.payload.contract.key===slot);
   if(owner!==w.key){
    const source=only(definitions.workflows.filter(r=>r.payload.key===owner));
    const original=only(source.payload.activities.filter(r=>r.slot_key===slot));
    need(original.activity_id===ref.activity_id&&original.activity_version_id===ref.activity_version_id);
    check(source);
   }
   return activity;
  });
  verifyWorkflow(root,sha,w,activities,accepted,pin);
 }
 for(const a of definitions.activities){
  for(const b of a.payload.implementation_bindings||[]){
   if(b.revision===sha)continue;
   if(b.kind!=='skill'&&!(b.kind==='code'&&b.path?.startsWith('services/phone-adb-controller/registered-activity/profiles/')))continue;
   for(const row of definitions.workflows){
    const w=row.payload;
    if(w.activities.some(r=>r.activity_version_id===a.id)||w.contract?.activities?.some(c=>c.ref===a.payload.definition_key))check(row);
   }
   need(accepted.has(b));
  }
 }
 return accepted;
}
