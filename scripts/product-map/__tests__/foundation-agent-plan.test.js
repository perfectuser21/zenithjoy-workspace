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
 const {parse}=await import('yaml');
 const {skillAcceptanceDefinition}=await import('../../../services/phone-adb-controller/deployment-skill-acceptance.mjs');
 const read=path=>fs.readFileSync(new URL('../../../'+path,import.meta.url));
 for(const key of ['douyin_video_discovery','douyin_video_processing','douyin_comment_scoring','douyin_lead_outreach']){
  const {skill}=skillAcceptanceDefinition(key,read);
  const source=parse(read('product-map/contracts/'+key+'.yaml').toString());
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

test('发布档案必须引用主线可达提交，避免压缩合并后引用丢失',async()=>{
 const {parse}=await import('yaml');
 const git=(...args)=>spawnSync('git',['--no-replace-objects',...args],{encoding:'utf8'});
 const base=git('rev-parse','--verify','refs/remotes/origin/main^{commit}').status===0?'refs/remotes/origin/main':'HEAD';
 for(const key of ['douyin_video_discovery','douyin_video_processing','douyin_comment_scoring','douyin_lead_outreach']){
  const source=parse(fs.readFileSync(new URL('../../../product-map/contracts/'+key+'.yaml',import.meta.url),'utf8'));
  const {revision}=source.runtime.profile_ref;
  assert.match(revision,/^[a-f0-9]{40}$/);
  assert.equal(git('merge-base','--is-ancestor',revision,base).status,0,key+' 的档案引用在主线不可达 '+revision);
 }
});
