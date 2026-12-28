import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {execFileSync} from 'node:child_process';import {fileURLToPath} from 'node:url';
import {buildFoundationBundle,LIGHTWEIGHT_101,SINGLE_CHECK_101,WORKFLOWS,verifySingleCheck101Policy} from '../leadgen-foundation/build.mjs';import {hash} from '../leadgen-foundation/context.mjs';
import {projectAgentProfile,verifyAgentProfile} from '../leadgen-foundation/profile-contract.mjs';
const prefix='services/phone-adb-controller/leadgen-foundation',repo=fileURLToPath(new URL('../../../',import.meta.url));
test('101 single-check profile preserves the same activity contracts and skills',async()=>{
 const {parse}=await import('yaml');
 const source=JSON.parse(fs.readFileSync(path.join(repo,SINGLE_CHECK_101.definitionPath),'utf8'));
 const documents=Object.fromEntries(Object.values(WORKFLOWS).map(key=>[key,parse(execFileSync('git',['-C',repo,'show',source.runtime.profile_ref.revision+':product-map/contracts/'+key+'.yaml'],{encoding:'utf8'}))]));
 const current=JSON.parse(fs.readFileSync(path.join(repo,prefix,'profiles/101.json'),'utf8'));
 const candidate=JSON.parse(fs.readFileSync(path.join(repo,SINGLE_CHECK_101.profilePath),'utf8'));
 const workflow=WORKFLOWS['101'];
 assert.equal(verifyAgentProfile(candidate,{documents,workflow}),true);
 verifySingleCheck101Policy(candidate.profile);
 assert.deepEqual(candidate.contract,current.contract);
 assert.deepEqual(candidate.profile.files,current.profile.files);
 assert.equal(candidate.profile.skill_runtime.activities.preflight.checker.phase_policy,undefined);
 for(const key of ['collect_videos','cleanup'])assert.equal(candidate.profile.skill_runtime.activities[key].checker.phase_policy,'completion_with_inputs');
 delete candidate.profile.skill_runtime.activities.cleanup.checker.phase_policy;
 assert.throws(()=>verifySingleCheck101Policy(candidate.profile),/BUILD_SINGLE_CHECK_PROFILE/);
});
test('four archived profiles retain their original frozen Skill revision and source closure',()=>{
 const legacy=JSON.parse(fs.readFileSync(path.join(repo,SINGLE_CHECK_101.definitionPath),'utf8'));
 const revision=legacy.runtime.profile_ref.revision;
 const lock=JSON.parse(execFileSync('git',['-C',repo,'show',revision+':.skills-source.json']));
 assert.equal(lock.repository,'perfectuser21/zenithjoy-skills');
 assert.match(lock.revision,/^[a-f0-9]{40}$/);
 for(const [id,key]of Object.entries(WORKFLOWS)){
  const doc=JSON.parse(fs.readFileSync(path.join(repo,prefix,'profiles',id+'.json'))),p=doc.profile;
  assert.equal(doc.contract.workflow,key);assert.equal(p.leadgen.workflow,id);assert.equal(p.leadgen.method_repository,lock.repository);assert.equal(p.leadgen.method_revision,lock.revision);
  assert.equal(Object.keys(p.files).some(n=>n.startsWith('skills/')),false,'Skill aliases must exist in the central catalog');assert.ok(Object.keys(p.files).length<200);assert.ok(p.files[p.adapter]);let size=0;
  for(const [name,sha]of Object.entries(p.files)){
   assert.match(sha,/^[a-f0-9]{64}$/);assert.equal(path.isAbsolute(name),false);assert.equal(name.includes('..'),false);
   if(!name.startsWith('services/phone-adb-controller/skills/')){const b=execFileSync('git',['-C',repo,'show',revision+':'+name]);assert.equal(hash(b),sha,name);size+=b.length;}
  }
  assert.ok(size<8*1024*1024);assert.equal(/\/Users\/|\/artifacts\/|"task_id"|"company_id"|"serial"|"credentials"/.test(JSON.stringify(p)),false);
  for(const a of doc.contract.activities)assert.ok(p.files[a.runtime.entry]);
  const schema=JSON.parse(fs.readFileSync(path.join(repo,prefix,'schemas',id+'.json')));assert.equal(schema.additionalProperties,false);assert.equal(schema.properties.run_tag,undefined);
  if(id==='103')assert.equal(schema.properties.business.properties.scope.oneOf[0].properties.comment_ids.maxItems,1);
 }
});
function repositories(){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'leadgen-build-')),code=path.join(root,'code'),skills=path.join(root,'skills');
 const git=(r,...args)=>execFileSync('git',['-C',r,...args],{stdio:'pipe'}).toString().trim();
 const put=(r,n,b)=>{fs.mkdirSync(path.dirname(path.join(r,n)),{recursive:true});fs.writeFileSync(path.join(r,n),b);};
 for(const [r,remote]of [[code,'zenithjoy-workspace'],[skills,'zenithjoy-skills']]){fs.mkdirSync(r);git(r,'init','-q');git(r,'config','user.name','Fixture');git(r,'config','user.email','fixture@example.invalid');git(r,'remote','add','origin','https://github.com/perfectuser21/'+remote+'.git');}
 const commit=r=>{git(r,'add','.');git(r,'-c','core.hooksPath=/dev/null','commit','-qm','test: fixture');return git(r,'rev-parse','HEAD');};
 return {root,code,skills,git,put,commit,close:()=>fs.rmSync(root,{recursive:true,force:true})};
}
function fixture({skillResource=false}={}){
 const {root,code,skills,git,put,commit,close}=repositories();
 const skillPath='services/phone-adb-controller/skills/method/SKILL.md';
 const resourcePath='services/phone-adb-controller/skills/method/references/activities.json';
 const resources=Object.fromEntries([[skillPath,'documented method'],...(skillResource?[[resourcePath,'{"activities":[]}']]:[])]);
 const catalogFiles=Object.entries(resources).map(([file,bytes])=>{
  const source='business-skills/zenithjoy/'+file;
  put(skills,source,bytes);
  return {path:file,source,sha256:hash(bytes)};
 });
 put(skills,'distribution/catalog.json',JSON.stringify({version:1,profiles:{zenithjoy:{files:catalogFiles}}}));
 const methodRevision=commit(skills);put(code,'.skills-source.json',JSON.stringify({version:1,repository:'perfectuser21/zenithjoy-skills',revision:methodRevision,profile:'zenithjoy',loader_sha256:'a'.repeat(64)}));
 const activity={key:'business',version:'1.0.0',budget:{max_duration_s:10,heartbeat_s:1},inputs:[{type:'Input',fields:['id']}],outputs:[{type:'Output',fields:['id']}],preconditions:[{probe:'input',asserts:'input exists'}],postconditions:[{probe:'output',asserts:'output exists'}],side_effects:[{kind:'internal_write',target:'fixture',description:'fixture scope'}],idempotency:{dedupe_key:'id',on_duplicate:'skip'},failure:{empty_ok:[],retryable:[],fatal:[],needs_human:{cases:[]}}};
 const authority=Object.fromEntries(Object.values(WORKFLOWS).map(key=>[key,{activities:[structuredClone(activity)]}]));authority[WORKFLOWS['101']].activities=[{ref:WORKFLOWS['102']+'.business'}];
 for(const [id,key]of Object.entries(WORKFLOWS)){
  const base={schema_version:1,contract:{workflow:key,activities:[{key:'business',runtime:{phase:'source'},budget:activity.budget}]},profile:{skill_runtime:{activities:{business:{checker:{timeout_ms:10000}}}},leadgen:{workflow:id,method_repository:'perfectuser21/zenithjoy-skills',method_revision:methodRevision},files:{'source.mjs':hash('export {};'),...Object.fromEntries(catalogFiles.map(({path,sha256})=>[path,sha256]))}}};
  put(code,prefix+'/profiles/'+id+'.json',JSON.stringify(projectAgentProfile(base,{documents:authority,workflow:key})));
  put(code,prefix+'/schemas/'+id+'.json','{"type":"object"}');
 }
 put(code,'source.mjs','export {};');const profileRevision=commit(code);put(code,'business.mjs','export const business = true;');
 for(const [id,key]of Object.entries(WORKFLOWS)){const profilePath=prefix+'/profiles/'+id+'.json';put(code,'product-map/contracts/'+key+'.yaml',JSON.stringify({activities:[{...structuredClone(activity),implementation_bindings:[{kind:'code',repo:'perfectuser21/zenithjoy-workspace',revision:'contract',path:'business.mjs'},{kind:'skill',repo:'perfectuser21/zenithjoy-workspace',revision:'contract',path:skillPath},...(skillResource?[{kind:'skill',repo:'perfectuser21/zenithjoy-workspace',revision:profileRevision,path:resourcePath}]:[])]}],runtime:{kind:'commander-foundation-v1',profile_ref:{repo:'perfectuser21/zenithjoy-workspace',path:profilePath,revision:profileRevision,digest:'sha256:'+hash(fs.readFileSync(path.join(code,profilePath)))},timeout_ms:2400000,input_schema:{type:'object'}}}));}
 const first='product-map/contracts/'+WORKFLOWS['101']+'.yaml',one=JSON.parse(fs.readFileSync(path.join(code,first)));one.activities=[{ref:WORKFLOWS['102']+'.business'}];put(code,first,JSON.stringify(one));
 const revision=commit(code);
 return {root,code,skills,revision,profileRevision,methodRevision,resourcePath,git,put,commit,close};
}
test('同版本 Skill 资源的 profile 与发布绑定都使用 skill 类型',()=>{
 const f=fixture({skillResource:true});
 try{
  const output=path.join(f.root,'bundle');
  const bundle=buildFoundationBundle({repoRoot:f.code,skillsRepo:f.skills,outputRoot:output});
  const matches=bundle.components.filter(component=>component.revision===f.profileRevision&&component.path===f.resourcePath);
  assert.equal(matches.length,1);
  assert.equal(matches[0].kind,'skill');
  assert.equal(fs.readFileSync(path.join(output,bundle.repo,f.profileRevision,f.resourcePath),'utf8'),'{"activities":[]}');
 }finally{f.close();}
});
test('offline bundle fixes actual revisions and verifies all sources before writing',()=>{
 const f=fixture();try{
  const output=path.join(f.root,'bundle'),b=buildFoundationBundle({repoRoot:f.code,skillsRepo:f.skills,outputRoot:output});
  assert.equal(b.status,'built_not_registered');assert.equal(b.revision,f.revision);assert.equal(b.workflows.length,4);assert.ok(b.workflows.every(w=>w.runtime.profile_ref.revision===f.profileRevision&&w.contract_source.revision===f.revision));
  assert.equal(fs.existsSync(path.join(output,b.repo,f.revision,prefix,'profiles/101.json')),false,'profile stays at A, not B');
  assert.equal(fs.readFileSync(path.join(output,b.repo,f.revision,'business.mjs'),'utf8'),'export const business = true;','publisher requires original Activity business bindings installed at B');
  assert.equal(fs.readFileSync(path.join(output,b.repo,f.revision,'services/phone-adb-controller/skills/method/SKILL.md'),'utf8'),'documented method','B Skill alias resolves central source');
  assert.equal(b.source_origins[f.profileRevision+':services/phone-adb-controller/skills/method/SKILL.md'].revision,f.methodRevision);
  assert.ok(b.components.some(c=>c.kind==='repo'&&c.revision===f.revision));assert.ok(b.workflows.every(w=>w.implementation_bindings.length>0));
  for(const c of b.components.filter(c=>c.kind!=='repo'))assert.equal(hash(fs.readFileSync(path.join(output,c.repo,c.revision,c.path))),c.digest.slice(7));
  f.put(f.code,'source.mjs','foreign');assert.throws(()=>buildFoundationBundle({repoRoot:f.code,skillsRepo:f.skills,outputRoot:path.join(f.root,'dirty')}),/BUILD_DIRTY/);assert.equal(fs.existsSync(path.join(f.root,'dirty')),false);
  f.commit(f.code);const preserved=buildFoundationBundle({repoRoot:f.code,skillsRepo:f.skills,outputRoot:path.join(f.root,'pinned')});assert.equal(preserved.workflows[0].runtime.profile_ref.revision,f.profileRevision);
  const contract='product-map/contracts/'+WORKFLOWS['101']+'.yaml',bad=JSON.parse(fs.readFileSync(path.join(f.code,contract)));bad.runtime.profile_ref.digest='sha256:'+'0'.repeat(64);f.put(f.code,contract,JSON.stringify(bad));f.commit(f.code);
  assert.throws(()=>buildFoundationBundle({repoRoot:f.code,skillsRepo:f.skills,outputRoot:path.join(f.root,'drift')}),/BUILD_PROFILE_DIGEST/);assert.equal(fs.existsSync(path.join(f.root,'drift')),false);
 }finally{f.close();}
});
test('four original product-map contracts pin executable profiles and every profile source binding',async()=>{
 const {parse}=await import('yaml');
 for(const [id,key]of Object.entries(WORKFLOWS)){
  const document=parse(fs.readFileSync(path.join(repo,'product-map/contracts',key+'.yaml'),'utf8')),runtime=document.runtime;
  assert.equal(runtime?.kind,'commander-foundation-v1');assert.match(runtime.profile_ref.revision,/^[a-f0-9]{40}$/);
  const {revision,path:profilePath}=runtime.profile_ref;
  const profileBytes=execFileSync('git',['--no-replace-objects','-C',repo,'show',revision+':'+profilePath]),p=JSON.parse(profileBytes).profile;
  assert.equal(runtime.profile_ref.digest,'sha256:'+hash(profileBytes));assert.deepEqual(runtime.input_schema,JSON.parse(fs.readFileSync(path.join(repo,document.input_schema.$ref))));
  const bindings=document.activities.flatMap(a=>a.implementation_bindings??[]);
  for(const [name,digest]of [[runtime.profile_ref.path,hash(profileBytes)],...Object.entries(p.files)])assert.ok(bindings.some(b=>b.path===name&&b.revision===runtime.profile_ref.revision&&b.digest==='sha256:'+digest),name+' lacks a frozen definition binding');
 }
});
test('product-map foundation runtime rejects floating profiles and unknown authority fields',async()=>{
 const {default:Ajv}=await import('ajv');const schema=JSON.parse(fs.readFileSync(path.join(repo,'product-map/contracts/activity-contract.schema.json'))).properties.runtime;
 const {parse}=await import('yaml'),runtime=parse(fs.readFileSync(path.join(repo,'product-map/contracts/douyin_video_discovery.yaml'),'utf8')).runtime,validate=new Ajv({strict:true}).compile(schema);
 assert.equal(validate(runtime),true);for(const change of [r=>r.profile_ref.revision='main',r=>delete r.profile_ref.digest,r=>r.profile_ref.path='../outside',r=>r.timeout_ms=0,r=>r.env={OVERRIDE:'yes'}]){const r=structuredClone(runtime);change(r);assert.equal(validate(r),false);}
});
test('publisher installation follows explicit shared Activity refs and rejects binding digest drift before writing',()=>{
 const f=fixture();try{
  const p='product-map/contracts/'+WORKFLOWS['101']+'.yaml',doc=JSON.parse(fs.readFileSync(path.join(f.code,p)));
  assert.deepEqual(doc.activities,[{ref:WORKFLOWS['102']+'.business'}]);
  const b=buildFoundationBundle({repoRoot:f.code,skillsRepo:f.skills,outputRoot:path.join(f.root,'shared')});
  assert.equal(b.workflows[0].definition_bindings.length,2);assert.ok(b.workflows[0].definition_bindings.every(x=>x.revision===b.revision));
  const q='product-map/contracts/'+WORKFLOWS['102']+'.yaml',other=JSON.parse(fs.readFileSync(path.join(f.code,q)));other.activities[0].implementation_bindings[0].digest='sha256:'+'0'.repeat(64);f.put(f.code,q,JSON.stringify(other));f.commit(f.code);
  assert.throws(()=>buildFoundationBundle({repoRoot:f.code,skillsRepo:f.skills,outputRoot:path.join(f.root,'bad-binding')}),/BUILD_BINDING_DIGEST/);assert.equal(fs.existsSync(path.join(f.root,'bad-binding')),false);
 }finally{f.close();}
});

