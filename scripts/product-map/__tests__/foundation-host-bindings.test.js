import {test} from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import {execFileSync} from 'node:child_process';import {createHash} from 'node:crypto';
const helper=new URL('../foundation-host-bindings.mjs',import.meta.url),hash=x=>createHash('sha256').update(x).digest('hex');
function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'foundation-binding-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const repo='perfectuser21/zenithjoy-workspace',skill='services/phone-adb-controller/skills/method/SKILL.md',profilePath='profile.json',method='one fixed method',lock={version:1,repository:'perfectuser21/zenithjoy-skills',profile:'zenithjoy',revision:'b'.repeat(40),loader_sha256:'c'.repeat(64)};
 const profile={contract:{activities:[{key:'work'}]},profile:{leadgen:{method_repository:lock.repository,method_revision:lock.revision},files:{'host.mjs':hash('export {};'),[skill]:hash(method)},skill_runtime:{activities:{work:{skill}}}}};
 const put=(p,b)=>{fs.mkdirSync(path.dirname(path.join(root,p)),{recursive:true});fs.writeFileSync(path.join(root,p),b);};
 put(profilePath,JSON.stringify(profile));put('host.mjs','export {};');put(skill,method);put('.skills-source.json',JSON.stringify(lock));
 const git=(...a)=>execFileSync('git',['-C',root,...a],{encoding:'utf8',stdio:'pipe'}).trim();git('init','-q');git('add','.');git('-c','core.hooksPath=/dev/null','-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','test: immutable sources');const revision=git('rev-parse','HEAD');
 const business=[{kind:'skill',repo,path:skill,revision:'contract',name:'method',version:'1.0.0'},{kind:'code',repo,path:'business.mjs',revision:'contract'}];
 const host=[...Object.entries(profile.profile.files),[profilePath,hash(JSON.stringify(profile))]].map(([p,d])=>({kind:p===skill?'skill':'code',repo,path:p,revision,digest:'sha256:'+d,purpose:'foundation_host'}));
 const document={runtime:{kind:'commander-foundation-v1',profile_ref:{repo,path:profilePath,revision,digest:host.at(-1).digest}},activities:[{key:'work',implementation_bindings:[...business,...host]}]};
 return {root,profile,profilePath,document,business,host,put,read:p=>fs.readFileSync(path.join(root,p),'utf8')};
}
test('host delivery bindings preserve one original business Skill and its entire code set',async t=>{
 const f=fixture(t),{partitionFoundationBindings}=await import(helper),m=partitionFoundationBindings({document:f.document,repoRoot:f.root,read:f.read});assert.deepEqual(m.get('work'),f.business);
 f.put(f.profilePath,'working tree drift');assert.deepEqual(partitionFoundationBindings({document:f.document,repoRoot:f.root,read:f.read}).get('work'),f.business,'authority is fixed Git profile, not working tree');
});
test('purpose cannot hide extra, missing, duplicated or wrongly pinned host sources',async t=>{
 const f=fixture(t),{partitionFoundationBindings}=await import(helper);
 for(const mutate of [d=>d.activities[0].implementation_bindings.at(-1).revision='d'.repeat(40),d=>d.activities[0].implementation_bindings.at(-1).digest='sha256:'+'e'.repeat(64),d=>d.activities[0].implementation_bindings.at(-1).path='foreign.mjs',d=>d.activities[0].implementation_bindings.pop(),d=>d.activities[0].implementation_bindings.push({...d.activities[0].implementation_bindings.at(-1)}),d=>d.activities[0].implementation_bindings.at(-1).purpose='anything']){
  const d=structuredClone(f.document);mutate(d);assert.throws(()=>partitionFoundationBindings({document:d,repoRoot:f.root,read:f.read}),/FOUNDATION_HOST_/);
 }
});
test('独立运行依赖随候选提交冻结，保持原业务方法和历史主机文件集合', async t => {
 const f=fixture(t),{partitionFoundationBindings}=await import(helper);
 const path='services/phone-adb-controller/preflight-pg-lock.json';
 const binding={kind:'code',purpose:'deployment_lock',repo:f.host[0].repo,path,revision:'contract'};
 const bindings=f.document.activities[0].implementation_bindings;
 bindings.push(binding);
 f.put(path,'固定预检依赖');
 const check=()=>partitionFoundationBindings({document:f.document,repoRoot:f.root,read:f.read});
 assert.deepEqual(check().get('work'),f.business);
 bindings.push({...binding});
 assert.throws(check,/FOUNDATION_HOST_DEPLOYMENT_LOCK/);
 bindings.pop();
 binding.purpose='foundation_host';
 assert.throws(check,/FOUNDATION_HOST_COMPONENT_SET/);
 assert.deepEqual(partitionFoundationBindings({document:f.document,repoRoot:f.root,read:f.read,historical:true}).get('work'),f.business);
 binding.purpose='deployment_lock';
 binding.path='unrelated.mjs';
 assert.throws(check,/FOUNDATION_HOST_DEPLOYMENT_LOCK/);
});
test('host label cannot swallow the business Skill or execute different Skill contents or central origin',async t=>{
 const f=fixture(t),{partitionFoundationBindings}=await import(helper),call=d=>partitionFoundationBindings({document:d,repoRoot:f.root,read:f.read});
 const swallowed=structuredClone(f.document);swallowed.activities[0].implementation_bindings.shift();assert.throws(()=>call(swallowed),/FOUNDATION_HOST_BUSINESS_SKILL/);
 f.put(f.business[0].path,'different business method');assert.throws(()=>call(f.document),/FOUNDATION_HOST_EXECUTED_SKILL/);f.put(f.business[0].path,'one fixed method');
 const lock=JSON.parse(f.read('.skills-source.json'));lock.revision='f'.repeat(40);f.put('.skills-source.json',JSON.stringify(lock));assert.throws(()=>call(f.document),/FOUNDATION_HOST_SKILL_ORIGIN/);
});
test('Phone workflow fixed profile validation has ancestry available and refuses missing shallow source',async t=>{
 const {parse}=await import('yaml'),workflow=parse(fs.readFileSync(new URL('../../../.github/workflows/ci-l3-code.yml',import.meta.url),'utf8'));
 const checkout=workflow.jobs['phone-workflow-test'].steps.find(s=>s.uses==='actions/checkout@v4');
 assert.equal(checkout.with?.['fetch-depth'],0,'tests calling collectMethods must load the fixed profile ancestor');
 const f=fixture(t),{partitionFoundationBindings}=await import(helper),revision=f.document.runtime.profile_ref.revision;
 f.put('later.txt','definition commit follows product');execFileSync('git',['-C',f.root,'add','.']);execFileSync('git',['-C',f.root,'-c','core.hooksPath=/dev/null','-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','test: later definition']);
 const shallow=f.root+'-shallow';t.after(()=>fs.rmSync(shallow,{recursive:true,force:true}));execFileSync('git',['clone','--quiet','--depth=1','file://'+f.root,shallow],{stdio:'pipe'});
 const check=()=>partitionFoundationBindings({document:f.document,repoRoot:shallow,read:p=>fs.readFileSync(path.join(shallow,p),'utf8')});
 assert.throws(check,/FOUNDATION_HOST_FIXED_SOURCE/);
 execFileSync('git',['-C',shallow,'fetch','--quiet','--unshallow'],{stdio:'pipe'});assert.deepEqual(check().get('work'),f.business);assert.equal(execFileSync('git',['-C',shallow,'rev-parse',revision],{encoding:'utf8'}).trim(),revision);
});

