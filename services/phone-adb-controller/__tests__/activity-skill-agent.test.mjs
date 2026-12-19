import {gatewayFixture} from './fixtures/commander-gateway-response.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync,mkdirSync,readFileSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runSkillAgent,stopSkillAgent,skillRunKey} from '../leadgen-skill-agent.mjs';
import {execInput} from '../leadgen-client.mjs';
import {fileURLToPath} from 'node:url';

test('isolated transport fixture: actual parent CLI args, official child receipt required, never plain parent text success',async()=>{
 const home=mkdtempSync(join(tmpdir(),'skill-agent-'));const seen=[];
 try {
  const r=await runSkillAgent({protocol:'leadgen-activity-v1',run_id:'fixture__a1',task_id:null,binding_id:'fixture-binding',activity_key:'scoring',nonce:'a'.repeat(48),deadline_ms:Date.now()+20000,source_commit:'b'.repeat(40),broker_host:'mmv',broker_request_path:'/private/tmp/fixture/broker-request.json',broker_tool_path:'/private/tmp/fixture/activity-skill-tool.mjs',mode:'repair',method:{name:'fixture',version:'0.2.0',text:'fixture method only'}},{home,verifyWorkspace:()=>true,execute:async(command,args)=>{
   seen.push({command,args});
   if(command===Symbol.for('zenithjoy.archived-owner-v1')){
    return {code:0,stdout:'parent says success',stderr:''};
   }
   return {code:1,stdout:'',stderr:'fixture no official child receipt'};
  }});
  const {args}=seen.find(x=>x.command===Symbol.for('zenithjoy.archived-owner-v1'));
    assert.ok(args.includes('--session-key'));assert.ok(args.includes('--message-file'));assert.equal(args.includes('--deliver'),false);
  const message=readFileSync(args[args.indexOf('--message-file')+1],'utf8');
  assert.match(message,/gateway_exec/,'actual Codex projection uses gateway_exec, unlike native core exec catalog');
  assert.match(message,/不设置taskName/,'omit optional taskName rather than alter business run identity');
  const identityLine=message.split('\n').find(line=>line.startsWith('child身份合同：'));
  assert.ok(identityLine,'child needs its own available caller identity tool, not inherited parent session_status');
  const policy=JSON.parse(identityLine.slice('child身份合同：'.length));
  assert.deepEqual(policy.tool,{name:'subagents',parameters:{action:'list'}});
  assert.deepEqual(policy.caller,{callerIsSubagent:true,callerSessionKey:{file:join(args[args.indexOf('--message-file')+1].replace(/\/parent-message\.txt$/,''),'agent-binding.json'),field:'child_session_key',comparison:'exact'}});
  assert.deepEqual(policy.binding_checks,['run_id','task_id','parent_session_key','nonce']);
  assert.equal(policy.on_missing_or_mismatch,'blocked');
  assert.deepEqual(policy.forbidden_identity_sources,['session_status','list.active','model_self_report','connector_alias']);

  assert.equal(r.execution_stopped,false);assert.equal(r.status,'unknown');assert.equal(seen.filter(x=>x.command===Symbol.for('zenithjoy.archived-owner-v1')).length,1);
 }finally{rmSync(home,{recursive:true,force:true});}
});

test('missing or stale loaded Commander workspace cannot launch parent CLI',async()=>{
 const home=mkdtempSync(join(tmpdir(),'skill-workspace-'));let started=0;
 try{await assert.rejects(()=>runSkillAgent({protocol:'leadgen-activity-v1',run_id:'fixture__a1',binding_id:'fixture-binding',activity_key:'scoring',nonce:'c'.repeat(48),deadline_ms:Date.now()+20000,source_commit:'b'.repeat(40),broker_host:'mmv',broker_request_path:'/private/tmp/fixture/broker-request.json',broker_tool_path:'/private/tmp/fixture/activity-skill-tool.mjs',mode:'repair',method:{name:'fixture',version:'0.2.0',text:'fixture'}},{home,execute:async()=>{started++;return {code:0,stdout:'',stderr:''};}}));assert.equal(started,0);
 }finally{rmSync(home,{recursive:true,force:true});}
});

