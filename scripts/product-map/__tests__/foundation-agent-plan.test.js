import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {parse} from 'yaml';
import {readWorkflow} from './helpers/workflow-sources.js';
import test from'node:test';import assert from'node:assert/strict';import fs from'node:fs';import{spawnSync}from'node:child_process';import Ajv from'ajv/dist/2020.js';
import{loadContractsFromDisk}from'../contracts-lib.mjs';import{planFor,foundationPlan}from'../wf-plan.mjs';
test('agent activity runtime has the existing worker protocol and no legacy script entry',()=>{
 const s=JSON.parse(fs.readFileSync(new URL('../../../product-map/contracts/activity-contract.schema.json',import.meta.url)));
 const validate=new Ajv({strict:false}).compile(s.$defs.runtime);
 assert.equal(validate({phase:'source',entry:'services/phone-adb-controller/leadgen-foundation/worker.mjs',executor_kind:'agent',protocol:'json-stdio-v1'}),true);
 assert.equal(validate({phase:'source',entry:'services/phone-adb-controller/registered-activity/adapter.mjs',executor_kind:'agent',protocol:'json-stdio-v1'}),true);
 assert.equal(validate({phase:'source',entry:'host.mjs',executor_kind:'agent',protocol:'json-stdio-v1'}),true);
 assert.equal(validate({phase:'source',entry:'legacy.sh'}),true);
 assert.equal(validate({phase:'source',entry:'other.mjs',executor_kind:'agent',protocol:'json-stdio-v1'}),false);
});
test('Foundation cannot execute through wf-run, while legacy sh planning remains valid',()=>{
 const c=loadContractsFromDisk();const r=planFor(c,'douyin_video_processing',{allowMissing:true});assert.equal(r.ok,false);assert.match(r.errors.join(' '),/FOUNDATION_API_ONLY/);assert.equal(r.env,undefined);
 const shell=spawnSync('/bin/sh',['-c',foundationPlan('douyin_video_processing')+'\nprintf forbidden'],{encoding:'utf8'});assert.equal(shell.status,64);assert.equal(shell.stdout,'');
 assert.equal(planFor(c,'keyword_acquisition',{allowMissing:true}).ok,true);
});

test('四条发布合同由主 Agent 读取 Workflow，全部 Activity 仅绑定对应 Skill',async()=>{
 const {skillAcceptanceDefinition}=await import('../../../services/phone-adb-controller/deployment-skill-acceptance.mjs');
 const read=readWorkflow;
 for(const key of ['douyin_video_discovery','douyin_video_processing','douyin_comment_scoring','douyin_lead_outreach']){
  const source=parse(read('product-map/contracts/'+key+'.yaml').toString());
  const {skill}=skillAcceptanceDefinition(key,read,source);
  const registration=source.implementation.foundation_registration;
  assert.equal(registration.profile,'services/phone-adb-controller/registered-activity/profiles/'+key+'.json');
  const {contract,profile}=JSON.parse(read(registration.profile));
  assert.equal(contract.workflow,key);
  assert.equal(profile.workflow_agent.workflow_skill,skill.path);
  assert.deepEqual(profile.workflow_agent,registration.workflow_agent);
  assert.equal(profile.workflow_agent.result_verifier,undefined);
  assert.equal(profile.workflow_agent.resource_provider,undefined);
  assert.equal(profile.registered_activity,undefined);
  const methods=Object.fromEntries(skill.activities.map(a=>[a.activity_ref.split('.')[1],{skill:a.path}]));
  assert.deepEqual(profile.skill_runtime.activities,methods);
  assert.deepEqual(contract.activities.map(a=>a.key),Object.keys(methods));
  for(const activity of contract.activities){
   assert.equal(activity.runtime.executor_kind,'agent',activity.key);
   assert.equal(activity.runtime.entry,'host.mjs',activity.key);
  }
  assert.deepEqual(source.activities.map(a=>a.ref??key+'.'+a.key),skill.activities.map(a=>a.activity_ref));
  for(const activity of source.activities){
   if(activity.ref)continue; // 101 共用的预检、收尾由 102 原合同核验。
   assert.equal(activity.execution.primary_kind,'agent',activity.key);
   assert.equal(activity.runtime.executor_kind,'agent',activity.key);
   assert.equal(activity.runtime.entry,'host.mjs',activity.key);
   for(const step of activity.steps)assert.equal(step.implementation.ref,methods[activity.key].skill);
   assert.ok(activity.implementation_bindings.some(b=>b.kind==='skill'&&b.path===methods[activity.key].skill));
   for(const binding of activity.implementation_bindings){
    if(binding.kind==='skill')continue;
    // 发布器将共用宿主的 JSON 配置标为 code，仅允许这一份数据引用。
    assert.equal(binding.kind,'code');
    assert.equal(binding.purpose,'foundation_host');
    assert.equal(binding.path,registration.profile);
   }
  }
 }
});