test('105 当前声明不能覆盖未声明独立版本的归档', async t => {
 const f = fixture(t);
 const {partitionFoundationBindings} = await import(helper);
 f.document.contract_key = 'douyin_inbox_review';
 const check = () => partitionFoundationBindings({document:f.document, repoRoot:f.root, read:f.read});
 for (const revision of ['e'.repeat(40), 'main', null, {revision:'e'.repeat(40)}]) {
  f.put('product-map/workflow-skill-sources.json', JSON.stringify({douyin_inbox_review:revision}));
  assert.throws(check, /SKILL_/);
 }
});

test('历史工作流声明从明确指定的缓存读取，本地缓存可以缺少该提交', async t => {
 const {workflowSources} = await import(helper);
 const workspace = fixture(t), source = fixture(t);
 const git = (root, ...args) => execFileSync('git', ['-C',root,...args], {encoding:'utf8',stdio:'pipe'}).trim();
 function commit(root) {
  git(root, 'add', '.');
  git(root, '-c','core.hooksPath=/dev/null','-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','test: historical source');
  return git(root, 'rev-parse', 'HEAD');
 }
 const skill = 'services/phone-adb-controller/skills/douyin-leadgen-105/SKILL.md';
 const loader = '固定加载器', payload = '历史工作流';
 source.put('distribution/skills_source.py', loader);
 source.put('method.md', payload);
 const files = [{path:skill, source:'method.md', sha256:hash(payload)}];
 source.put('distribution/catalog.json', JSON.stringify({version:1, profiles:{zenithjoy:{origin:workspace.host[0].repo, files}}}));
 const pin = commit(source.root);
 const pins = 'product-map/workflow-skill-sources.json';
 workspace.put(pins, JSON.stringify({douyin_inbox_review:pin}));
 workspace.put('.skills-source.json', JSON.stringify({...JSON.parse(workspace.read('.skills-source.json')), loader_sha256:hash(loader)}));
 const base = commit(workspace.root);
 workspace.put(pins, '{}');
 const readBase = name => git(workspace.root, 'show', base+':'+name);
 git(workspace.root, 'init', '-q', '.skills-source');
 assert.throws(() => workflowSources(workspace.root, readBase, base).read(skill));
 assert.equal(workflowSources(workspace.root, readBase, base, source.root).read(skill).toString(), payload);
});