test('parent must claim one durable spawn right; second claim cannot replace child attribution',async()=>{
 const {claimSkillSpawn,skillRunKey}=await import('../leadgen-skill-agent.mjs');
 const home=mkdtempSync(join(tmpdir(),'skill-claim-spawn-'));const q={protocol:'leadgen-activity-v1',run_id:'fixture__a1',activity_key:'scoring',nonce:'d'.repeat(48),source_commit:'a'.repeat(40),deadline_ms:Date.now()+20000,broker_host:'mmv',broker_request_path:'/private/tmp/fixture/request.json',broker_tool_path:'/private/tmp/fixture/tool.mjs',mode:'repair',method:{name:'fixture',version:'0.1.1',text:'fixture'}};
 try{const dir=join(home,'.openclaw','leadgen-activity-runs',skillRunKey(q));mkdirSync(dir,{recursive:true});writeFileSync(join(dir,'activity-request.json'),JSON.stringify(q));writeFileSync(join(dir,'agent-request.json'),JSON.stringify({run_id:q.run_id,task_id:null,parent_session_key:'agent:work-commander:fixture',nonce:q.nonce,expires_at:q.deadline_ms/1000}));
 assert.equal(claimSkillSpawn(dir,{home,verifyWorkspace:()=>true}).nonce,q.nonce);
 assert.throws(()=>claimSkillSpawn(dir,{home,verifyWorkspace:()=>true}));
 }finally{rmSync(home,{recursive:true,force:true});}
});

test('single-slot tool relay uses managed strict M4 alias and cannot accept arbitrary commands',async()=>{
 const {relayActivityTool,skillRunKey}=await import('../leadgen-skill-agent.mjs');
 const home=mkdtempSync(join(tmpdir(),'skill-relay-'));const q={protocol:'leadgen-activity-v1',run_id:'fixture__a1',activity_key:'qualification',nonce:'e'.repeat(48),source_commit:'a'.repeat(40),deadline_ms:Date.now()+20000,broker_host:'xian-m4',broker_request_path:'/Users/fixture/run/broker-request.json',broker_tool_path:'/Users/fixture/run/activity-skill-tool.mjs',mode:'repair',method:{name:'fixture',version:'0.1.1',text:'fixture'}};
 try{const dir=join(home,'.openclaw','leadgen-activity-runs',skillRunKey(q));mkdirSync(dir,{recursive:true});writeFileSync(join(dir,'activity-request.json'),JSON.stringify(q));let called=0;
 const deps={home,authorize:async()=>true,execute:async(cmd,args)=>{called++;assert.equal(cmd,'ssh');assert.ok(args.includes('StrictHostKeyChecking=yes'));assert.equal(args.includes('-J'),false);assert.equal(args.some(x=>x.startsWith('HostName=')),false);assert.ok(args.includes('xian-m4'));return {code:0,stdout:'{"ok":true,"result":{"fixture":true}}\n',stderr:''};}};
 assert.equal((await relayActivityTool(dir,'inspect',{},deps)).result.fixture,true);await assert.rejects(()=>relayActivityTool(dir,'shell',{},deps));assert.equal(called,1);
 }finally{rmSync(home,{recursive:true,force:true});}
});

test('real public inspect CLI validates without waiting for an unrelated open stdin channel',async()=>{
 const {spawn}=await import('node:child_process');const child=spawn(process.execPath,[new URL('../leadgen-skill-agent.mjs',import.meta.url).pathname,'tool','/nonexistent/isolated-fixture-handoff','inspect'],{stdio:['pipe','pipe','pipe']});
 let timedOut=false;const timer=setTimeout(()=>{timedOut=true;child.kill('SIGKILL');},1500);
 try{const code=await new Promise(resolve=>child.once('close',resolve));assert.equal(timedOut,false);assert.equal(code,1);}finally{clearTimeout(timer);child.stdin.destroy();child.kill('SIGKILL');}
});