function gitAt(cwd) {
 const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.startsWith('GIT_')));
 return (...args)=>spawnSync('git',['--no-replace-objects',...args],{
  cwd, encoding:'utf8', env:{...env,GIT_NO_LAZY_FETCH:'1',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null'},
 });
}
function squashedSource(git,main,revision,{key,ref}) {
 const tag='refs/tags/foundation-source-workflow-'+revision.slice(0,8);
 const target=git('rev-parse','--verify',tag+'^{commit}');
 if(target.status!==0||target.stdout.trim()!==revision)return false;
 const parent=git('show','-s','--format=%P',revision).stdout.trim();
 if(!/^[a-f0-9]{40}$/.test(parent)||git('merge-base','--is-ancestor',parent,main).status!==0)return false;

 const read=(commit,path)=>{
  const result=git('cat-file','blob',commit+':'+path);
  return result.status===0?result.stdout:null;
 };
 const pinned=parse(read(main,'product-map/contracts/'+key+'.yaml')??'')?.runtime?.profile_ref;
 if(!isDeepStrictEqual(pinned,ref)||ref.revision!==revision||ref.repo!=='perfectuser21/zenithjoy-workspace'||
    ref.path!=='services/phone-adb-controller/registered-activity/profiles/'+key+'.json')return false;
 const profile=read(revision,ref.path);
 if(!profile||git('diff','--quiet',main,revision,'--',ref.path).status!==0||
    ref.digest!=='sha256:'+createHash('sha256').update(profile).digest('hex'))return false;
 const pin=commit=>JSON.parse(read(commit,'product-map/workflow-skill-sources.json'))?.[key];
 const lock=JSON.parse(read(revision,'.skills-source.json'));
 return lock?.repository==='perfectuser21/zenithjoy-skills'&&/^[a-f0-9]{40}$/.test(lock.revision)&&
  pin(main)===lock.revision&&pin(revision)===lock.revision;
}

function sourceReachable(git,revision,candidate,workflow) {
 if(!/^[a-f0-9]{40}$/.test(revision))return false;
 const ancestor=ref=>git('merge-base','--is-ancestor',revision,ref).status===0;
 const main=['refs/remotes/origin/main','refs/heads/main'].find(ref=>
  git('rev-parse','--verify',ref+'^{commit}').status===0);
 if(!main)return !candidate&&ancestor('HEAD');
 if(ancestor(main))return true;
 if(workflow&&main==='refs/remotes/origin/main'&&squashedSource(git,main,revision,workflow))return true;
 if(!candidate||!ancestor('HEAD'))return false;
 const suffix=revision.slice(0,8);
 const refs=git('for-each-ref','--format=%(refname)','refs/tags/foundation-source-*-'+suffix);
 if(refs.status!==0)return false;
 return refs.stdout.trim().split('\n').some(ref=>{
  if(!/^refs\/tags\/foundation-source-[a-z0-9]+(?:-[a-z0-9]+)*-[a-f0-9]{8}$/.test(ref))return false;
  const target=git('rev-parse','--verify',ref+'^{commit}');
  return target.status===0&&target.stdout.trim()===revision;
 });
}