test('bundle rejects profile acceptance from a different authoritative B before writing',()=>{
 const f=fixture();try{const p='product-map/contracts/'+WORKFLOWS['102']+'.yaml',d=JSON.parse(fs.readFileSync(path.join(f.code,p)));d.activities[0].postconditions[0].asserts='new authoritative requirement';f.put(f.code,p,JSON.stringify(d));f.commit(f.code);
  assert.throws(()=>buildFoundationBundle({repoRoot:f.code,skillsRepo:f.skills,outputRoot:path.join(f.root,'semantic-drift')}),/CONTRACT_AUTHORITY_DRIFT/);assert.equal(fs.existsSync(path.join(f.root,'semantic-drift')),false);
 }finally{f.close();}
});

test('lightweight 101 source carries an independent key and a fixed closure while the product default stays canonical',async()=>{
 const {parse}=await import('yaml');
 const source=JSON.parse(fs.readFileSync(path.join(repo,LIGHTWEIGHT_101.definitionPath),'utf8'));
 const original=parse(fs.readFileSync(path.join(repo,'product-map/contracts',WORKFLOWS['101']+'.yaml'),'utf8'));
 assert.equal(original.brain_workflow_key,WORKFLOWS['101']);
 assert.equal(source.workflow,WORKFLOWS['101']);
 assert.equal(source.key,LIGHTWEIGHT_101.key);
 assert.notEqual(source.key,original.brain_workflow_key);
 const ref=source.runtime.profile_ref;
 assert.equal(ref.path,LIGHTWEIGHT_101.profilePath);
 assert.notEqual(ref.path,original.runtime.profile_ref.path);
 const bytes=execFileSync('git',['--no-replace-objects','-C',repo,'show',ref.revision+':'+ref.path]);
 assert.equal(ref.digest,'sha256:'+hash(bytes));
 const profile=JSON.parse(bytes);
 assert.equal(profile.profile.leadgen.discovery_variant,'lightweight-host-script-v1');
 assert.equal(source.source,undefined,'a frozen Git source cannot contain its own commit SHA');
 assert.deepEqual(source.activities.map(a=>a.key),profile.contract.activities.map(a=>a.key));
 assert.ok(source.activities.every(a=>a.executor_kind==='agent'));
 for(const [index,activity] of source.activities.entries()){
  const steps=profile.contract.activities[index].acceptance.document.steps;
  assert.deepEqual(activity.steps,steps.map(({key,name,order,dod})=>({key,name,order,dod})));
 }
 const bindings=source.activities.flatMap(a=>a.implementation_bindings??[]);
 for(const [file,digest] of [[ref.path,hash(bytes)],...Object.entries(profile.profile.files)]){
  assert.ok(bindings.some(b=>b.path===file&&b.revision===ref.revision&&b.digest==='sha256:'+digest),file+' is not bound');
 }
});