test('official spawn raw full model reference is accepted without rewriting; exact provider/model negatives remain blocked (isolated lifecycle fixture)',async()=>{
 const {dirname}=await import('node:path');
 for(const [provider,model,accepted,parentUnknown=false] of [['openai','openai/gpt-6.1-sol',true],['openai','gpt-6.1-sol',true],['anthropic','openai/gpt-6.1-sol',false],['openai','openrouter/gpt-6.1-sol',false],['openai','openai/openai/gpt-6.1-sol',false],['openai','openai/gpt-6.1-sol ',false],['openai','openai/gpt-6.1-sol-fallback',false],['openai','openai/gpt-6.1-sol',false,true]]){
  const home=mkdtempSync(join(tmpdir(),'spawn-model-raw-fixture-'));let dir,raw;
  try{
   const q={protocol:'leadgen-activity-v1',run_id:'fixture__a1',task_id:null,binding_id:'fixture-binding',activity_key:'scoring',nonce:'f'.repeat(48),deadline_ms:Date.now()+20000,source_commit:'a'.repeat(40),broker_host:'mmv',broker_request_path:'/private/tmp/fixture/request.json',broker_tool_path:'/private/tmp/fixture/tool.mjs',mode:'repair',method:{name:'fixture',version:'0.1.1',text:'isolated method'}};
   const r=await runSkillAgent(q,{home,verifyWorkspace:()=>true,execute:async(command,args)=>{
    if(command===Symbol.for('zenithjoy.archived-owner-v1')){
     dir=dirname(args[args.indexOf('--message-file')+1]);const request=JSON.parse(readFileSync(join(dir,'agent-request.json'),'utf8'));
     const child='12345678-0000-4000-8000-000000000001',session='agent:skill-factory:subagent:fixture';
     writeFileSync(join(dir,'spawn-claimed.json'),JSON.stringify({...request,source_commit:q.source_commit}));
     writeFileSync(join(dir,'agent-binding.json'),JSON.stringify({...request,child_run_id:child,child_session_key:session}));
     raw=JSON.stringify({status:'accepted',runId:child,childSessionKey:session,resolvedProvider:provider,resolvedModel:model});writeFileSync(join(dir,'spawn-receipt.json'),raw);
     // Official wait effective.model is bare ID, unlike spawn resolvedModel.
     writeFileSync(join(dir,'agent-terminal.json'),JSON.stringify({runId:child,status:'ok',endedAt:1,terminalReceipt:{runId:child,effective:{provider:'openai',model:'gpt-6.1-sol'}}}));
     return {code:parentUnknown?1:0,stdout:'isolated parent transport',stderr:''};
    }
    return {code:args.includes('await')?0:1,stdout:'',stderr:''};
   }});
   assert.equal(r.status,accepted?'ok':'unknown',provider+' '+model);assert.equal(r.execution_stopped,accepted);
   if(parentUnknown){assert.equal(r.child_execution_stopped,true);assert.equal(r.owner_execution_stopped,false);}
   assert.equal(readFileSync(join(dir,'spawn-receipt.json'),'utf8'),raw,'original official receipt remains unchanged');
  }finally{rmSync(home,{recursive:true,force:true});}
 }
});