test('主线发布档案必须可达，未合并候选须固定同一祖先的持久标签',async()=>{
 const git=gitAt(new URL('../../../',import.meta.url));
 const gitRef=process.env.GITHUB_REF||git('symbolic-ref','--quiet','HEAD').stdout.trim();
 const candidate=/^refs\/(?:pull\/\d+\/(?:merge|head)|heads\/(?:cp-|feature\/).+)$/.test(gitRef);
 for(const key of ['douyin_video_discovery','douyin_video_processing','douyin_comment_scoring','douyin_lead_outreach']){
  const source=parse(fs.readFileSync(new URL('../../../product-map/contracts/'+key+'.yaml',import.meta.url),'utf8'));
  const {profile_ref:ref}=source.runtime;
  const {revision}=ref;
  assert.ok(sourceReachable(git,revision,candidate,{key,ref}),key+' 的档案缺少可达的固定来源 '+revision);
 }
});

async function sourceFixture(t){
 const {tmpdir}=await import('node:os');
 const {join}=await import('node:path');
 const root=fs.mkdtempSync(join(tmpdir(),'profile-pin-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const git=gitAt(root);
 const run=(...args)=>{
  const r=git('-c','core.hooksPath=/dev/null','-c','user.name=Fixture','-c','user.email=fixture@example.invalid',...args);
  assert.equal(r.status,0,r.stderr);
  return r.stdout.trim();
 };
 return {root,git,run};
}

test('无标签、标签错指、错误后缀或孤立提交不能作为候选来源，主线不能借用候选标签',async t=>{
 const {git,run}=await sourceFixture(t);
 run('init','--bare','-q');
 const tree=run('mktree');
 const main=run('commit-tree',tree,'-m','baseline');
 const candidate=run('commit-tree',tree,'-p',main,'-m','candidate');
 const orphan=run('commit-tree',tree,'-m','orphan');
 run('update-ref','refs/remotes/origin/main',main);
 run('update-ref','HEAD',candidate);
 const tag=sha=>'refs/tags/foundation-source-example-'+sha.slice(0,8);
 assert.ok(sourceReachable(git,main,false));
 assert.ok(!sourceReachable(git,candidate,true));
 run('update-ref',tag(candidate),main);
 run('update-ref',tag(candidate)+'0',candidate);
 assert.ok(!sourceReachable(git,candidate,true));
 run('update-ref',tag(orphan),orphan);
 assert.ok(!sourceReachable(git,orphan,true));
 run('update-ref',tag(candidate),candidate);
 assert.ok(!sourceReachable(git,candidate.slice(0,8),true));
 assert.ok(sourceReachable(git,candidate,true));
 assert.ok(!sourceReachable(git,candidate,false));
 run('update-ref','refs/remotes/origin/main',candidate);
 assert.ok(sourceReachable(git,candidate,false));
});

test('squash 归档须与主干已发布的档案、来源和固定标签一致',async t=>{
 const {join,dirname}=await import('node:path');
 const {root,git,run}=await sourceFixture(t);
 const write=(path,value)=>{
  fs.mkdirSync(dirname(join(root,path)),{recursive:true});
  fs.writeFileSync(join(root,path),JSON.stringify(value));
  run('add',path);
 };
 run('init','-q');
 const base=run('commit-tree',run('write-tree'),'-m','base');
 const key='sample', path='services/phone-adb-controller/registered-activity/profiles/sample.json';
 const pins='product-map/workflow-skill-sources.json', skill='a'.repeat(40);
 write(path,{workflow:key});
 write(pins,{[key]:skill});
 write('.skills-source.json',{repository:'perfectuser21/zenithjoy-skills',revision:skill});
 const tree=run('write-tree');
 const revision=run('commit-tree',tree,'-p',base,'-m','archive');
 const orphan=run('commit-tree',tree,'-m','unrelated');
 const unrelated=run('commit-tree',tree,'-p',orphan,'-m','foreign archive');
 const ref={revision,path,repo:'perfectuser21/zenithjoy-workspace',
  digest:'sha256:'+createHash('sha256').update(fs.readFileSync(join(root,path))).digest('hex')};
 const main='refs/remotes/origin/main';
 const tag=id=>'refs/tags/foundation-source-workflow-'+id.slice(0,8);
 const publish=profile_ref=>{
  write('product-map/contracts/sample.yaml',{runtime:{profile_ref}});
  run('update-ref',main,run('commit-tree',run('write-tree'),'-p',base,'-m','squash'));
 };
 const check=(profile=ref,candidate=false)=>sourceReachable(git,profile.revision,candidate,{key,ref:profile});
 run('update-ref',main,base);
 run('update-ref','HEAD',base);
 run('update-ref',tag(revision),revision);
 assert.equal(check(ref,true),false);
 publish(ref);
 assert.ok(check());
 assert.ok(check(ref,true));
 assert.equal(check({...ref,digest:'sha256:'+'0'.repeat(64)}),false);
 run('update-ref',tag(revision),base);
 assert.equal(check(),false);
 run('update-ref','-d',tag(revision));
 assert.equal(check(),false);
 run('update-ref',tag(revision),revision);
 for(const id of [orphan,unrelated]){
  run('update-ref',tag(id),id);
  publish({...ref,revision:id});
  assert.equal(check({...ref,revision:id}),false);
 }
 const bad={...ref,digest:'sha256:'+'0'.repeat(64)};
 publish(bad);
 assert.equal(check(bad),false);
 write(pins,{[key]:'b'.repeat(40)});
 publish(ref);
 assert.equal(check(),false);
 write(pins,{[key]:skill});
 write(path,{workflow:'different'});
 publish(ref);
 assert.equal(check(),false);
});

test('104 验收核对冻结档案、两项原文和只读范围，拒绝错版与缺项',async()=>{
 const {skillAcceptanceDefinition}=await import('../../../services/phone-adb-controller/deployment-skill-acceptance.mjs');
 const key='douyin_lead_outreach';
 const source=loadContractsFromDisk().contracts[key];
 const {skill,checks}=skillAcceptanceDefinition(key,readWorkflow,source);
 assert.deepEqual(skill.activities.map(a=>a.activity_ref),[key+'.preflight',key+'.cleanup']);
 assert.ok(checks.some(c=>c.section==='Workflow/只读核验'&&c.text.includes('不触机')));
 assert.ok(checks.some(c=>c.section===key+'.preflight/只读范围'&&c.text.includes('最早三张')));
 for(const path of [source.runtime.profile_ref.path,skill.path,skill.manifest.path,...skill.activities.map(a=>a.path)]){
  const drift=p=>p===path?Buffer.concat([readWorkflow(p),Buffer.from(' ')]):readWorkflow(p);
  assert.throws(()=>skillAcceptanceDefinition(key,drift,source),/摘要不符/);
 }
 for(const activities of [source.activities.slice(1),source.activities.toReversed()]){
  assert.throws(()=>skillAcceptanceDefinition(key,readWorkflow,{...source,activities}),/活动范围不符/);
 }
});

test('104 原四步验收只接受同版档案，不能与两步混用',async()=>{
 const {skillAcceptanceDefinition}=await import('../../../services/phone-adb-controller/deployment-skill-acceptance.mjs');
 const {execFileSync}=await import('node:child_process');
 const {workflowSources}=await import('../foundation-host-bindings.mjs');
 const {revision}=JSON.parse(readWorkflow('product-map/contracts/variants/douyin_lead_outreach.rollback.json'));
 const {read}=workflowSources(process.cwd(),path=>execFileSync('git',['--no-replace-objects','show',revision+':'+path]),revision);
 const key='douyin_lead_outreach';
 const original=parse(read('product-map/contracts/'+key+'.yaml').toString());
 const current=loadContractsFromDisk().contracts[key];
 const old=skillAcceptanceDefinition(key,read,original);
 assert.deepEqual(old.skill.activities.map(a=>a.activity_ref),['preflight','send_dm','write_back','cleanup'].map(s=>key+'.'+s));
 assert.throws(()=>skillAcceptanceDefinition(key,read,current),/档案摘要不符/);
 assert.throws(()=>skillAcceptanceDefinition(key,readWorkflow,original),/档案摘要不符/);
});