test('独立工作流同根锁时业务随合同，异版时业务与宿主共同固定到匹配档案', async t => {
 const {partitionFoundationBindings} = await import(helper);
 const f = fixture(t), workflow = 'douyin_inbox_review', pin = 'a'.repeat(40);
 const skill = 'services/phone-adb-controller/skills/douyin-leadgen-105/SKILL.md';
 const file = 'services/phone-adb-controller/registered-activity/profiles/' + workflow + '.json';
 const lock = JSON.parse(f.read('.skills-source.json')), pins = {[workflow]:pin};
 const profile = JSON.stringify({
  contract:{workflow, activities:[{key:'work'}]},
  profile:{skill_source:{repository:lock.repository, revision:pin}, files:{[skill]:hash('method')},
   workflow_agent:{workflow_skill:skill}, skill_runtime:{activities:{work:{skill}}}},
 });
 f.put(file, profile);
 f.put('product-map/workflow-skill-sources.json', JSON.stringify(pins));
 f.put(skill, 'method');
 const archive = revision => {
  f.put('.skills-source.json', JSON.stringify({...lock, revision}));
  const git = (...args) => execFileSync('git', ['-C',f.root,...args], {encoding:'utf8',stdio:'pipe'}).trim();
  git('add', '.');
  git('-c','core.hooksPath=/dev/null','-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','test: archive');
  return git('rev-parse', 'HEAD');
 };
 const wrong = archive(lock.revision), right = archive(pin);
 f.put('.skills-source.json', JSON.stringify(lock));
 function check(revision, business = revision) {
  const repo = f.host[0].repo, ref = {repo, revision, path:file, digest:'sha256:'+hash(profile)};
  const document = {contract_key:workflow, runtime:{kind:'commander-foundation-v1', profile_ref:ref},
   activities:[{key:'work', implementation_bindings:[
    {kind:'skill', repo, path:skill, revision:business},
    {...ref, kind:'code', purpose:'foundation_host'},
    {kind:'skill', repo, path:skill, revision, digest:'sha256:'+hash('method'), purpose:'foundation_host'},
   ]}]};
  return partitionFoundationBindings({document, repoRoot:f.root, read:f.read, sources:{pins, read:f.read}});
 }
 assert.throws(() => check(wrong, 'contract'), /FOUNDATION_HOST_SKILL_ORIGIN/);
 assert.throws(() => check(wrong), /FOUNDATION_HOST_SKILL_ORIGIN/);
 assert.throws(() => check(right, 'contract'), /FOUNDATION_HOST_EXECUTED_SKILL/);
 assert.throws(() => check(right, wrong), /FOUNDATION_HOST_EXECUTED_SKILL/);
 assert.equal(check(right).get('work')[0].revision, right);
 f.put('.skills-source.json', JSON.stringify({...lock, revision:pin}));
 assert.equal(check(right, 'contract').get('work')[0].revision, 'contract');
 assert.throws(() => check(right), /FOUNDATION_HOST_EXECUTED_SKILL/);
 assert.throws(() => check(right, wrong), /FOUNDATION_HOST_EXECUTED_SKILL/);
 assert.throws(() => check(wrong, 'contract'), /FOUNDATION_HOST_SKILL_ORIGIN/);
});