test('isolated child invocation fixture selects only exact gateway surfaces with literal env and explicit canonical host',async()=>{
 const agent=await import('../leadgen-skill-agent.mjs');
 assert.equal(typeof agent.activityToolInvocation,'function','single-slot child needs an executable schema-correct MMV command');
 const body={command:'tree',args:['literal $(touch forbidden) `false`\n中文']};
 for(const surface of ['gateway_exec','exec_gateway']){
  const spec=agent.activityToolInvocation('/private/tmp/fixture', 'phone',surface,body);
  assert.equal(spec.tool,surface==='gateway_exec'?'gateway_exec':'exec');
  assert.deepEqual(Object.keys(spec.parameters.env).sort(),['LEADGEN_ACTIVITY_TOOL_JSON','LEADGEN_GATEWAY_SURFACE']);
  assert.deepEqual(JSON.parse(spec.parameters.env.LEADGEN_ACTIVITY_TOOL_JSON),body);
  assert.equal(spec.parameters.env.LEADGEN_GATEWAY_SURFACE,surface);
  assert.equal(spec.parameters.command.includes(body.args[0]),false,'business JSON never enters shell command');
  assert.equal(spec.parameters.stdin,undefined,'official gateway tools have no stdin field');
  assert.equal(spec.parameters.host,surface==='exec_gateway'?'gateway':undefined);
  assert.equal(spec.parameters.ask,undefined);assert.equal(spec.parameters.security,undefined);
 }
 for(const surface of ['exec','auto','node_exec','gateway_exec_like','codex_apps.notion.get-session-status'])assert.throws(()=>agent.activityToolInvocation('/private/tmp/fixture','phone',surface,{}));
});

test('actual generated child command fixture guards each host and pipes literal JSON to the original CLI',async()=>{
 const agent=await import('../leadgen-skill-agent.mjs');
 assert.equal(typeof agent.activityToolInvocation,'function');
 const {spawnSync}=await import('node:child_process');const {chmodSync,existsSync}=await import('node:fs');
 const home=mkdtempSync(join(tmpdir(),'child-command-fixture-'));const hostname=join(home,'hostname'),relay=join(home,'relay.mjs'),marker=join(home,'called');
 try{
  writeFileSync(hostname,'#!/bin/sh\n[ "$FIXTURE_HOST" != fail ] || exit 9\nprintf "%s\\n" "$FIXTURE_HOST"\n');chmodSync(hostname,0o700);
  writeFileSync(relay,"import{writeFileSync,readFileSync}from'node:fs';writeFileSync(process.env.FIXTURE_MARKER,'called');process.stdout.write(readFileSync(0));");
  for(const host of ['r10-7','aad17-2','r10-70','','fail']){
   rmSync(marker,{force:true});const body={command:'tree',args:['literal $(false) `false`\n中文']};
   const spec=agent.activityToolInvocation('/private/tmp/fixture','phone','exec_gateway',body);
   // Only the two OS executable dependencies are replaced with isolated fixtures;
   // run the real generated guard/pipe script, not a mirror implementation.
   const command=spec.parameters.command.replace(JSON.stringify('/bin/hostname'),JSON.stringify(hostname)).replace(JSON.stringify(new URL('../leadgen-skill-agent.mjs',import.meta.url).pathname),JSON.stringify(relay));
   assert.notEqual(command,spec.parameters.command);
   const r=spawnSync('/bin/sh',['-c',command],{env:{...process.env,...spec.parameters.env,FIXTURE_HOST:host,FIXTURE_MARKER:marker},encoding:'utf8'});
   if(['r10-7','aad17-2'].includes(host)){assert.equal(r.status,0,r.stderr);assert.deepEqual(JSON.parse(r.stdout),body);assert.equal(existsSync(marker),true);}
   else{assert.notEqual(r.status,0);assert.equal(existsSync(marker),false,'wrong/empty/failed hostname never launches relay');}
  }
 }finally{rmSync(home,{recursive:true,force:true});}
});

