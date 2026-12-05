import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {spawnSync} from 'node:child_process';import {createHash} from 'node:crypto';
import {foundationFixture} from './helpers/leadgen-foundation-fixture.mjs';
import {prepareLeadgenHost,createRuntime} from '../leadgen-foundation/adapter.mjs';
import {buildQualificationAgentOverlay} from '../qualification-agent-overlay.mjs';
test('独立 101 profile 装配脚本工具并保留原设备锁准入和 Agent Checker',async()=>{
 const f=await foundationFixture('101');try{
  const entry='services/phone-adb-controller/leadgen-foundation/lightweight-101-worker.mjs';
  const file=path.join(f.profile.cwd,entry);
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,'export async function runLightweight101HostTool() {}');
  f.profile.files[entry]=createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  f.profile.leadgen.discovery_variant='lightweight-host-script-v1';
  f.profile.skill_runtime.host_tools.kinds.push('light101-discover');
  const assembled=await prepareLeadgenHost(f);
  assert.match(fs.readFileSync(path.join(assembled.profile.cwd,'invoke.mjs'),'utf8'),/runLightweight101HostTool/);
  assert.equal(assembled.run.contract.activities[1].runtime.executor_kind,'agent');
  assert.equal(assembled.context.serial,'hardware');
  assert.equal(assembled.context.adb_serial,'localhost:15555');
  const skipped=spawnSync(process.execPath,['invoke.mjs','phone','direct','open-search','fixture'],{
   cwd:assembled.profile.cwd,encoding:'utf8',env:{...process.env,COMMANDER_ACTIVITY_KEY:'collect_videos',LEADGEN_LIGHT101_HOST_CALL:''},
  });
  assert.equal(skipped.status,2,skipped.stderr);
  assert.equal(JSON.parse(skipped.stdout).result.error,'LIGHT101_SCRIPT_REQUIRED');
  const phone=['-c',`
import json
from tool_scope import phone_args
c=json.load(open('context.json'))
tag=c['tasks']['101']['run_tag']
print(json.dumps(phone_args(c,'collect_videos',['search-video-tab',tag+'-vtab'])))
`];
  const blocked=spawnSync('python3',phone,{cwd:assembled.profile.cwd,encoding:'utf8'});
  assert.notEqual(blocked.status,0);
  assert.match(blocked.stderr,/DISCOVERY_VISUAL_OPERATION_REQUIRED/);
  const script=spawnSync('python3',phone,{cwd:assembled.profile.cwd,encoding:'utf8',env:{...process.env,LEADGEN_LIGHT101_HOST_CALL:'1'}});
  assert.equal(script.status,0,script.stderr);
  assert.deepEqual(JSON.parse(script.stdout).slice(0,4),['--profile','fixture-phone','--lock-owner',assembled.context.local_owner]);
 }finally{f.close();}
});
for(const workflow of ['101','102','103','104'])test(`foundation ${workflow} real source assembly is isolated, reusable and effect free`,async()=>{
 const f=await foundationFixture(workflow);try{
  if(workflow==='102'){
   // The real Foundation Worker expands @node and pins the executable before calling the adapter.
   const stop=f.profile.skill_runtime.activities.collection.stop_checker;
   stop.command=fs.realpathSync(process.execPath);
   stop.command_sha256=createHash('sha256').update(fs.readFileSync(stop.command)).digest('hex');
  }
  const before=Date.now(),a=await prepareLeadgenHost(f);assert.equal(a.receipt.status,'assembled_not_started');
  assert.ok(a.receipt.assembled_at_ms>=before);assert.equal(a.context.run_start_ts,undefined);assert.equal(a.context.tasks[workflow].run_tag,f.run.run_id);
  assert.equal(a.context.actor,'foundation:fixture-machine');assert.equal(a.context.root_task_id,f.run.task_id);
  const sourceTools=fs.readFileSync(path.join(a.profile.cwd,'TOOLS.txt'),'utf8');
  assert.doesNotMatch(sourceTools,/顶层 `outputs`/);
  const tools=fs.readFileSync(path.join(a.profile.cwd,a.profile.skill_runtime.tools),'utf8');
  assert.ok(tools.startsWith(sourceTools));
  assert.doesNotMatch(tools,/预检先拿租约/);
  assert.equal(a.receipt.files[a.profile.skill_runtime.tools],createHash('sha256').update(tools).digest('hex'));
  assert.match(tools,/顶层 `outputs`/);
  assert.match(tools,/`outputs` 的键是合同声明的对象类型/);
  assert.match(tools,/按工具实际回执填写 `evidence`/);
  if(workflow==='101'){
   const phoneScope=spawnSync('python3',['-c',`
import json,sys
from tool_scope import phone_args
c=json.load(open('context.json'))
run=c['tasks']['101']['run_tag']
for command in ('search-video-tab','search-video-cards'):
 try: phone_args(c,'collect_videos',[command,run+'-fixture'])
 except ValueError as e:
  assert str(e)=='DISCOVERY_VISUAL_OPERATION_REQUIRED',str(e)
 else: raise AssertionError(command+' must fail before dispatch')
for args in [['foreground'],['snapshot-evidence',run+'-fixture'],['tap-evidence','100','100',run+'-fixture']]:
 assert phone_args(c,'collect_videos',args)
`],{cwd:a.profile.cwd,encoding:'utf8'});
   assert.equal(phoneScope.status,0,phoneScope.stderr);
   assert.match(sourceTools,/foreground.*snapshot-evidence.*tap-evidence/);
   assert.doesNotMatch(sourceTools,/→search-video-tab|→search-video-cards/);
   assert.match(tools,/discover_readback.*include_handoff:true/);
   assert.match(tools,/inspect_videos.*include_discovery_protection:true/);
   assert.match(tools,/invoke.*evidence_ref.*receipts\//);
   assert.match(tools,/不必重新读取原回执/);
   assert.match(tools,/discovery_metrics_observed_at/);
   assert.match(tools,/收尾.*snapshot-evidence.*fetch-native/);
   assert.match(tools,/run\.progress.*Checker/);
   assert.ok(a.receipt.files['business-runtime/discovery-metrics-queue.js']);
  }
  if(workflow==='102'){
   assert.match(tools,/收尾.*snapshot-evidence.*fetch-native/);
   const stop=a.profile.skill_runtime.activities.collection.stop_checker;
   assert.equal(stop.command,process.execPath);
   assert.equal(stop.command_sha256,createHash('sha256').update(fs.readFileSync(process.execPath)).digest('hex'));
   for(const name of [stop.entry,'collection-stop.mjs']){
    assert.equal(a.receipt.files[name],createHash('sha256').update(fs.readFileSync(path.join(a.profile.cwd,name))).digest('hex'));
   }
   const refused=spawnSync(stop.command,[path.join(a.profile.cwd,stop.entry)],{input:'{}',encoding:'utf8',timeout:5000});
   assert.equal(refused.status,1);assert.match(refused.stderr,/COLLECTION_STOP_UNCONFIRMED/);assert.equal(refused.stdout,'');
  }else assert.equal(a.receipt.files['collection-stop-entry.mjs'],undefined);
  for(const runtime of Object.values(a.profile.skill_runtime.activities)){
   assert.match(runtime.checker.evidence.provider.description,/先读 proposal.evidence/);
   assert.match(runtime.checker.evidence.provider.description,/只核对本轮实际适用的失败和幂等条件/);
  }
  const binding=JSON.parse(fs.readFileSync(path.join(a.profile.cwd,'checker-input/identity.json'),'utf8'));
  assert.deepEqual(binding.binding,a.receipt.identity);
  assert.equal(binding.business_deadline_ms,f.run.deadline_ms);
  assert.equal(binding.cleanup_deadline_ms,f.run.cleanup_deadline_ms);
  assert.equal(binding.expected_sender_id,a.context.sender_id??a.context.account);
  assert.equal(binding.binding_key,f.run.input.binding_key);
  assert.equal(binding.credentials,undefined);
  if(workflow==='104'){
   assert.equal(binding.approved_send.asset_sha256,a.context.authorization_asset.sha256);
   assert.equal(binding.approved_send.root_task_id,f.run.task_id);
   assert.equal(binding.approved_send.max_send_attempts,1);
   assert.equal(binding.approved_send.message,undefined);
   assert.equal(binding.approved_send.path,undefined);
  }
  assert.deepEqual(fs.readdirSync(path.join(a.profile.cwd,'receipts')),['.keep']);assert.deepEqual(fs.readdirSync(path.join(a.profile.cwd,'outreach-receipts')),['.keep']);
  const contextFile=path.join(a.profile.cwd,'context.json'),bytes=fs.readFileSync(contextFile),mtime=fs.statSync(contextFile).mtimeMs;
  const {canonical}=await import('../leadgen-foundation/context.mjs');f.run.input=JSON.parse(canonical(f.run.input));
  const b=await prepareLeadgenHost(f);assert.equal(b.receipt.recovered,true);assert.equal(b.receipt.assembled_at_ms,a.receipt.assembled_at_ms);assert.equal(fs.statSync(contextFile).mtimeMs,mtime);assert.deepEqual(fs.readFileSync(contextFile),bytes);
  const proof=JSON.parse(fs.readFileSync(a.context.verification.proof_manifest_path));assert.deepEqual(proof.fields,{});assert.equal(proof.identity.run_id,f.run.run_id);
  if(workflow==='104'){
   const exact=JSON.parse(fs.readFileSync(path.join(a.profile.cwd,'outreach-scope.json')));
   assert.deepEqual(Object.keys(exact).sort(),['record_id','comment_id','company_id','source_run','mark_run','target_douyin_id','line_key'].sort());
   assert.equal(exact.record_id,f.run.input.business.scope.record_id);assert.equal(exact.source_run,f.run.input.business.scope.source_102_run);
   assert.match(fs.readFileSync(path.join(a.profile.cwd,'invoke.mjs'),'utf8'),/LEADGEN_OUTREACH_MODE/);
   assert.deepEqual(a.profile.skill_runtime.codex, f.profile.skill_runtime.codex);
   assert.equal(a.receipt.files['codex-exact'], undefined);
  }
  await a.verifySource();
  for(const name of Object.keys(a.receipt.files).filter(n=>n.endsWith('.mjs')&&!n.startsWith('asr-runtime/'))){const r=spawnSync(process.execPath,['--check',path.join(a.profile.cwd,name)],{encoding:'utf8'});assert.equal(r.status,0,name+': '+r.stderr);}
  const python=spawnSync('python3',['-c',"import pathlib,sys; [compile(p.read_text(),str(p),'exec') for p in pathlib.Path(sys.argv[1]).rglob('*.py')]",a.profile.cwd],{encoding:'utf8'});assert.equal(python.status,0,python.stderr);
  fs.appendFileSync(contextFile,' ');await assert.rejects(a.verifySource(),/LEADGEN_RECOVERY_SOURCE/);
 }finally{f.close();}
});
test('foundation recovery rejects coordinated source and self-reported receipt hash tampering',async()=>{
 const f=await foundationFixture();try{
  const first=await prepareLeadgenHost(f),file=path.join(first.profile.cwd,'tools.py'),receiptFile=path.join(first.profile.cwd,'leadgen-host-receipt.json');
  fs.appendFileSync(file,'\n# foreign replacement\n');const receipt=JSON.parse(fs.readFileSync(receiptFile));receipt.files['tools.py']=createHash('sha256').update(fs.readFileSync(file)).digest('hex');fs.writeFileSync(receiptFile,JSON.stringify(receipt));
  await assert.rejects(prepareLeadgenHost(f),/LEADGEN_RECOVERY_SOURCE/);assert.match(fs.readFileSync(file,'utf8'),/foreign replacement/);
 }finally{f.close();}
});
test('foundation recovery never recreates missing mutable proof evidence',async()=>{
 const f=await foundationFixture();try{
  const first=await prepareLeadgenHost(f),proof=first.context.verification.proof_manifest_path;fs.unlinkSync(proof);
  await assert.rejects(prepareLeadgenHost(f),/LEADGEN_PROOF_MISSING/);assert.equal(fs.existsSync(proof),false);
 }finally{f.close();}
});
test('104 uses the common Agent launcher while the tool host owns the frozen exact scope',async()=>{
 const f=await foundationFixture('104');try{
  const binary=path.join(f.root,'codex-probe');fs.writeFileSync(binary,'#!/bin/sh\nprintf \'%s\\n\' "$LEADGEN_OUTREACH_MODE" "$LEADGEN_OUTREACH_SCOPE_FILE" "$1"\n',{mode:0o700});
  f.profile.skill_runtime.codex={command:binary,command_sha256:createHash('sha256').update(fs.readFileSync(binary)).digest('hex')};
  const before=process.env.LEADGEN_OUTREACH_MODE,a=await prepareLeadgenHost(f),probe=spawnSync(a.profile.skill_runtime.codex.command,['probe'],{encoding:'utf8',env:{PATH:process.env.PATH}});
  assert.equal(probe.status,0,probe.stderr);assert.equal(probe.stdout,'\n\nprobe\n');
  assert.equal(a.profile.skill_runtime.codex.command,binary);
  assert.equal(process.env.LEADGEN_OUTREACH_MODE,before);
  const invoke=fs.readFileSync(path.join(a.profile.cwd,'invoke.mjs'),'utf8');
  assert.match(invoke,/"LEADGEN_OUTREACH_MODE":"exact"/);
  assert.ok(invoke.includes(path.join(a.profile.cwd,'outreach-scope.json')));
 }finally{f.close();}
});
test('102 execution readback and Checker use the same raw fact implementation, with no specialized verdict',async()=>{
 const f=await foundationFixture('102');try{const a=await prepareLeadgenHost(f);
  assert.equal(fs.existsSync(path.join(a.profile.cwd,'production-readback-local.mjs')),false);assert.equal(fs.existsSync(path.join(a.profile.cwd,'checker.mjs')),false);
  for(const name of ['collection-readback.mjs','checker-facts-entry.mjs'])assert.match(fs.readFileSync(path.join(a.profile.cwd,name),'utf8'),/checker-facts.mjs/);
  assert.match(fs.readFileSync(path.join(a.profile.cwd,'collection-readback.mjs'),'utf8'),/relation.*comments/);
 }finally{f.close();}
});
test('101 start Checker receives the original frozen search request',async()=>{
 const f=await foundationFixture('101');try{
  const a=await prepareLeadgenHost(f),name='checker-input/input.json';
  const bytes=fs.readFileSync(path.join(a.profile.cwd,name));
  assert.deepEqual(JSON.parse(bytes),{
   task_id:f.run.task_id,run_id:f.run.run_id,run_tag:f.run.run_id,
   line:a.context.line,binding_key:f.run.input.binding_key,business:f.run.input.business,
  });
  assert.equal(a.receipt.files[name],createHash('sha256').update(bytes).digest('hex'));
  const evidence=a.profile.skill_runtime.activities.collect_videos.checker.evidence;
  assert.ok(evidence.roots.includes('checker-input'));
  assert.match(evidence.provider.description,/read_file.*checker-input\/input\.json/);
  fs.appendFileSync(path.join(a.profile.cwd,name),' ');
  await assert.rejects(a.verifySource(),/LEADGEN_RECOVERY_SOURCE/);
 }finally{f.close();}
});
test('102 emitted upstream scope carries controlled producer run identity for the actual reader',async()=>{
 const f=await foundationFixture('102');try{
  const a=await prepareLeadgenHost(f),c=JSON.parse(fs.readFileSync(path.join(a.profile.cwd,'context.json'))),video=c.verification['102'].video_ids[0];
  const {resolveProducerIdentity}=await import('../activity-upstream-source.mjs');
  assert.deepEqual(resolveProducerIdentity(c,'dedup',c.verification['102'].upstream[video]),{source_commit:'b'.repeat(40),profile:'different-producer-phone'});
  const evidence=JSON.parse(fs.readFileSync(path.join(a.profile.cwd,'checker-input/upstream.json')));
  assert.ok(a.receipt.files['checker-input/upstream.json']);
  assert.deepEqual(evidence.handoff.video,{video_id:video,video_url:'https://www.douyin.com/video/'+video,title:'fixture'});
  assert.equal(evidence.handoff.producer.run_tag,c.verification['102'].upstream[video].run);
  assert.deepEqual(evidence.claim,{op:'claim_videos',video_ids:[video],limit:c.max_candidates,config_required:true,source_run:null,line:c.line,run:c.run_tag});
  assert.match(a.profile.skill_runtime.activities.dedup.checker.evidence.provider.description,/checker-input\/upstream\.json/);
 }finally{f.close();}
});

function intentConfiguration(f){
 const hash=x=>createHash('sha256').update(x).digest('hex'),config=JSON.parse(fs.readFileSync(f.environment.LEADGEN_HOST_CONFIG)),b=config.bindings.customer,c=b.context;
 const original=JSON.parse(fs.readFileSync(c.authorization_asset.path)),state=path.join(f.root,'persistent-authorization');fs.mkdirSync(state,{mode:0o700});delete c.authorization_asset;
 const scope={...Object.fromEntries(['company_id','tenant_id','line','account','host','profile','serial','adb_serial'].map(k=>[k,c[k]])),sender_id:c.account,policy_id:c.verification.policy_id,policy_version:c.verification.policy_version,scope:f.run.input.business.scope,message_sha256:original.message_sha256};
 const intent={schema:'leadgen-send-authorization-intent/v1',machine_id:config.machine_id,decision_id:original.decision_id,authorizing_root_task_id:'33333333-3333-4333-8333-333333333333',scope,message:original.message,message_sha256:original.message_sha256,max_new_recipients:1,max_send_attempts:1,test_execution_daily_cap:100,company_policy_changed:false,requires_current_pause_and_daily_count_readback:true};
 const file=path.join(f.root,'intent.json');fs.writeFileSync(file,JSON.stringify(intent),{mode:0o600});Object.assign(b,{authorization_intent:{path:file,sha256:hash(fs.readFileSync(file))},authorization_state_root:state,authorization_message_sha256:original.message_sha256});
 const save=()=>{fs.writeFileSync(f.environment.LEADGEN_HOST_CONFIG,JSON.stringify(config));f.environment.LEADGEN_HOST_CONFIG_SHA256=hash(fs.readFileSync(f.environment.LEADGEN_HOST_CONFIG));};save();return {config,b,state,save};
}
test('104 runtime binds intent before a simulated task-create response and validates the original exact authorization',async()=>{
 const f=await foundationFixture('104');try{
  const setup=intentConfiguration(f),events=[];
  const kernel=path.join(f.profile.runtimeRoot,'scripts/commander-workflow');fs.mkdirSync(kernel,{recursive:true,mode:0o700});
  fs.writeFileSync(path.join(kernel,'skill-adapter.mjs'),'export async function createRuntime(options){return options;}');
  const createTask=async()=>{
   const {randomUUID}=await import('node:crypto');f.run.task_id=randomUUID();f.run.run_id=randomUUID();f.run.input.run_tag=f.run.run_id;events.push('task_created','worker_claimed');
   const runtime=await createRuntime(f);events.push('runtime_bound');
   const {validateAuthorization}=await import('../activity-104-context.mjs'),auth=validateAuthorization(runtime.run.input);assert.equal(auth.root_task_id,f.run.task_id);assert.equal(auth.max_send_attempts,1);
   assert.deepEqual(fs.readdirSync(path.join(runtime.profile.cwd,'outreach-receipts')),['.keep']);assert.equal(runtime.profile.skill_runtime.host_tools.kinds.includes('issue_authorization'),false);
   return runtime;
  };
  const runtime=await createTask();events.push('task_response');assert.deepEqual(events,['task_created','worker_claimed','runtime_bound','task_response']);
  const before=fs.readFileSync(runtime.run.input.authorization_asset.path),again=await createRuntime(f);assert.deepEqual(fs.readFileSync(again.run.input.authorization_asset.path),before);assert.equal(fs.readdirSync(setup.state).length,1);
 }finally{f.close();}
});
test('104 intent rejects a state directory beside the bundle inside the official run directory',async()=>{
 const f=await foundationFixture('104');try{
  const setup=intentConfiguration(f),runRoot=path.join(f.root,f.run.run_id),cwd=path.join(runRoot,'bundle');fs.mkdirSync(runRoot,{mode:0o700});fs.renameSync(f.profile.cwd,cwd);f.profile.cwd=cwd;
  const inside=path.join(runRoot,'authorizations');fs.mkdirSync(inside,{mode:0o700});setup.b.authorization_state_root=inside;setup.save();
  await assert.rejects(prepareLeadgenHost(f),/LEADGEN_AUTHORIZATION_STATE_ROOT/);assert.deepEqual(fs.readdirSync(inside),[]);
 }finally{f.close();}
});
test('foundation recovery survives the official host normalization of equivalent input object keys',async()=>{
 const f=await foundationFixture('102');try{
  const first=await prepareLeadgenHost(f),bytes=fs.readFileSync(path.join(first.profile.cwd,'context.json'));
  const fixture=JSON.parse(fs.readFileSync(new URL('./fixtures/foundation-normalized-input.json',import.meta.url)));assert.deepEqual(f.run.input,fixture.input);assert.match(fixture.source.sha256,/^[a-f0-9]{64}$/);f.run.input=fixture.normalized_input;
  const recovered=await prepareLeadgenHost(f);assert.equal(recovered.receipt.recovered,true);assert.deepEqual(fs.readFileSync(path.join(recovered.profile.cwd,'context.json')),bytes);
 }finally{f.close();}
});

test('103 assembled business host binds Agent scoring to Runner identity and retains complete input',async()=>{
 const f=await foundationFixture('103');try{
  const a=await prepareLeadgenHost(f),root=a.profile.cwd;
  const activity=JSON.parse(fs.readFileSync(path.join(root,'activity-host-tools.json'),'utf8'));
  for(const operation of ['score','score_input','score_submit']){
   assert.ok(activity.operations.scoring.includes(operation));
   assert.equal(activity.operations.mark_leads.includes(operation),false);
  }
  for(const module of ['leadgen-agent-score','leadgen-policy-review','leadgen-score-exclusion','judge-recipient','leadgen-outreach-bridge']){
   assert.match(a.receipt.files[`business-runtime/${module}.js`],/^[a-f0-9]{64}$/);
  }
  assert.match(fs.readFileSync(path.join(root,'business.mjs'),'utf8'),/scope\.agentScoreIdentity=JSON\.parse\(process\.env\.ZJ_103_AGENT_SCORE_IDENTITY/);
  const probe=String.raw`
import importlib.util, json, os, pathlib, sys
root=pathlib.Path(sys.argv[1]); sys.path.insert(0,str(root))
spec=importlib.util.spec_from_file_location("assembled",root/"tools.py")
tools=importlib.util.module_from_spec(spec); spec.loader.exec_module(tools)
c=json.loads((root/"context.json").read_text()); task=c["tasks"]["103"]; scope=c["verification"]["103"]
identity={"task_id":task["task_id"],"run_id":task["run_id"],"action_id":"original-activity","attempt":1}
file=pathlib.Path(sys.argv[2]); file.write_text(json.dumps({"activity_key":"scoring","identity":identity,"transport":"codex-cli"}))
os.environ["COMMANDER_ACTIVITY_INPUT_FILE"]=str(file)
sys.argv=["tools","business","read-score",json.dumps({"op":"score_input","ids":scope["comment_ids"],"committed_partial_ids":scope["comment_ids"],"sources":scope["sources"]})]
tools.context=lambda:(c,"scoring")
tools._host.task_authority=lambda *args,**kwargs:None
tools.task_authority=lambda *args,**kwargs:None
tools.environment=lambda c:{}
from types import SimpleNamespace
def business(command,**kw):
  assert tuple(command[-1:])==(str(root/"business.mjs"),)
  assert json.loads(kw["env"]["ZJ_103_AGENT_SCORE_IDENTITY"])=={**identity,"activity_key":"scoring","tool_action":"read-score"}
  return SimpleNamespace(returncode=0,stdout=json.dumps({"ok":True,"result":{"video_transcript":"X"*16000}}),stderr="")
tools.subprocess.run=business
raise SystemExit(tools.main())
`;
  const result=spawnSync('/usr/bin/python3',['-c',probe,root,path.join(f.root,'trusted-input.json')],{cwd:f.root,encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);const terminal=JSON.parse(result.stdout);
  assert.equal(JSON.parse(terminal.result.stdout).result.video_transcript.length,16000);
 }finally{f.close();}
});
test('103 frozen Activity Agent profile exposes the pure score tools without the legacy model operation',async()=>{
 const old=await foundationFixture('103'),next=await foundationFixture('103');
 try{
  next.profile.leadgen.agent_score_mode='activity-agent-v1';
  const prior=await prepareLeadgenHost(old),newHost=await prepareLeadgenHost(next);
  const readOps=host=>JSON.parse(fs.readFileSync(path.join(host.profile.cwd,'activity-host-tools.json'),'utf8')).operations.scoring;
  assert.ok(readOps(prior).includes('score'));
  for(const operation of ['score_input','score_submit','score_recovery','score_readback'])assert.ok(readOps(newHost).includes(operation));
  assert.equal(readOps(newHost).includes('score'),false);
 }finally{old.close();next.close();}
});
test('generated provider binds frozen context and scorer imports actual new modules outside repository cwd',async()=>{
 const f=await foundationFixture('103');try{
  const a=await prepareLeadgenHost(f),root=a.profile.cwd;
  assert.ok(a.receipt.files['checker-facts-entry.mjs']);assert.ok(a.receipt.files['business-runtime/leadgen-score-context.js']);
  const spec=a.profile.skill_runtime.activities.scoring.checker;assert.equal(spec.mode,'agent');assert.equal(spec.evidence.provider.entry,'checker-facts-entry.mjs');assert.equal(spec.evidence.provider.command,process.execPath);
  const hostile={identity:f.run,nonce:'hostile',context:{...a.context,credentials:{database:'/foreign'}},operation:'pg.rows',args:{relation:'comments'}};
  const result=spawnSync(process.execPath,[path.join(root,spec.evidence.provider.entry)],{cwd:f.root,env:{PATH:process.env.PATH,NODE_PATH:''},input:JSON.stringify(hostile),encoding:'utf8'});assert.equal(result.status,0,result.stderr);assert.equal(JSON.parse(result.stdout).reason,'FACT_SCOPE_REJECTED');
  const src="import {createRequire} from 'node:module';const r=createRequire("+JSON.stringify(path.join(root,'business-runtime/package.json'))+");const m=r('./leadgen-score-context.js');const t=await m.readScoreTranscript({query:async()=>({rows:[{video_url:'v',title:'t',transcript:'actual text'}]})},'line',{source_video_url:'v',source_video:'t'},[]);if(t!=='actual text')throw Error('TRANSCRIPT');const {loadActivityHostPg}=await import("+JSON.stringify('file://'+path.join(root,'activity-host-pg.mjs'))+");const fs=await import('node:fs');const c=JSON.parse(fs.readFileSync("+JSON.stringify(path.join(root,'context.json'))+"));if(typeof (await loadActivityHostPg(c)).Pool!=='function')throw Error('PG');console.log('loaded');";
  const probe=spawnSync(process.execPath,['--input-type=module','-e',src],{cwd:f.root,env:{PATH:process.env.PATH,NODE_PATH:''},encoding:'utf8'});assert.equal(probe.status,0,probe.stderr);assert.equal(probe.stdout.trim(),'loaded');
 }finally{f.close();}
});

test('现役 102 装配不包含 Agent 资格提交候选和工具入口',async()=>{
 const fixture=await foundationFixture('102');
 try{
  const assembled=await prepareLeadgenHost(fixture);
  assert.equal(fs.existsSync(path.join(assembled.profile.cwd,'qualification/agent-decision.mjs')),false);
  assert.equal(assembled.profile.skill_runtime.host_tools?.kinds?.includes('qualify-submit')??false,false);
  const helper=fs.readFileSync(path.join(assembled.profile.cwd,'qualification/helper.mjs'),'utf8');
  const runtimeDeps=fs.readFileSync(path.join(assembled.profile.cwd,'qualification/runtime-deps.mjs'),'utf8');
  assert.doesNotMatch(helper,/submit_activity_agent/);
  const proposed=buildQualificationAgentOverlay({helper,runtimeDeps,expected:{
   helper:assembled.receipt.files['qualification/helper.mjs'],
   runtimeDeps:assembled.receipt.files['qualification/runtime-deps.mjs'],
  }});
  assert.match(proposed.helper,/submit_activity_agent/);
  assert.match(proposed.runtimeDeps,/activityPolicy:snapshot/);
  assert.equal(fs.readFileSync(path.join(assembled.profile.cwd,'qualification/helper.mjs'),'utf8'),helper);
 }finally{fixture.close();}
});

for(const workflow of ['101','102'])test(`受管手机 ${workflow} 仅按本轮回执开放预检视觉路径，冻结文件不含服务凭据`,async()=>{
 const {assembleSources}=await import('../leadgen-foundation/assembly.mjs');
 const f=await foundationFixture(workflow);
 try{
  if(workflow==='102'){
   const stop=f.profile.skill_runtime.activities.collection.stop_checker;
   stop.command=fs.realpathSync(process.execPath);
   stop.command_sha256=createHash('sha256').update(fs.readFileSync(stop.command)).digest('hex');
  }
  const prepared=await prepareLeadgenHost(f);
  const hostRoot=prepared.profile.cwd,root=path.dirname(hostRoot);
  const c={...prepared.context,adb_epoch:{record_sha256:'a'.repeat(64)},foundation_state_root:root};
  const files=await assembleSources({context:c,profile:f.profile,contract:f.run.contract,input:f.run.input,
   hostRoot,identity:prepared.receipt.identity,bindingKey:f.run.input.binding_key,initializeProof:false});
  const replayRoot=path.join(f.root,'managed-preflight');
  fs.mkdirSync(replayRoot,{mode:0o700});
  for(const name of ['tools.py','tool_scope.py','local_transport.py','epoch_phone_environment.py','activity-host-tools.py','activity-tool-result.py']){
   fs.writeFileSync(path.join(replayRoot,name),files[name]);
  }
  const replay=spawnSync('python3',['-c',String.raw`
import contextlib, io, json, pathlib, shutil, subprocess, sys
import tools

c = json.load(sys.stdin)
run = c['run_tag']
owner = c['local_owner']
view = owner + '-account-view'
png = view + '.png'
tap = ['account-visual-tap', '987', '1765', view, owner + '-account-tap']
native = pathlib.Path(c['native_root'])
native.mkdir()
receipts = tools.P/'receipts'
allowed = True
key = 'preflight'
mode = 'visual_required'
case = ''
native_calls = []
lock_checks = []

def authority(context):
    lock_checks.append(context['local_owner'])
    if not allowed:
        raise ValueError('RESOURCE_AUTHORITY')
    if case == 'stale-after-lock' and sys.argv[3] == 'account-visual-tap':
        shot = receipts/'shot.json'
        receipt = json.loads(shot.read_text())
        receipt['ended_at'] -= 121
        shot.write_text(json.dumps(receipt))

def phone(argv, **kwargs):
    assert argv[:4] == ['--profile', c['profile'], '--lock-owner', owner], argv
    cmd, *args = argv[4:]
    native_calls.append(cmd)
    if cmd == 'account-current':
        if args[-1] == '--verify-own-profile':
            return subprocess.CompletedProcess(argv, 0, 'douyin_id=fixture\n', '')
        assert args[-1] == '--single-dump'
        if mode == 'unknown':
            raise subprocess.TimeoutExpired(argv, 1)
        if mode == 'timeout':
            return subprocess.CompletedProcess(argv, 124, '', '')
        return subprocess.CompletedProcess(argv, 0, 'account_status='+mode+'\n', '')
    if cmd == 'snapshot-evidence':
        (native/png).write_bytes(b'fixture-screenshot')
        return subprocess.CompletedProcess(argv, 0, str(native/png)+'\n', '')
    assert argv[4:] == tap, argv
    if mode == 'tap-timeout':
        return subprocess.CompletedProcess(argv, 124, '', '')
    return subprocess.CompletedProcess(argv, 0, 'account_visual_tap=sent\n', '')

tools.context = lambda: (c, key)
tools.task_authority = lambda *args, **kwargs: None
tools.resource_authority = authority
tools.local_environment = lambda context: {}
tools.ssh = lambda context, args: args
tools.subprocess.run = phone

def call(kind, name, args, expect=0, error=None):
    sys.argv = ['tools.py', kind, name, *args]
    output = io.StringIO()
    with contextlib.redirect_stdout(output):
        try:
            status = tools.main()
        except ValueError as failure:
            assert expect == 2 and str(failure) == error, (name, failure)
            return
    receipt = json.loads(output.getvalue())
    assert status == expect, (name, receipt)
    if error is not None:
        assert receipt['result']['error'] == error, (name, receipt)
        assert receipt['result']['data']['dispatched'] is False
    return receipt

def fresh():
    shutil.rmtree(receipts, ignore_errors=True)
    native_calls.clear()
    lock_checks.clear()

def initial():
    return call('phone', 'account', ['account-current', run+'-account'], expect=2)

def capture(name='shot'):
    return call('phone', name, ['snapshot-evidence', view])

def fetch():
    return call('fetch-native', 'read-shot', [png])

for mode in ('own_profile_unverified', 'timeout', 'unknown'):
    fresh()
    if mode == 'unknown':
        call('phone', 'account', ['account-current', run+'-account'], 2, 'TOOL_TIMEOUT_UNKNOWN')
        expected = 'PRIOR_ACTION_UNKNOWN'
    else:
        call('phone', 'account', ['account-current', run+'-account'], 124 if mode == 'timeout' else 2)
        expected = 'ACCOUNT_VISUAL_TRIGGER_REQUIRED'
    call('phone', 'shot', ['snapshot-evidence', view], 2, expected)
    assert native_calls == ['account-current'], native_calls

fresh()
mode = 'visual_required'
assert initial()['result']['data']['account_status'] == 'visual_required'
key = 'cleanup'
call('phone', 'wrong-activity', tap, 2, 'ACCOUNT_VISUAL_ACTIVITY_SCOPE')
key = 'preflight'
call('phone', 'wrong-owner', [*tap[:3], run+'-account-view', tap[4]], 2, 'ACCOUNT_VISUAL_ARGUMENTS')
call('fetch-native', 'no-shot', [png], 2, 'ACCOUNT_VISUAL_SNAPSHOT_REQUIRED')
capture()
call('phone', 'shot-again', ['snapshot-evidence', view], 2, 'ACCOUNT_VISUAL_ALREADY_ATTEMPTED')
call('phone', 'no-copy', tap, 2, 'ACCOUNT_VISUAL_FETCH_REQUIRED')
local = pathlib.Path(fetch()['result']['data']['path'])
assert local.read_bytes() == (native/png).read_bytes()
sent = call('phone', 'tap', tap)
assert call('phone', 'tap', tap) == sent
call('phone', 'tap-again', tap, 2, 'ACCOUNT_VISUAL_ALREADY_ATTEMPTED')
call('phone', 'verify', ['account-current', run+'-verify', '--verify-own-profile'])
assert native_calls == ['account-current', 'snapshot-evidence', 'account-visual-tap', 'account-current'], native_calls
assert len(lock_checks) == 4, lock_checks
call('fetch-native', 'other-file', [owner+'-account-view.jpg'], 2, 'NATIVE_FILE_SCOPE')

for case in ('stale', 'stale-after-lock', 'changed', 'foreign-run', 'missing-lock', 'tap-timeout', 'intervening'):
    fresh()
    initial()
    capture()
    fetch()
    shot = receipts/'shot.json'
    receipt = json.loads(shot.read_text())
    if case == 'stale':
        receipt['ended_at'] -= 121
    elif case == 'changed':
        (native/png).write_bytes(b'changed-screenshot')
    elif case == 'foreign-run':
        receipt['binding']['identity']['run_id'] = 'foreign'
    elif case == 'missing-lock':
        allowed = False
    elif case == 'tap-timeout':
        mode = 'tap-timeout'
    elif case == 'intervening':
        call('phone', 'retry-account', ['account-current', run+'-another'], 2)
    shot.write_text(json.dumps(receipt))
    if case == 'tap-timeout':
        call('phone', 'timed-out-tap', tap, 124)
        call('phone', 'second-tap', tap, 2, 'ACCOUNT_VISUAL_ALREADY_ATTEMPTED')
        assert native_calls.count('account-visual-tap') == 1
        mode = 'visual_required'
        continue
    call('phone', 'blocked-tap', tap, 2, {
        'stale': 'ACCOUNT_VISUAL_SNAPSHOT_REQUIRED', 'stale-after-lock': 'ACCOUNT_VISUAL_SNAPSHOT_REQUIRED',
        'changed': 'ACCOUNT_VISUAL_FETCH_REQUIRED',
        'foreign-run': 'ACCOUNT_VISUAL_SNAPSHOT_REQUIRED', 'missing-lock': 'RESOURCE_AUTHORITY',
        'intervening': 'ACCOUNT_VISUAL_SNAPSHOT_REQUIRED',
    }[case])
    assert 'account-visual-tap' not in native_calls, (case, native_calls)
    allowed = True
`],{cwd:replayRoot,input:JSON.stringify(c),env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'},encoding:'utf8'});
  assert.equal(replay.status,0,replay.stderr);
  assert.match(files['agent-tools.txt'],/预检先拿租约：.*Brain.*lock-acquire-new.*preflight/);
  assert.match(files['agent-tools.txt'],/visual_required.*Activity Skill.*snapshot-evidence.*fetch-native.*account-visual-tap.*--verify-own-profile/);
  assert.match(files['agent-tools.txt'],/最后一次设备操作是成功的 account-current/);
  const preflight=f.run.contract.activities.find(activity=>activity.key==='preflight').acceptance;
  const opening=preflight.criteria.find(criterion=>criterion.id==='inputs_0');
  assert.match(opening.requirement.source,/预检结束验收/);
  assert.ok(preflight.criteria.some(criterion=>criterion.phase==='end' &&
   criterion.requirement?.probe==='pf_device_verified'));
  assert.match(files['tools.py'],/env=local_environment\(c\)/);
  assert.match(files['native-probe.py'],/'checker-native-readback'/);
  const launch = spawnSync('python3',['-c',`
import ast, subprocess, sys, time
from types import SimpleNamespace

source = ast.parse(sys.stdin.read())
invoke = next(node for node in source.body if isinstance(node, ast.FunctionDef) and node.name == 'invoke')
calls = []
def controller(argv, **options):
    calls.append(argv)
    return subprocess.CompletedProcess(argv, *reply)

scope = {
    'READ': set(), 'time': time, 'subprocess': SimpleNamespace(run=controller, CompletedProcess=subprocess.CompletedProcess),
    'phone_args': lambda context, key, args: ['--profile','cloud','--lock-owner','fixture-owner',*args],
    'resource_authority': lambda context: calls.append('lease'),
    'phone_deadline': lambda *args: time.time()*1000 + 10000,
    'ssh': lambda context, args: args,
    'local_environment': lambda context: {},
}
exec(compile(ast.Module(body=[invoke],type_ignores=[]), '<host>', 'exec'), scope)
start = lambda: scope['invoke']({}, 'preflight', 'phone', ['open-app'])
reply = (0, 'open_app=app_foreground\\n', '')
assert start().returncode == 0
assert calls == ['lease', ['--profile','cloud','--lock-owner','fixture-owner','open-app','--foreground-only']], calls
reply = (0, 'open_app=foreground_timeout\\n', '')
assert start().returncode != 0
reply = (124, '', 'NATIVE_INNER_EXECUTION_TERMINATION_UNKNOWN')
assert start().returncode == 124
assert start().stderr == reply[2]
calls.clear()
account = lambda: scope['invoke']({}, 'preflight', 'phone', ['account-current','fixture-run-account'])
reply = (0, 'nickname=own\\ndouyin_id=bound-account\\nevidence=fixture-run-account-profile.xml\\n', '')
accepted = account()
assert (accepted.returncode, accepted.stdout, accepted.stderr) == reply
assert calls == ['lease', ['--profile','cloud','--lock-owner','fixture-owner','account-current','fixture-run-account','--single-dump']], calls
calls.clear()
verify_own_profile = lambda: scope['invoke']({}, 'preflight', 'phone', ['account-current','fixture-run-own','--verify-own-profile'])
assert verify_own_profile().returncode == 0
assert calls == ['lease', ['--profile','cloud','--lock-owner','fixture-owner','account-current','fixture-run-own','--verify-own-profile']], calls
for status in ('visual_required','own_profile_unverified'):
    reply = (0, 'account_status='+status+'\\n', 'native detail')
    refused = account()
    assert refused['exit_code'] == 2
    assert refused['data'] == {'account_status':status,'account_verified':False}
    assert refused['stdout'] == reply[1] and refused['stderr'] == reply[2]
reply = (124, '', 'guard timeout')
unknown = account()
assert (unknown.returncode, unknown.stdout, unknown.stderr) == reply
`],{input:files['tools.py'],encoding:'utf8'});
  assert.equal(launch.status,0,launch.stderr);
  for(const name of ['epoch_phone_environment.py','local_transport.py','tools.py','native-probe.py']){
   const result=spawnSync('python3',['-c','import sys; compile(sys.stdin.read(), "<frozen>", "exec")'],
    {input:files[name],encoding:'utf8'});
   assert.equal(result.status,0,result.stderr);
  }
  const proofDirectory=path.join(root,c.run_tag);
  fs.mkdirSync(proofDirectory,{mode:0o700});
  fs.writeFileSync(path.join(proofDirectory,'run-definition.json'),JSON.stringify({discovery_phone_scope:{policy:{transport:'tcp'}}}),{mode:0o600});
  const credential=path.join(root,'fixture-credential.env');
  fs.writeFileSync(credential,'CECELIA_INTERNAL_TOKEN=isolated-fixture-value\n',{mode:0o600});
  const proof=spawnSync('python3',['-c',files['epoch_phone_environment.py']+
   "\nimport sys\nc=json.loads(sys.stdin.read())\nauthority=epoch_phone_environment(c)\nassert authority['BRAIN_INTERNAL_TOKEN']=='isolated-fixture-value'\nassert authority['DOUYIN_MANAGED_PNG_CAPTURE']=='1'\nassert authority['DOUYIN_MANAGED_NATIVE_UI']=='1'\nrecord=pathlib.Path(authority['WFR_RUN_DIR'])/'run-definition.json'\nrecord.write_text(json.dumps({'discovery_phone_scope':{'policy':{'transport':'usb'}}}))\nauthority=epoch_phone_environment(c)\nassert authority['DOUYIN_MANAGED_PNG_CAPTURE']=='1'\nassert authority['DOUYIN_MANAGED_NATIVE_UI']=='0'\n"],
   {input:JSON.stringify({...c,credentials:{brain:credential}}),encoding:'utf8'});
  assert.equal(proof.status,0,proof.stderr);
  assert.ok(Object.values(files).every(v=>!Buffer.from(v).includes('isolated-fixture-value')));
 }finally{f.close();}
});