test('Commander 只随所属工作流的独立来源读取，缺少固定提交时拒绝回退', async t => {
 const {workflowSources} = await import(helper);
 const workspace = fixture(t), source = fixture(t);
 const prefix = 'services/phone-adb-controller/commander/skills/';
 const commander = prefix+'wf-douyin_video_processing/SKILL.md';
 const other = prefix+'wf-douyin_comment_scoring/SKILL.md';
 const unknown = prefix+'wf-douyin_video_processing/other.md';
 for (const file of [commander, other, unknown]) workspace.put(file, '本地正文');
 const loader = '固定加载器', payload = '新版 102 Commander';
 source.put('distribution/skills_source.py', loader);
 source.put('commander.md', payload);
 const files = [{path:commander, source:'commander.md', sha256:hash(payload)}];
 source.put('distribution/catalog.json', JSON.stringify({version:1, profiles:{zenithjoy:{origin:workspace.host[0].repo, files}}}));
 const git = (...args) => execFileSync('git', ['-C',source.root,...args], {encoding:'utf8',stdio:'pipe'}).trim();
 git('add', '.');
 git('-c','core.hooksPath=/dev/null','-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','test: fixed commander');
 workspace.put('.skills-source.json', JSON.stringify({...JSON.parse(workspace.read('.skills-source.json')), loader_sha256:hash(loader)}));
 workspace.put('product-map/workflow-skill-sources.json', JSON.stringify({douyin_video_processing:git('rev-parse','HEAD')}));
 source.put('commander.md', '未提交的修改');
 const {read} = workflowSources(workspace.root, workspace.read, undefined, source.root);
 assert.equal(read(commander).toString(), payload);
 assert.equal(read(other), '本地正文');
 assert.equal(read(unknown), '本地正文');
 assert.throws(() => workflowSources(workspace.root, workspace.read, undefined, workspace.root).read(commander));
});

test('候选扩充块式和行内附件时保留下一行宿主协议',async()=>{
 const {replaceSupportFiles}=await import('../workflow-skill-candidate.mjs');
 const {parse}=await import('yaml');
 for(const files of ['\n        - index.json\n        - lease.md', ' [index.json, lease.md]']){
   const text=`implementation:
  foundation_registration:
    workflow_agent:
      support_files:${files}
    protocol: commander-foundation-v1
`;
   const support=['index.json','lease.md','receipt.md'];
   const expected=parse(text);
   expected.implementation.foundation_registration.workflow_agent.support_files=support;
   assert.deepEqual(parse(replaceSupportFiles(text,support)),expected);
 }
});