test('authorized relay durably pins its gateway surface before transport; unknown cannot switch route (isolated fixture)',async()=>{
 const {relayActivityTool,skillRunKey}=await import('../leadgen-skill-agent.mjs');
 const home=mkdtempSync(join(tmpdir(),'skill-route-fixture-'));const q={protocol:'leadgen-activity-v1',run_id:'fixture__a1',activity_key:'qualification',nonce:'e'.repeat(48),source_commit:'a'.repeat(40),deadline_ms:Date.now()+20000,broker_host:'xian-m4',broker_request_path:'/Users/fixture/run/broker-request.json',broker_tool_path:'/Users/fixture/run/activity-skill-tool.mjs',mode:'repair',method:{name:'fixture',version:'0.1.1',text:'fixture'}};
 try{
  const dir=join(home,'.openclaw','leadgen-activity-runs',skillRunKey(q));mkdirSync(dir,{recursive:true});writeFileSync(join(dir,'activity-request.json'),JSON.stringify(q));let calls=0;
  const deps={home,authorize:async()=>true,surface:'exec_gateway',requireSurface:true,execute:async()=>{calls++;throw Error('EXECUTION_OUTPUT_LIMIT');}};
  await assert.rejects(()=>relayActivityTool(dir,'inspect',{},deps),/EXECUTION_OUTPUT_LIMIT/);
  await assert.rejects(()=>relayActivityTool(dir,'inspect',{}, {...deps,surface:'gateway_exec'}),/SURFACE/);assert.equal(calls,1);
  await assert.rejects(()=>relayActivityTool(dir,'inspect',{}, {...deps,surface:undefined}),/SURFACE/);assert.equal(calls,1);
  assert.equal(JSON.parse(readFileSync(join(dir,'gateway-surface.json'),'utf8')).surface,'exec_gateway');
 }finally{rmSync(home,{recursive:true,force:true});}
});

for(const parentState of ['completed','nonzero','thrown'])test(`官方停止child后仍区分原owner ${parentState}，只在双方真停止时归还reservation`,async t=>{
 const {assertWorkflowOwnerAvailable,openClawCommander}=await import('../activity-commander.mjs');
 const home=mkdtempSync(join(tmpdir(),'owner-stop-branch-'));t.after(()=>rmSync(home,{recursive:true,force:true}));
 const q={protocol:'leadgen-activity-v1',run_id:'stopped-child__a1',task_id:null,binding_id:'fixed-stop-binding',activity_key:'scoring',nonce:'1'.repeat(48),deadline_ms:Date.now()+20000,source_commit:'a'.repeat(40),broker_host:'mmv',broker_request_path:'/private/tmp/fixture/request.json',broker_tool_path:'/private/tmp/fixture/tool.mjs',mode:'repair',method:{name:'fixture',version:'0.1.1',text:'isolated method'}};
 let dir,raw,launches=0,awaits=0,stops=0;
 const child='12345678-0000-4000-8000-000000000001',session='agent:skill-factory:subagent:stop-fixture';
 const result=await runSkillAgent(q,{home,verifyWorkspace:()=>true,execute:async(command,args)=>{
  if(command===Symbol.for('zenithjoy.archived-owner-v1')){
   launches++;dir=args[args.indexOf('--message-file')+1].replace(/\/parent-message\.txt$/,'');
   const request=JSON.parse(readFileSync(join(dir,'agent-request.json'),'utf8'));
   writeFileSync(join(dir,'spawn-claimed.json'),JSON.stringify({...request,source_commit:q.source_commit}));
   writeFileSync(join(dir,'agent-binding.json'),JSON.stringify({...request,child_run_id:child,child_session_key:session}));
   raw=JSON.stringify({status:'accepted',runId:child,childSessionKey:session,resolvedProvider:'openai',resolvedModel:'openai/gpt-6.1-sol'});writeFileSync(join(dir,'spawn-receipt.json'),raw);
   if(parentState==='thrown'){const error=Error('transport timeout');error.code='ETIMEDOUT';throw error;}
   return {code:parentState==='completed'?0:1,stdout:'original parent response',stderr:''};
  }
  if(args.includes('await')){awaits++;return {code:1,stdout:'',stderr:'official wait failed'};}
  assert.ok(args.includes('stop'),'only original await/stop are allowed');stops++;
  writeFileSync(join(dir,'child-stop-readback.json'),JSON.stringify({runId:child,status:'aborted',endedAt:1}));
  writeFileSync(join(dir,'handoff-closed.json'),JSON.stringify({at:Date.now()/1000}));
  return {code:0,stdout:'original exact child stopped',stderr:''};
 }});
 assert.equal(result.status,parentState==='completed'?'failed':'unknown');
 assert.equal(result.execution_stopped,parentState==='completed','child停止不能掩盖owner终态未知');
 assert.equal(result.child_execution_stopped,true);assert.equal(result.owner_execution_stopped,parentState==='completed');
 if(parentState==='completed')assert.doesNotThrow(()=>assertWorkflowOwnerAvailable(q,{home}));
 else assert.throws(()=>assertWorkflowOwnerAvailable(q,{home}),/COMMANDER_OWNER_TURN_UNRESOLVED/);
 let consultations=0;const consult=openClawCommander({home,execute:async(_cmd,args)=>{consultations++;return {stdout:gatewayFixture({status:'ok',payloads:[{text:'{"action":"continue","reason":"原run清理"}'}]},args)};}});
 if(parentState==='completed')await consult({...q,activity:'cleanup',phase:'before'});
 else await assert.rejects(()=>consult({...q,activity:'cleanup',phase:'before'}),/COMMANDER_OWNER_TURN_UNRESOLVED/);
 assert.equal(consultations,parentState==='completed'?1:0);
 assert.deepEqual([launches,awaits,stops],[1,1,1]);assert.equal(readFileSync(join(dir,'spawn-receipt.json'),'utf8'),raw);
});