test('105 单独固定 Skill 来源，101–104 仍使用原档案和业务字节', async t => {
 const {parse} = await import('yaml');
 const {freezeRegisteredProfiles} = await import('../../../scripts/product-map/freeze-registered-profiles.mjs');
 const {partitionFoundationBindings} = await import('../../../scripts/product-map/foundation-host-bindings.mjs');
 const {root, code, skills, git, put, commit, close} = repositories();
 t.after(close);
 const inbox = 'douyin_inbox_review', workflowKeys = [...Object.values(WORKFLOWS), inbox];
 const pins = 'product-map/workflow-skill-sources.json';
 const contract = key => 'product-map/contracts/' + key + '.yaml';
 const read = name => fs.readFileSync(path.join(code, name));
 const documents = {}, methods = new Map();
 put(code, '.gitignore', '.skills-source/\nservices/phone-adb-controller/skills/\n');
 fs.renameSync(skills, path.join(code, '.skills-source'));
 const cache = path.join(code, '.skills-source');
 for (const key of workflowKeys) {
  const document = parse(fs.readFileSync(path.join(repo, contract(key)), 'utf8'));
  documents[key] = document;
  put(code, contract(key), JSON.stringify(document));
  put(code, document.input_schema.$ref, JSON.stringify(document.runtime.input_schema));
  const profile = JSON.parse(fs.readFileSync(path.join(repo, document.runtime.profile_ref.path)));
  for (const file of Object.keys(profile.profile.files)) {
   methods.set(file, file.endsWith('/activity-methods.json') ? '{}' : '原版 ' + file);
   put(code, file, methods.get(file));
  }
 }
 put(code, 'scripts/skills-source.py', fs.readFileSync(path.join(repo, 'scripts/skills-source.py')));
 const loader = '固定加载器';
 put(cache, 'distribution/skills_source.py', loader);
 function release() {
  const files = Array.from(methods, ([file, bytes]) => {
   const source = 'business-skills/zenithjoy/' + file;
   put(cache, source, bytes);
   return {path:file, source, sha256:hash(bytes), mode:'100644'};
  });
  put(cache, 'distribution/catalog.json', JSON.stringify({version:1, profiles:{zenithjoy:{origin:'perfectuser21/zenithjoy-workspace', files}}}));
  return commit(cache);
 }
 const commander = 'services/phone-adb-controller/commander/skills/wf-douyin_video_processing/SKILL.md';
 methods.set(commander, '原版 Commander');
 const original = release();
 put(code, '.skills-source.json', JSON.stringify({version:1, repository:'perfectuser21/zenithjoy-skills',
  revision:original, profile:'zenithjoy', loader_sha256:hash(loader)}));
 async function freeze(workflows) {
  await freezeRegisteredProfiles({root:code, workflows});
  const lock = read('.skills-source.json');
  const declared = fs.existsSync(path.join(code, pins)) ? JSON.parse(read(pins)) : {};
  for (const key of workflows) {
   if (declared[key]) put(code, '.skills-source.json', JSON.stringify({...JSON.parse(lock), revision:declared[key]}));
   git(code, 'add', '.');
   const revision = git(code, 'commit-tree', git(code, 'write-tree'), '-m', 'fixture archive');
   put(code, '.skills-source.json', lock);
   const document = documents[key], ref = document.runtime.profile_ref;
   const bytes = read(ref.path), {files} = JSON.parse(bytes).profile;
   Object.assign(ref, {revision, digest:'sha256:' + hash(bytes)});
   for (const activity of document.activities) {
    for (const binding of activity.implementation_bindings ?? []) {
     if (!binding.purpose && binding.kind === 'skill') binding.revision = declared[key] && declared[key] !== JSON.parse(lock).revision ? revision : 'contract';
     if (binding.purpose !== 'foundation_host') continue;
     binding.revision = revision;
     binding.digest = binding.path === ref.path ? ref.digest : 'sha256:' + files[binding.path];
    }
   }
   put(code, contract(key), JSON.stringify(document));
  }
  return commit(code);
 }
 const baseline = await freeze(workflowKeys);
 const review = documents[inbox].activities[0].implementation_bindings.find(b => !b.purpose).path;
 methods.set(review, '新版核查');
 const index = documents[inbox].implementation.foundation_registration.workflow_agent.support_files[0];
 const entry = 'workflow-verification/scripts/local.mjs';
 const scripts = {
  [entry]: "export {runActivity} from './originals.mjs';",
  'workflow-verification/scripts/originals.mjs': "export {runActivity} from '../../activity-authoring/scripts/definition.mjs';",
  'activity-authoring/scripts/definition.mjs': "export {runActivity} from './activity.mjs';",
  'activity-authoring/scripts/activity.mjs': "export const runActivity = () => '固定来源';",
 };
 for(const [name,source] of Object.entries(scripts)) put(cache,name,source);
 methods.set(index, JSON.stringify({workflow_key:inbox, activities:[{activity_ref:inbox+'.review'}],
  verification:{key:'verification',skill:'workflow-verification',entry:entry+'#runActivity',instances:[{
   key:'verify_final',activity_key:'verification',after:'review',scope:['review'],criteria:'窗口',evidence:'原单',
   input_mapping:Object.fromEntries(['order','delivery','readback','review'].map(k=>[k,'$input.verify_final_'+k])),
  }]}}));
 const upgraded = release();
 put(cache,entry,"export const runActivity = () => '未固定来源';");
 const pin = revision => put(code, pins, JSON.stringify({[inbox]:revision}));
 pin(upgraded);
 await freeze([inbox]);
 const ref = documents[inbox].runtime.profile_ref;
 assert.equal(JSON.parse(read(ref.path)).profile.skill_source.revision, upgraded);
 const check = () => partitionFoundationBindings({document:documents[inbox], repoRoot:code, read});
 assert.equal(check().get('review')[0].path, review);
 const build = (name, keys = workflowKeys) => buildFoundationBundle({repoRoot:code, skillsRepo:cache,
  workflowKeys:keys, outputRoot:path.join(root, name)});
 const {readDeploymentSource, readArchivedDeploymentSource, pinnedSkillSupportVerifier} =
  await import('../deployment-fixed-source.mjs');
 const head = git(code, 'rev-parse', 'HEAD');
 assert.equal(readDeploymentSource(code, head, review).toString(), '新版核查');
 assert.equal(readArchivedDeploymentSource(code, ref.revision, review).toString(), '新版核查');
 assert.equal(read(review).toString(), '原版 ' + review);
 put(code, review, '未登记的本地改动');
 assert.throws(() => readDeploymentSource(code, head, review), /字节漂移/);
 put(code, review, '原版 ' + review);
 const bundle = build('mixed');
 const packageRoot = path.join(root,'mixed',bundle.repo,ref.revision);
 for(const [name,source] of Object.entries(scripts)){
  assert.ok(bundle.components.some(c=>c.kind==='code' && c.path===name && c.revision===ref.revision &&
   c.digest==='sha256:'+hash(source)), '核验组件未按固定版本打包 '+name);
 }
 const verifier = await import(path.join(packageRoot,entry));
 assert.equal(verifier.runActivity(),'固定来源');
 for(const [name,source] of Object.entries(scripts)){
  assert.deepEqual(bundle.source_origins[ref.revision+':'+name],{
   repo:'perfectuser21/zenithjoy-skills',revision:upgraded,path:name,digest:'sha256:'+hash(source),
  });
 }
 assert.deepEqual(git(code, 'diff', '--name-only', baseline, 'HEAD').split('\n').sort(),
  [contract(inbox), ref.path, pins].sort());
 for (const workflow of bundle.workflows) {
  for (const binding of workflow.definition_bindings.filter(b => b.kind === 'skill')) {
   const source = bundle.source_origins[binding.revision + ':' + binding.path];
   assert.equal(source.revision, workflow.key === inbox ? upgraded : original);
   const bytes = fs.readFileSync(path.join(root, 'mixed', bundle.repo, binding.revision, binding.path));
   assert.equal(bytes.toString(), methods.get(binding.path));
   assert.equal(binding.digest, 'sha256:' + hash(bytes));
  }
 }
 const support = Object.keys(JSON.parse(read(ref.path)).profile.files).find(file => file.endsWith('.json'));
 const origin = bundle.source_origins[ref.revision + ':' + support];
 const verify = pinnedSkillSupportVerifier(code);
 const binding = {path:support, revision:ref.revision, repo:bundle.repo, content_sha256:hash(methods.get(support)), resolved_source:origin};
 verify(binding);
 assert.throws(() => verify({...binding, resolved_source:{...origin, revision:original}}), /固定锁/);
 pin(original);
 commit(code);
 assert.throws(check);
 assert.throws(() => build('wrong-source', [inbox]));
 pin(upgraded);
 const bad = structuredClone(documents[inbox]);
 bad.activities[0].implementation_bindings.find(b => b.purpose && b.path === review).digest = 'sha256:' + '0'.repeat(64);
 put(code, contract(inbox), JSON.stringify(bad));
 commit(code);
 assert.throws(() => build('wrong-digest', [inbox]));
 const discovery = WORKFLOWS['101'], processing = WORKFLOWS['102'];
 const activityPath = slot => documents[processing].activities.find(a => a.key === slot)
  .implementation_bindings.find(b => b.kind === 'skill' && !b.purpose).path;
 methods.set(activityPath('dedup'), '只改 102 去重');
 methods.set(commander, '新版 Commander');
 const processingPin = release();
 put(code, pins, JSON.stringify({[processing]:processingPin}));
 const processingHead = await freeze([processing]);
 const {publishSkillEntries} = await import('../deployment-publish-release.mjs');
 const published = publishSkillEntries(code, processingHead, JSON.parse(read('.skills-source.json')));
 const archive = documents[processing].runtime.profile_ref.revision;
 assert.equal(published.find(entry => entry.path === commander).sha256, hash('新版 Commander'));
 assert.equal(readDeploymentSource(code, processingHead, commander).toString(), '新版 Commander');
 assert.equal(readArchivedDeploymentSource(code, archive, commander).toString(), '新版 Commander');
 assert.throws(() => readArchivedDeploymentSource(code, processingHead, commander), /SKILL_ARCHIVE/);
 const single = build('processing', [processing]);
 assert.equal(single.source_origins[archive + ':' + activityPath('dedup')].revision, processingPin);
 const stale = structuredClone(documents[processing]);
 stale.activities.find(a => a.key === 'preflight').implementation_bindings
  .find(b => b.kind === 'skill' && !b.purpose).revision = 'contract';
 put(code, contract(processing), JSON.stringify(stale));
 commit(code);
 assert.throws(() => build('stale-reference', [discovery]), /EXECUTED_SKILL/);
 put(code, pins, JSON.stringify({[discovery]:original, [processing]:processingPin}));
 await freeze([discovery, processing]);
 const shared = build('shared', [discovery]);
 const preflight = activityPath('preflight');
 const sharedRevision = documents[discovery].runtime.profile_ref.revision;
 const sharedKey = sharedRevision + ':' + preflight;
 const ownerKey = documents[processing].runtime.profile_ref.revision + ':' + preflight;
 assert.equal(shared.source_origins[sharedKey].revision, original);
 assert.equal(shared.source_origins[ownerKey].revision, processingPin);
 assert.equal(shared.source_origins[sharedKey].digest, shared.source_origins[ownerKey].digest);
 assert.equal(readArchivedDeploymentSource(code, sharedRevision, preflight).toString(), methods.get(preflight));
 methods.set(preflight, '修改 101 引用的 102 预检');
 put(code, pins, JSON.stringify({[discovery]:original, [processing]:release()}));
 await freeze([processing]);
 assert.throws(() => build('shared-drift', [discovery]), /SKILL_DIGEST/);
 put(code, pins, JSON.stringify({[discovery]:original}));
 await freeze([processing]);
 assert.equal(build('shared-rollback', [discovery]).source_origins[sharedKey].revision, original);
 put(cache, 'distribution/skills_source.py', '非受信加载器');
 pin(commit(cache));
 await assert.rejects(freezeRegisteredProfiles({root:code, workflows:[inbox]}), /SKILL_SOURCE_LOADER/);
 commit(code);
 git(code, 'checkout', '--detach', baseline);
 const rollback = build('rollback', [inbox]);
 assert.equal(fs.existsSync(path.join(root,'rollback',rollback.repo,rollback.workflows[0].runtime.profile_ref.revision,entry)),false);
 assert.equal(rollback.source_origins[baseline + ':' + review].revision, original);
 assert.equal(fs.readFileSync(path.join(root, 'rollback', rollback.repo, baseline, review), 'utf8'), '原版 ' + review);
});