test('真实候选入口按文件闭包处理独有、跨流程、未绑定和共享方法，恢复到原始树', async t => {
 const {spawnSync}=await import('node:child_process');
 const {fileURLToPath}=await import('node:url');
 const repo=fileURLToPath(new URL('../../../',import.meta.url));
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'workflow-candidate-'));
 t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
 const workspace=path.join(temp,'workspace'), source=path.join(temp,'source');
 const git=(root,...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8',stdio:'pipe'}).trim();
 const read=(root,file)=>JSON.parse(fs.readFileSync(path.join(root,file)));
 const lock=read(repo,'.skills-source.json');
 const key='douyin_video_processing', other='douyin_video_discovery';
 const pins=read(repo,'product-map/workflow-skill-sources.json');
 const cache=process.env.SKILLS_SOURCE_DIR||path.join(repo,'.skills-source');
 for(const [from,to,name,revision] of [[repo,workspace,'perfectuser21/zenithjoy-workspace','HEAD'],[cache,source,lock.repository,pins[key]]]){
   if(to===source)git(repo,'init','-q',to);
   else git(repo,'clone','-q','--no-checkout','--shared',from,to);
   git(to,'remote',to===source?'add':'set-url','origin','https://github.com/'+name+'.git');
   if(to===source){
     const commits=new Set([lock.revision,...Object.values(pins)]);
     git(to,'fetch','-q','--no-tags','--depth=1',from,...[...commits].map(sha=>sha+':refs/heads/pinned-'+sha));
     // 与实际 CI 相同，共享核验对象已缓存但没有可克隆的本地分支。
     const verifier=JSON.parse(git(from,'show',pins[key]+':distribution/verification-source.json'));
     git(to,'fetch','-q','--no-tags','--depth=1',from,verifier.revision);
   }
   git(to,'checkout','-q','--detach',revision);
 }
 const branch='cp-12271951-skill-export';
 git(workspace,'checkout','-qb',branch);
 fs.symlinkSync(path.join(repo,'node_modules'),path.join(workspace,'node_modules'),'dir');
 const catalog=read(source,'distribution/catalog.json');
 const edit=(suffix,change)=>{
   const row=catalog.profiles.zenithjoy.files.find(entry=>entry.path.endsWith(suffix));
   const file=path.join(source,row.source);
   const content=change(fs.readFileSync(file,'utf8'));
   fs.writeFileSync(file,content);
   row.sha256=hash(content);
 };
 function commitFixture(){
   fs.writeFileSync(path.join(source,'distribution/catalog.json'),JSON.stringify(catalog));
   git(source,'-c','core.hooksPath=.git/fixture-hooks','-c','user.name=Fixture','-c','user.email=test@example.invalid','commit','-qam','test: isolated skill sample');
   const revision=git(source,'rev-parse','HEAD');
   git(source,'update-ref','refs/remotes/origin/main',revision);
   return revision;
 }
 const bump=text=>text.replace(/^(\s*version:\s*["']?\d+\.\d+\.)(\d+)/m,(_,prefix,n)=>prefix+(Number(n)+1));
 let version;
 edit('/douyin-leadgen-activity-102-collection/SKILL.md',text=>{
   const updated=bump(text);
   version=updated.match(/\bversion:\s*["']?(\d+\.\d+\.\d+)/)[1];
   return updated.replace('\n## ', '\n隔离方法样本。\n\n## ');
 });
 const support='services/phone-adb-controller/skills/douyin-leadgen-102/references/criteria.md';
 const entry={path:support,source:'business-skills/zenithjoy/'+support,mode:'100644',sha256:hash('复核标准')};
 catalog.profiles.zenithjoy.files.push(entry);
 fs.writeFileSync(path.join(source,entry.source),'复核标准');
 git(source,'add',entry.source);
 edit('/douyin-leadgen-102/SKILL.md',text=>bump(text).replace(
   'activity-methods.json\n','activity-methods.json\n    - '+support+'\n').replace(
   /^(\| `collection` \| .* \| `)\d+\.\d+\.\d+(` \|)$/m,(_,prefix,suffix)=>prefix+version+suffix));
 edit('/wf-'+key+'/SKILL.md',bump);
 edit('/douyin-leadgen-102/references/activity-methods.json',text=>{
   const index=JSON.parse(text);
   index.activities.find(row=>row.activity_ref===key+'.collection').skill_version=version;
   return JSON.stringify(index,null,2)+'\n';
 });
 edit('/douyin-leadgen-104/SKILL.md',bump);
 const revision=commitFixture(), output=path.join(temp,'output');
 const id='d77110f5-fb14-48ea-984b-cf760c7222b4';
 const task={id,task_type:'dev',status:'in_progress',claimed_by:'owner',claimed_at:'2026-12-27T11:00:00Z',
   payload:{repo:'zenithjoy-workspace',branch,base_sha:git(workspace,'rev-parse','HEAD')}};
 const stub=path.join(temp,'brain.mjs');
 fs.writeFileSync(stub,`let calls=0;
   globalThis.fetch=async url=>{
     if(String(url)!=='http://localhost:5221/api/brain/tasks/${id}') throw Error('unexpected Brain request');
     const task=JSON.parse(process.env.FIXTURE_TASK);
     if(++calls===2 && process.env.FIXTURE_RECLAIM) task.claimed_at='2026-12-27T11:01:00Z';
     return Response.json(task);
   };`);
 const runAs=(owner,reclaim,sha,...args)=>spawnSync(process.execPath,['--import',stub,'scripts/product-map/cli.mjs','skill-candidate',
   '--source',source,'--workflow',key,'--revision',sha,...args],{cwd:workspace,encoding:'utf8',env:{...process.env,
   TASK_ID:owner?id:'',DEV_CLAIM_JSON:JSON.stringify({claimer:'owner'}),BRAIN_API_URL:'http://localhost:5221',FIXTURE_TASK:JSON.stringify(owner),FIXTURE_RECLAIM:reclaim?'1':''}});
 const run=(...args)=>runAs(task,false,...args);
 const rejected=(pattern,...args)=>{
   const result=run(revision,'--output',output,...args);
   assert.equal(result.status,1,result.stderr);
   assert.match(result.stderr,pattern);
   assert.equal(fs.existsSync(output),false);
 };
 const unidentified=runAs(null,false,revision,'--output',output);
 assert.equal(unidentified.status,1);
 assert.match(unidentified.stderr,/缺有效 Brain 任务 UUID/);
 assert.equal(fs.existsSync(output),false);
 for(const wrong of [{claimed_by:'other'},{lease_until:'2001-01-01T00:00:00Z'},{status:'completed'},{task_type:'ops'},{claimed_at:null},
   {payload:{...task.payload,repo:'cecelia'}},{payload:{...task.payload,branch:'cp-other'}},
   {payload:{...task.payload,base_sha:'0'.repeat(40)}}]) {
   const denied=runAs({...task,...wrong},false,revision,'--output',output);
   assert.equal(denied.status,1,denied.stderr);
   assert.match(denied.stderr,/原单|merge-base/);
   assert.equal(fs.existsSync(output),false);
 }
 git(source,'update-ref','refs/remotes/origin/main',pins[key]);
 rejected(/origin\/main/);
 git(source,'update-ref','refs/remotes/origin/main',revision);
 const dirt=path.join(workspace,'untracked-fixture.txt');
 fs.writeFileSync(dirt,'未提交的原件');
 rejected(/干净的 Workspace/);
 assert.equal(fs.readFileSync(dirt,'utf8'),'未提交的原件');
 fs.unlinkSync(dirt);
 fs.writeFileSync(output,'保留原文件');
 const conflict=run(revision,'--output',output);
 assert.equal(conflict.status,1);
 assert.match(conflict.stderr,/目标不是目录/);
 assert.equal(fs.readFileSync(output,'utf8'),'保留原文件');
 fs.unlinkSync(output);
 const preview=runAs(null,false,revision);
 assert.equal(preview.status,0,preview.stderr);
 const plan=JSON.parse(preview.stdout);
 assert.equal(plan.status,'review_required');
 assert.ok(plan.changed.includes(support),'新增主编排交接必须进入候选');
 assert.ok(!plan.excluded.includes(support));
 assert.deepEqual(plan.missing,[key+'.collection']);
 assert.equal(plan.files.length,5);
 assert.deepEqual(plan.derivedReferences,[{workflow:other,activities:['preflight','cleanup']}]);
 assert.ok(plan.excluded.some(file=>file.endsWith('104/SKILL.md')));
 const evidence=path.join(temp,'fixture.json');
 const assessment=plan.required[key+'.collection'];
 for(const field of ['previous_skill_digest','current_skill_digest','contract_digest']) assert.match(assessment[field],/^[a-f0-9]{64}$/);
 Object.assign(assessment,{reviewed_by:'fixture-only',reason:'隔离回归测试中生成的说明，禁止用于正式评审。'});
 fs.writeFileSync(evidence,JSON.stringify({[key+'.collection']:{...assessment,previous_skill_digest:'0'.repeat(64)}}));
 rejected(/原摘要不符/,'--method-compatibility',evidence);
 fs.writeFileSync(evidence,JSON.stringify(plan.required));
 const link=path.join(temp,'workspace-link');
 fs.symlinkSync(workspace,link,'dir');
 for(const target of [path.join(workspace,'inside'),path.join(link,'inside'),path.join(source,'inside')]){
   const denied=spawnSync(process.execPath,['--preserve-symlinks-main',path.join(link,'scripts/product-map/cli.mjs'),
     'skill-candidate','--source',source,'--workflow',key,'--revision',revision,
     '--method-compatibility',evidence,'--output',target],{cwd:workspace,encoding:'utf8'});
   assert.equal(denied.status,1,denied.stderr);
   assert.match(denied.stderr,/仓外目录/);
   assert.equal(fs.existsSync(target),false);
 }
 const lost=runAs(task,true,revision,'--method-compatibility',evidence,'--output',output);
 assert.equal(lost.status,1,lost.stderr);
 assert.match(lost.stderr,/生成期间原单执行权已改变/);
 assert.equal(fs.existsSync(output),false);
 const result=run(revision,'--method-compatibility',evidence,'--output',output);
 assert.equal(result.status,0,result.stderr);
 const report=read(output,'report.json');
 assert.equal(report.status,'verified');
 assert.equal(report.archive,plan.archive);
 assert.equal(report.restore_tree,git(workspace,'rev-parse','HEAD^{tree}'));
 assert.equal(git(workspace,'status','--porcelain'),'');
 assert.equal(git(workspace,'rev-parse','HEAD'),plan.base);
 assert.equal(read(output,'verification.json').status,'built_not_registered');
 git(workspace,'fetch','-q',path.join(output,'candidate.bundle'),'refs/heads/'+report.branch);
 assert.equal(git(workspace,'rev-parse','FETCH_HEAD'),report.candidate);
 assert.equal(git(workspace,'diff',plan.base,report.candidate,'--','.skills-source.json'),'');
 const profileAt=sha=>JSON.parse(git(workspace,'show',sha+':services/phone-adb-controller/registered-activity/profiles/'+key+'.json')).profile;
 const candidateProfile=profileAt(report.candidate);
 assert.ok(candidateProfile.workflow_agent.support_files.includes(support));
 assert.ok(Object.hasOwn(candidateProfile.files,support));
 const after=JSON.parse(git(workspace,'show',report.candidate+':product-map/workflow-skill-sources.json'));
 assert.deepEqual(after,{...pins,[key]:revision});
 git(workspace,'merge','--ff-only','--quiet',report.candidate);
 const reverse=run(pins[key]);
 assert.equal(reverse.status,1,reverse.stderr);
 assert.match(reverse.stderr,/必须包含当前固定版本/);
 assert.equal(fs.existsSync(path.join(temp,'older')),false);
 const rollbackDir=path.join(temp,'rollback');
 const wrong=run(pins[key],'--rollback-to',report.candidate);
 assert.equal(wrong.status,1);
 assert.match(wrong.stderr,/ROLLBACK_(PIN_MISMATCH|UNCHANGED)/);
 const rolled=run(pins[key],'--rollback-to',plan.base,'--output',rollbackDir);
 assert.equal(rolled.status,0,rolled.stderr);
 const back=JSON.parse(rolled.stdout);
 assert.equal(back.status,'verified');
 assert.deepEqual(back.missing,[]);
 assert.deepEqual(back.rollback,{workflow:key,workspace:plan.base});
 git(workspace,'fetch','-q',path.join(rollbackDir,'candidate.bundle'),back.branch);
 assert.deepEqual(JSON.parse(git(workspace,'show',back.candidate+':product-map/workflow-skill-sources.json')),pins);
 assert.deepEqual(profileAt(back.candidate).workflow_agent,profileAt(plan.base).workflow_agent);
 assert.ok(!Object.hasOwn(profileAt(back.candidate).files,support));
 assert.equal(git(workspace,'diff',plan.base,back.candidate,'--','.skills-source.json',
   ...Object.keys(pins).filter(k=>k!==key).flatMap(k=>['product-map/contracts/'+k+'.yaml',
    'services/phone-adb-controller/registered-activity/profiles/'+k+'.json'])), '');
 assert.equal(read(rollbackDir,'verification.json').status,'built_not_registered');
 assert.equal(git(workspace,'status','--porcelain'),'');
 git(workspace,'checkout','-q','--detach',plan.base);
 edit('/douyin-leadgen-activity-102-preflight/SKILL.md',bump);
 const blocked=run(commitFixture());
 assert.equal(blocked.status,1);
 assert.match(blocked.stderr,/共享依赖.*douyin_video_discovery.*douyin_video_processing/);
});