for(const terminalCase of ['valid','missing','wrongRun'])test(`父传输截止时child终态${terminalCase}保持身份与资源守卫`,async t=>{
 const home=mkdtempSync(join(tmpdir(),'skill-terminal-race-'));t.after(()=>rmSync(home,{recursive:true,force:true}));
 const q={protocol:'leadgen-activity-v1',run_id:'terminal-race__a1',task_id:null,binding_id:'terminal-race-binding',activity_key:'preflight',nonce:'f'.repeat(48),deadline_ms:Date.now()+20000,source_commit:'a'.repeat(40),broker_host:'xian-m4',broker_request_path:'/Users/fixture/run/request.json',broker_tool_path:'/Users/fixture/run/tool.mjs',mode:'repair',method:{name:'fixture',version:'0.1.1',text:'isolated method'}};
 const child='12345678-0000-4000-8000-000000000002',session='agent:skill-factory:subagent:terminal-race';
 let dir,launches=0,awaits=0,stops=0;
 const result=await runSkillAgent(q,{home,verifyWorkspace:()=>true,execute:async(command,args)=>{
  if(command===Symbol.for('zenithjoy.archived-owner-v1')){
   launches++;dir=args[args.indexOf('--message-file')+1].replace(/\/parent-message\.txt$/,'');
   const request=JSON.parse(readFileSync(join(dir,'agent-request.json'),'utf8'));
   writeFileSync(join(dir,'spawn-claimed.json'),JSON.stringify({...request,source_commit:q.source_commit}));
   writeFileSync(join(dir,'agent-binding.json'),JSON.stringify({...request,child_run_id:child,child_session_key:session}));
   writeFileSync(join(dir,'spawn-receipt.json'),JSON.stringify({status:'accepted',runId:child,childSessionKey:session,resolvedProvider:'openai',resolvedModel:'openai/gpt-6.1-sol'}));
   throw Error('EXECUTION_DEADLINE');
  }
  if(args.includes('await')){
   awaits++;
   if(terminalCase!=='missing')writeFileSync(join(dir,'agent-terminal.json'),JSON.stringify({runId:terminalCase==='valid'?child:'12345678-0000-4000-8000-000000000099',status:'timeout',endedAt:Date.now(),providerStarted:true,timeoutPhase:'provider'}));
   throw Error('EXECUTION_DEADLINE');
  }
  assert.ok(args.includes('stop'));stops++;return {code:1,stdout:'',stderr:'deadline exhausted'};
 }});
 assert.equal(result.status,'unknown');assert.equal(result.execution_stopped,false);
 assert.equal(result.reason,terminalCase==='valid'?'owner_transport_unresolved':'official_child_terminal_missing');
 if(terminalCase==='valid'){assert.equal(result.owner_execution_stopped,false);assert.equal(result.child_execution_stopped,true);assert.equal(result.terminal.status,'timeout');assert.equal(result.child_run_id,child);}
 assert.equal(existsSync(join(dir,'agent-returned.json')),false,'owner unknown must not publish returned receipt');
 assert.deepEqual([launches,awaits,stops],[1,1,1]);
});
test('Commander stop只停止原官方child并独立读回；child终止不冒充owner终止',async()=>{
 const api=await import('../leadgen-skill-agent.mjs');assert.equal(typeof api.stopSkillAgent,'function');
 const home=mkdtempSync(join(tmpdir(),'skill-stop-'));let stops=0;
 const q={protocol:'leadgen-activity-v1',run_id:'fixture__a1',binding_id:'fixture-binding',task_id:null,activity_key:'scoring',nonce:'f'.repeat(48),source_commit:'a'.repeat(40),deadline_ms:Date.now()+20000,broker_host:'mmv',broker_request_path:'/private/tmp/fixture/request.json',broker_tool_path:'/private/tmp/fixture/tool.mjs',mode:'repair',method:{name:'fixture',version:'0.1.1',text:'fixture'}};
 const dir=join(home,'.openclaw','leadgen-activity-runs',api.skillRunKey(q));mkdirSync(dir,{recursive:true});
 const request={run_id:q.run_id,task_id:null,parent_session_key:'agent:work-commander:fixture',nonce:q.nonce,expires_at:q.deadline_ms/1000};
 const receipt={runId:'11111111-1111-4111-8111-111111111111',childSessionKey:'agent:skill-factory:subagent:fixture',resolvedProvider:'openai',resolvedModel:'gpt-6.1-sol'};
 for(const [name,value]of Object.entries({'activity-request.json':q,'agent-request.json':request,'spawn-claimed.json':{...request,source_commit:q.source_commit},'spawn-receipt.json':receipt,'agent-binding.json':{...request,child_run_id:receipt.runId,child_session_key:receipt.childSessionKey}}))writeFileSync(join(dir,name),JSON.stringify(value),{mode:0o600});
 const deps={home,verifyWorkspace:()=>true,execute:async(command,args)=>{assert.equal(command,'python3');assert.equal(args[1],'stop');assert.equal(args[2],dir);stops++;writeFileSync(join(dir,'child-stop-readback.json'),JSON.stringify({runId:receipt.runId,status:'aborted',endedAt:Date.now()}),{mode:0o600});return {code:0,stdout:'',stderr:''};}};
 try{const actual=await api.stopSkillAgent(q,deps);assert.equal(actual.child_execution_stopped,true);assert.equal(actual.execution_stopped,false);assert.equal(stops,1);await api.stopSkillAgent(q,deps);assert.equal(stops,1);await assert.rejects(()=>api.stopSkillAgent({...q,source_commit:'b'.repeat(40)},deps));assert.equal(stops,1);}finally{rmSync(home,{recursive:true,force:true});}
});

for(const budget of [1000,3000])test(`真实Python stop消费execute冻结截止${budget}ms，不继承旧44秒尾部`,async t=>{
 const home=mkdtempSync(join(tmpdir(),'primary-python-stop-'));t.after(()=>rmSync(home,{recursive:true,force:true}));
 const started=Date.now(),deadline=started+budget,child='11111111-1111-4111-8111-111111111111';
 const q={protocol:'leadgen-activity-v1',binding_id:'fixture-binding',activity_key:'scoring',source_commit:'a'.repeat(40),broker_host:'mmv',broker_tool_path:'/fixture/tool.mjs',broker_request_path:'/fixture/request.json',method:{name:'fixture',version:'0.1.0',text:'fixture'},mode:'execute',run_id:'bounded_stop__a1',task_id:null,nonce:'f'.repeat(48),deadline_ms:deadline,worker_deadline_ms:started-1000,receipt_deadline_ms:started-500};
 const dir=join(home,'.openclaw','leadgen-activity-runs',skillRunKey(q));mkdirSync(dir,{recursive:true});
 const request={run_id:q.run_id,task_id:null,parent_session_key:'agent:work-commander:fixture',nonce:q.nonce,expires_at:deadline/1000,worker_expires_at:q.worker_deadline_ms/1000};
 for(const [name,value] of Object.entries({'activity-request.json':q,'agent-request.json':request,'agent-binding.json':{...request,child_run_id:child,child_session_key:'agent:skill-factory:subagent:fixture'},'spawn-claimed.json':{...request,source_commit:q.source_commit},'spawn-receipt.json':{runId:child,childSessionKey:'agent:skill-factory:subagent:fixture',resolvedProvider:'openai',resolvedModel:'gpt-6.1-sol'}}))writeFileSync(join(dir,name),JSON.stringify(value));
 const cli=join(dir,'openclaw');writeFileSync(cli,'#!/usr/bin/python3\nimport json,os,sys,time\nwith open(os.environ["STOP_TRACE"],"a") as out: out.write(json.dumps(sys.argv[1:])+"\\n")\n'+(budget===3000?'time.sleep(10)\n':'')+'print(json.dumps({"runId":"'+child+'","status":"aborted","endedAt":1}))\n',{mode:0o700});
 let result;
 const actual=await stopSkillAgent(q,{home,verifyWorkspace:()=>true,execute:async(command,args,options)=>{
  assert.equal(command,'python3');assert.equal(args[0],fileURLToPath(new URL('../commander/wf-agent-handoff.py',import.meta.url)));assert.ok(options.timeoutMs<=budget);
  try{result=await execInput('/usr/bin/python3',[fileURLToPath(new URL('./fixtures/handoff-replay.py',import.meta.url)),...args],{...options,env:{...process.env,HANDOFF_REPLAY:cli,STOP_TRACE:join(dir,'trace')}});return result;}catch(error){result={code:-1,stderr:error.message};throw error;}
 }});assert.equal(actual.execution_stopped,false);assert.equal(actual.child_execution_stopped,false);
 assert.notEqual(result.code,0);assert.ok(Date.now()<deadline+600,'真实stop进程必须在冻结截止附近退出，不能等满44秒');
 if(budget===1000)assert.equal(existsSync(join(dir,'trace')),false,'不足RPC+退出余量不得启动网络子进程');
 else {
  assert.match(result.stderr,/TimeoutExpired|timed out/);
  assert.deepEqual(JSON.parse(readFileSync(join(dir,'trace'),'utf8')).slice(0,3),['gateway','call','agent.wait']);
 }
 assert.equal(existsSync(join(dir,'child-stop-readback.json')),false);
});

test('旧会话无读证时不启动进程、不占用新位置、不宣告关闭',async t=>{
 const home=mkdtempSync(join(tmpdir(),'archived-skill-'));t.after(()=>rmSync(home,{recursive:true,force:true}));
 const q={protocol:'leadgen-activity-v1',run_id:'fixture__a1',task_id:null,binding_id:'fixture-binding',activity_key:'scoring',nonce:'a'.repeat(48),deadline_ms:Date.now()+20000,source_commit:'b'.repeat(40),broker_host:'mmv',broker_request_path:'/private/tmp/fixture/broker-request.json',broker_tool_path:'/private/tmp/fixture/activity-skill-tool.mjs',mode:'repair',method:{name:'fixture',version:'0.2.0',text:'fixture method only'}};
 await assert.rejects(runSkillAgent(q,{home,verifyWorkspace:()=>true}),e=>e.executionStopped===false&&/LEGACY_SESSION_FROZEN/.test(e.message));
 assert.equal(existsSync(join(home,'.openclaw')),false);
});
