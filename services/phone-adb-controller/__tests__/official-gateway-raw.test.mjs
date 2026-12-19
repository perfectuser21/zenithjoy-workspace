import {createHash} from 'node:crypto';
import test from 'node:test';import assert from 'node:assert/strict';import {createServer} from 'node:http';
import WS,{WebSocketServer} from 'ws';import {GatewayProtocolClient,rawDataToString,createClient,openWire} from './fixtures/archived-wire/replay.mjs';
import {using} from './fixtures/official-control-fixture.mjs';import {chmodSync,lstatSync,rmSync,readFileSync,writeFileSync,readdirSync,mkdtempSync,mkdirSync,symlinkSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';
const hiddenSession=run=>'internal-session-effects-'+run+'-'+createHash('sha256').update(run).digest('hex').slice(0,16);

test('模型客户端stop抛错仍归还真实WS及三close证明，Caller保留unknown',async t=>{
 const g=await rawGateway(t);let sdk,wire,thrown=false;const Base=g.dependencies.GatewayProtocolClient,Wire=g.dependencies.WebSocket;
 g.dependencies.GatewayProtocolClient=class extends Base{constructor(...a){super(...a);sdk=this;}stop(){if(!thrown){thrown=true;throw Error('FIXTURE_MODEL_STOP_THROW');}return super.stop();}};
 g.dependencies.WebSocket=class extends Wire{constructor(...a){super(...a);wire=this;}};
 try{await using(async({instance,q,journalDirectory})=>{
  await assert.rejects(instance.request({kind:'official_agent_turn',request:q,turn:{index:0,input:{}}}));
  assert.equal(instance.snapshot().execution_unknown,true);assert.equal(wire.readyState,WS.CLOSED);
  const records=readdirSync(journalDirectory).filter(n=>n.endsWith('.jsonl')).flatMap(n=>readFileSync(join(journalDirectory,n),'utf8').trim().split('\n').filter(Boolean).map(JSON.parse));
  const closed=records.filter(x=>x.event==='raw_owned_connection_closed');assert.equal(closed.length,2);
  assert.ok(closed.every(x=>x.request_closed&&x.websocket_closed&&x.socket_closed));
 },{rawTransport:true,gatewayDependencies:g.dependencies,gatewayCredential:()=> 'fixture'});}
 finally{if(sdk)Base.prototype.stop.call(sdk);wire?.terminate();}
});
const callerFinal=directory=>{const names=readdirSync(directory).filter(n=>/^official-caller-final-.*\.json$/.test(n));assert.equal(names.length,1);return {path:join(directory,names[0]),value:JSON.parse(readFileSync(join(directory,names[0])))};};

test('raw final links actual turn artifacts without prose; continuation has an independent immutable final',async t=>{
 const g=await rawGateway(t);await using(async({instance,q,journalDirectory})=>{
  await instance.request({kind:'official_agent_turn',request:q,turn:{index:0,input:{brief:'FIXTURE_PROSE_NOT_IN_FINAL'}}});
  const closed=await instance.close(),first=callerFinal(journalDirectory),bytes=readFileSync(first.path);
  assert.equal(first.value.evidence_complete,true);assert.deepEqual(first.value.snapshot,closed);assert.equal(first.value.continuation,false);assert.equal(first.value.raw_turns.length,1);
  const turn=first.value.raw_turns[0];assert.equal(turn.index,0);assert.equal(turn.official_terminal,true);assert.equal(turn.dispatched,true);assert.notEqual(turn.source_session_id,turn.execution_session_id);assert.equal(turn.artifacts.length,2);
  for(const artifact of first.value.artifacts)assert.equal(artifact.sha256,createHash('sha256').update(readFileSync(join(journalDirectory,artifact.file))).digest('hex'));
  assert.ok(!bytes.includes(Buffer.from('FIXTURE_PROSE')));assert.ok(!bytes.includes(Buffer.from('fixture-private-token')));assert.ok(!bytes.includes(Buffer.from('{"op":"inspect"')));
  const next=instance.createReadOnlyContinuation({request:q,snapshot:closed,startIndex:1});try{
   await next.request({kind:'official_agent_turn',request:q,turn:{index:1,input:{}}});const stopped=await next.close();
   const folder=readdirSync(journalDirectory).find(n=>n.startsWith('readonly-continuation-')),second=callerFinal(join(journalDirectory,folder));
   assert.equal(second.value.continuation,true);assert.equal(second.value.start_index,1);assert.deepEqual(second.value.raw_turns.map(r=>r.index),[1]);assert.deepEqual(second.value.snapshot,stopped);assert.equal(next.verifySealedExecution(first.value.snapshot,{request:q}),false);assert.deepEqual(readFileSync(first.path),bytes);
  }finally{await next.close();}
 },{rawTransport:true,gatewayDependencies:g.dependencies,gatewayCredential:()=> 'fixture'});
});
for(const artifact of ['intent','terminal'])test(`raw ${artifact} missing or drifted cannot yield positive durable Caller final`,async t=>{
 for(const mutate of ['missing','changed']){const g=await rawGateway(t);await using(async({instance,q,journalDirectory})=>{
  await instance.request({kind:'official_agent_turn',request:q,turn:{index:0,input:{}}});const name=readdirSync(journalDirectory).find(n=>n.startsWith('raw-')&&n.endsWith('.'+artifact+'.json'));
  if(mutate==='missing')rmSync(join(journalDirectory,name));else writeFileSync(join(journalDirectory,name),'{}\n');
  const closed=await instance.close(),final=callerFinal(journalDirectory).value;assert.equal(closed.execution_stopped,false);assert.equal(closed.execution_unknown,true);assert.equal(final.evidence_complete,false);assert.equal(final.snapshot.execution_stopped,false);assert.equal(instance.verifySealedExecution(closed,{request:q}),false);
 },{rawTransport:true,gatewayDependencies:g.dependencies,gatewayCredential:()=> 'fixture'});}
});
async function rawGateway(t,{loseLaunchAck=false,status='ok',waitUntilAbort=false,terminalIdentity,waitReceiptAbsent=false,sessionGone=false,producerForeignSession=false,expectedToken='fixture'}={}){
 const http=createServer(),wss=new WebSocketServer({server:http}),sockets=new Set(),frames=[];let current,aborted=false,waitSeen,connections=0;const waiting=new Promise(r=>waitSeen=r);
 wss.on('connection',ws=>{connections++;sockets.add(ws);ws.on('close',()=>sockets.delete(ws));ws.send(JSON.stringify({type:'event',event:'connect.challenge',payload:{nonce:'fixture',ts:Date.now()}}));ws.on('message',raw=>{const f=JSON.parse(raw);frames.push(f);let payload;
  if(f.method==='connect'){assert.equal(f.params.auth.token,expectedToken);assert.deepEqual(f.params.scopes,['operator.read','operator.write']);payload={protocol:4,server:{version:'2026.9.8'},auth:{role:'operator',scopes:['operator.read','operator.write']}};}
  else if(f.method==='agent'){assert.equal(f.params.modelRun,true);assert.equal(f.params.deliver,false);if(f.params.provider!==undefined||f.params.model!==undefined){ws.send(JSON.stringify({type:'res',id:f.id,ok:false,error:{code:'FORBIDDEN',message:'model override requires operator.admin'}}));return;}current={runId:f.params.idempotencyKey,key:f.params.sessionKey,sessionId:f.params.sessionId};if(loseLaunchAck){ws.terminate();return;}ws.send(JSON.stringify({type:'res',id:f.id,ok:true,payload:{runId:current.runId,status:'accepted'}}));payload={runId:current.runId,status,result:{payloads:[{text:'{\"op\":\"inspect\",\"body\":{}}'}],meta:{agentMeta:{sessionId:hiddenSession(current.runId),agentHarnessId:'openclaw',provider:'openai',model:'gpt-6.1-sol',terminalReceipt:{runId:current.runId,sessionId:hiddenSession(current.runId),turnId:'actual-fixture-turn',requested:{provider:'openai',model:'gpt-6.1-sol'},effective:{provider:'openai',model:'gpt-6.1-sol'},successfulToolNames:[],rerouted:false}}}}};}
  else if(f.method==='agent.wait'){assert.equal(f.params.runId,current.runId);waitSeen();if(waitUntilAbort&&!aborted)return;payload={runId:current.runId,status:aborted?'aborted':status,startedAt:Date.now()-10,endedAt:Date.now(),terminalReply:{text:'{"op":"inspect","body":{}}'},terminalReceipt:{runId:current.runId,sessionId:hiddenSession(current.runId),turnId:'actual-fixture-turn',requested:{provider:'openai',model:'gpt-6.1-sol'},successfulToolNames:[],rerouted:false,effective:{provider:'openai',model:'gpt-6.1-sol'}}};}
  else if(f.method==='sessions.list'){payload={ts:Date.now(),sessions:sessionGone?[]:[{key:current.key,sessionId:current.sessionId}]};}
  else if(f.method==='sessions.abort'){aborted=true;assert.deepEqual(f.params,{key:current.key,runId:current.runId});payload={ok:true};}
  else throw Error('unexpected method '+f.method);
  if(f.method==='agent'&&producerForeignSession){payload.result.meta.agentMeta.sessionId='foreign-session';payload.result.meta.agentMeta.terminalReceipt.sessionId='foreign-session';}if(f.method==='agent.wait'&&waitReceiptAbsent)delete payload.terminalReceipt;
  if(f.method==='agent.wait'&&terminalIdentity){if(terminalIdentity==='wrong_session')payload.terminalReceipt.sessionId='foreign-session';if(terminalIdentity==='missing_session')delete payload.terminalReceipt.sessionId;if(terminalIdentity==='missing_turn')delete payload.terminalReceipt.turnId;}
  ws.send(JSON.stringify({type:'res',id:f.id,ok:true,payload}));
 });});await new Promise(r=>http.listen(0,'127.0.0.1',r));t.after(async()=>{for(const s of sockets)s.terminate();await new Promise(r=>wss.close(r));await new Promise(r=>http.close(r));});
 class Client extends WS{constructor(url,opts){assert.equal(url,'ws://127.0.0.1:18789');super('ws://127.0.0.1:'+http.address().port,opts);}}
 return {frames,waiting,connections:()=>connections,dependencies:{createClient,openWire,WebSocket:Client,GatewayProtocolClient,rawDataToString}};
}
test('显式新方法raw回合走实际Caller；不造旧child，官方终态后才给单次工具permit',async t=>{const g=await rawGateway(t);await using(async({instance,q,runDir})=>{for(const p of ['agent-binding.json','spawn-receipt.json','spawn-claimed.json'])rmSync(join(runDir,p));assert.equal(await instance.authorizeParentContext(q),true);const receipt=await instance.request({kind:'official_agent_turn',request:q,turn:{index:0,input:{brief:'fixture only'}}});const verified=instance.verifyTurnReceipt(receipt,{request:q,index:0});assert.equal(verified.status,'ok');assert.equal(verified.text,'{"op":"inspect","body":{}}');assert.equal(verified.child_run_id,undefined);assert.equal(verified.turn_id,'actual-fixture-turn');assert.equal(verified.session_id,hiddenSession(g.frames.find(f=>f.method==='agent').params.idempotencyKey));assert.notEqual(verified.session_id,g.frames.find(f=>f.method==='agent').params.sessionId);assert.equal(verified.source_session_id,g.frames.find(f=>f.method==='agent').params.sessionId);assert.throws(()=>instance.verifyTurnReceipt({...receipt},{request:q,index:0}),/RECEIPT/);const args={request:q,index:0,op:'inspect',body:{}};const permit=instance.authorizeIntent(receipt,args);assert.equal(await instance.consumeIntentPermit(permit,{...args,body:{progress:'foreign'}}),false);assert.equal(await instance.consumeIntentPermit(permit,args),true);assert.equal(await instance.consumeIntentPermit(permit,args),false);assert.equal(g.frames.filter(f=>f.method==='agent').length,1);await instance.close();assert.throws(()=>instance.verifyTurnReceipt(receipt,{request:q,index:0}),/CLOSED|RECEIPT/);},{rawTransport:true,gatewayDependencies:g.dependencies,gatewayCredential:()=> 'fixture'});});
test('旧方法或缺冻结max_turns首HTTP/WS前拒，不能q单字段升级',async t=>{const g=await rawGateway(t);await using(async({instance,q,count})=>{await assert.rejects(instance.request({kind:'official_agent_turn',request:q,turn:{index:0,input:{}}}),/TRANSPORT|UNSUPPORTED/);assert.equal(count(),0);assert.equal(g.frames.length,0);},{gatewayDependencies:g.dependencies,gatewayCredential:()=> 'fixture'});});
test('已发launch丢ACK为sticky unknown，同turn零重发，官方wait阳性也不洗未知',async t=>{const g=await rawGateway(t,{loseLaunchAck:true});await using(async({instance,q})=>{await assert.rejects(instance.request({kind:'official_agent_turn',request:q,turn:{index:0,input:{}}}),/UNKNOWN|GATEWAY/);assert.equal(instance.snapshot().external_effect_unknown,true);await assert.rejects(instance.request({kind:'official_agent_turn',request:q,turn:{index:0,input:{}}}),/UNKNOWN|REPLAY/);assert.equal(g.frames.filter(f=>f.method==='agent').length,1);},{rawTransport:true,gatewayDependencies:g.dependencies,gatewayCredential:()=> 'fixture'});});

test('先seal撤意图后仍可精确停止本域run，停事实不因撤权不能读，不授新工具',async t=>{const g=await rawGateway(t,{waitUntilAbort:true});await using(async({instance,q})=>{const work=instance.request({kind:'official_agent_turn',request:q,turn:{index:0,input:{}}});const rejected=assert.rejects(work,/CLOSED/);await Promise.race([g.waiting,work]);instance.seal(q);const receipt=await instance.request({kind:'official_agent_stop',request:q,turn_index:0});await rejected;const proof=instance.verifyStopReceipt(receipt,{request:q,index:0});assert.equal(proof.status,'aborted');assert.equal(proof.official_execution_stopped,true);assert.equal(g.frames.filter(f=>f.method==='sessions.abort').length,1);await instance.request({kind:'official_agent_stop',request:q,turn_index:0});assert.equal(g.frames.filter(f=>f.method==='sessions.abort').length,1);await instance.close();assert.equal(instance.verifyStopReceipt(receipt,{request:q,index:0}).official_execution_stopped,true);},{rawTransport:true,gatewayDependencies:g.dependencies,gatewayCredential:()=> 'fixture'});});

test('同journal重建controller不能洗durable turn或重置额度，旧Caller停证不继承',async t=>{const g=await rawGateway(t);await using(async({instance,q,options,createControl})=>{await instance.request({kind:'official_agent_turn',request:q,turn:{index:0,input:{}}});await instance.close();const next=createControl(options);try{assert.equal(next.snapshot().external_effect_unknown,true);assert.equal(next.snapshot().previous_caller_stop_unproven,true);await assert.rejects(next.request({kind:'official_agent_turn',request:q,turn:{index:0,input:{}}}),/UNKNOWN|REPLAY/);assert.equal(g.frames.filter(f=>f.method==='agent').length,1);}finally{await next.close();}},{rawTransport:true,gatewayDependencies:g.dependencies,gatewayCredential:()=> 'fixture'});});
test('broker服务端晚到delivery不能越绝对deadline消费旧permit',async t=>{const g=await rawGateway(t);await using(async({instance,q})=>{const receipt=await instance.request({kind:'official_agent_turn',request:q,turn:{index:0,input:{}}}),args={request:q,index:0,op:'inspect',body:{}};const permit=instance.authorizeIntent(receipt,args);assert.equal(await instance.consumeIntentPermit(permit,args),true);t.mock.timers.enable({apis:['Date'],now:q.deadline_ms+1});assert.equal(instance.authorizeBrokerDelivery(q,{op:'inspect',body:{}}),false);},{rawTransport:true,gatewayDependencies:g.dependencies,gatewayCredential:()=> 'fixture'});});
test('sealed闭域证据必须本controller私有snapshot且全部Caller记录已归还',async t=>{const g=await rawGateway(t);await using(async({instance,q})=>{await instance.request({kind:'official_agent_turn',request:q,turn:{index:0,input:{}}});const sealed=instance.seal(q);assert.equal(instance.verifySealedExecution(sealed,{request:q}),false);const closed=await instance.close();assert.equal(instance.verifySealedExecution(closed,{request:q}),true);assert.equal(instance.verifySealedExecution({...closed},{request:q}),false);},{rawTransport:true,gatewayDependencies:g.dependencies,gatewayCredential:()=> 'fixture'});});
test('实际方法重复metadata/transport声明不能被regex挑一条接受，额度非法同样零IO',async t=>{const g=await rawGateway(t);await using(async({q,options,createControl,count})=>{for(const text of [q.method.text.replace('metadata:\n','metadata:\n  execution_transports:\n    - raw-model-v1\n'),q.method.text.replace('metadata:\n','metadata:\n  x: y\nmetadata:\n')]){let extra;try{extra=createControl({...options,request:{...q,method:{...q.method,text}}});assert.fail('duplicate declaration accepted');}catch(error){assert.match(error.message,/RAW_TRANSPORT/);}finally{await extra?.close();}}for(const max_turns of [undefined,0,65,1.5])assert.throws(()=>createControl({...options,request:{...q,max_turns}}),/RAW_TRANSPORT/);assert.equal(count(),0);assert.equal(g.frames.length,0);},{rawTransport:true,gatewayDependencies:g.dependencies,gatewayCredential:()=> 'fixture'});});

test('默认工厂仅从同冷runtime/source和冻结三阶段预算构建，不给旧模式或改scope开Caller',async t=>{const g=await rawGateway(t);await using(async({q,options,createFactory,runDir})=>{assert.equal(typeof createFactory,'function');const request={...q,worker_deadline_ms:q.deadline_ms-2000,receipt_deadline_ms:q.deadline_ms-1000};const scope={run_id:q.run_id,task_id:q.task_id,binding_id:q.binding_id,source_commit:q.source_commit,activity:q.activity_key};const factory=createFactory({runtimeRoot:options.runtimeRoot,source:options.source,home:options.home});const control=factory({request,scope,directory:runDir});try{assert.equal(control.snapshot().pending,0);assert.throws(()=>factory({request,scope:{...scope,task_id:'foreign'},directory:runDir}),/SCOPE/);assert.throws(()=>factory({request:{...request,execution_transport:undefined},scope,directory:runDir}),/TRANSPORT/);}finally{await control.close();}},{rawTransport:true,gatewayDependencies:g.dependencies,gatewayCredential:()=> 'fixture'});});

test('raw只核冻结父Code包：全局旧Commander不冒称已加载新版，包漂移仍零Agent',async t=>{const g=await rawGateway(t);await using(async({instance,q,options,runtimeRoot})=>{for(const folder of ['.openclaw/commander','openclaw-root/workspaces-root/clawd-work-commander'])writeFileSync(join(options.home,folder,'skills/workflow-commander/SKILL.md'),'old global Commander 2.1');assert.equal(await instance.authorizeParentContext(q),true);const receipt=await instance.request({kind:'official_agent_turn',request:q,turn:{index:0,input:{}}});assert.equal(instance.verifyTurnReceipt(receipt,{request:q,index:0}).status,'ok');const path=join(runtimeRoot,'commander/AGENTS.md');writeFileSync(path,readFileSync(path,'utf8')+'\nDRIFT');await assert.rejects(instance.authorizeParentContext(q),/SOURCE/);assert.equal(g.frames.filter(f=>f.method==='agent').length,1);},{rawTransport:true,gatewayDependencies:g.dependencies,gatewayCredential:()=> 'fixture'});});
test('旧child相同全局漂移仍拒绝，raw父包例外不扩旧身份',async()=>using(async({instance,q,options})=>{writeFileSync(join(options.home,'.openclaw/commander/skills/workflow-commander/SKILL.md'),'old global Commander 2.1');await assert.rejects(instance.request({kind:'activity_skill_authority',request:q}),/COMMANDER_WORKSPACE_DRIFT/);}));

const controlScope=()=>({protocol:'runner-control-acceptance/v1',activity_key:'scoring',allowed_intents:['inspect','finish']});
test('中央唯一scope授权控制验收：真实GET Task后仅inspect，q字段不能授phone/business',async t=>{const g=await rawGateway(t);await using(async({instance,q,routes})=>{routes.get('/api/brain/tasks/'+q.task_id).payload.scope.control_scope=controlScope();const receipt=await instance.request({kind:'official_agent_turn',request:q,turn:{index:0,input:{}}});for(const op of ['phone','business'])assert.throws(()=>instance.authorizeIntent(receipt,{request:q,index:0,op,body:{}}),/CONTROL_SCOPE/);const args={request:q,index:0,op:'inspect',body:{}};const permit=instance.authorizeIntent(receipt,args);assert.equal(await instance.consumeIntentPermit(permit,args),true);assert.equal(instance.authorizeBrokerDelivery(q,{op:'business',body:{}}),false);assert.equal(instance.authorizeBrokerDelivery(q,{op:'inspect',body:{}}),true);},{rawTransport:true,scoring:true,controlAcceptance:true,gatewayDependencies:g.dependencies,gatewayCredential:()=> 'fixture'});});
test('中央控制scope重复或畸形拒绝零Agent；q自报控制scope也不能替代中央授权',async t=>{const g=await rawGateway(t);for(const mutate of [p=>{p.control_scope=controlScope();p.scope={control_scope:controlScope()};},p=>{p.scope={control_scope:{...controlScope(),allowed_intents:['finish','inspect']}};},p=>{p.scope={control_scope:{...controlScope(),extra:true}};}])await using(async({instance,q,routes})=>{mutate(routes.get('/api/brain/tasks/'+q.task_id).payload);await assert.rejects(instance.authorizeParentContext(q),/CONTROL_SCOPE/);},{rawTransport:true,scoring:true,controlAcceptance:true,gatewayDependencies:g.dependencies,gatewayCredential:()=> 'fixture'});assert.equal(g.frames.filter(f=>f.method==='agent').length,0);});

test('q自报控制scope无中央声明必须拒，已授inspect后中央scope被撤也不交付',async t=>{const g=await rawGateway(t);await using(async({instance,q,routes})=>{const payload=routes.get('/api/brain/tasks/'+q.task_id).payload;delete payload.scope;await assert.rejects(instance.authorizeParentContext(q),/CONTROL_SCOPE/);assert.equal(g.frames.filter(f=>f.method==='agent').length,0);},{rawTransport:true,scoring:true,controlAcceptance:true,gatewayDependencies:g.dependencies,gatewayCredential:()=> 'fixture'});await using(async({instance,q,routes})=>{const receipt=await instance.request({kind:'official_agent_turn',request:q,turn:{index:0,input:{}}}),args={request:q,index:0,op:'inspect',body:{}};const permit=instance.authorizeIntent(receipt,args);delete routes.get('/api/brain/tasks/'+q.task_id).payload.scope;await assert.rejects(instance.consumeIntentPermit(permit,args),/CONTROL_SCOPE/);assert.equal(instance.authorizeBrokerDelivery(q,{op:'inspect',body:{}}),false);},{rawTransport:true,scoring:true,controlAcceptance:true,gatewayDependencies:g.dependencies,gatewayCredential:()=> 'fixture'});});

test('控制验收精确claim不可换owner或相同owner新认领，缺冻结claim首Agent前拒',async t=>{const g=await rawGateway(t);for(const change of [{claimed_by:'other'},{claimed_at:'2026-11-05T05:01:00.000Z'},{claimed_at:undefined}])await using(async({instance,q,routes})=>{Object.assign(routes.get('/api/brain/tasks/'+q.task_id),change);await assert.rejects(instance.authorizeParentContext(q),/CONTROL_CLAIM/);},{rawTransport:true,scoring:true,controlAcceptance:true,gatewayDependencies:g.dependencies,gatewayCredential:()=> 'fixture'});assert.equal(g.frames.filter(f=>f.method==='agent').length,0);});

test('只读续棒必须旧私有闭域证且仅一次，沿原index与总额度/截止，不复开旧域',async t=>{const g=await rawGateway(t);await using(async({instance,q})=>{const first=await instance.request({kind:'official_agent_turn',request:q,turn:{index:0,input:{}}});assert.equal(typeof instance.createReadOnlyContinuation,'function');assert.throws(()=>instance.createReadOnlyContinuation({request:q,snapshot:instance.snapshot(),startIndex:1}),/CONTINUATION/);const stopped=await instance.close();assert.throws(()=>instance.createReadOnlyContinuation({request:q,snapshot:{...stopped},startIndex:1}),/CONTINUATION/);assert.throws(()=>instance.createReadOnlyContinuation({request:q,snapshot:stopped,startIndex:0}),/CONTINUATION/);t.mock.timers.enable({apis:['Date'],now:q.deadline_ms+1});assert.throws(()=>instance.createReadOnlyContinuation({request:q,snapshot:stopped,startIndex:1}),/CONTINUATION/);t.mock.timers.reset();const next=instance.createReadOnlyContinuation({request:q,snapshot:stopped,startIndex:1});try{assert.throws(()=>instance.createReadOnlyContinuation({request:q,snapshot:stopped,startIndex:1}),/CONTINUATION/);await assert.rejects(next.request({kind:'official_agent_turn',request:q,turn:{index:0,input:{}}}),/REPLAY/);const receipt=await next.request({kind:'official_agent_turn',request:q,turn:{index:1,input:{correction:'fixture'}}});for(const op of ['phone','business'])assert.throws(()=>next.authorizeIntent(receipt,{request:q,index:1,op,body:{}}),/CONTROL_SCOPE/);const args={request:q,index:1,op:'inspect',body:{}};assert.equal(await next.consumeIntentPermit(next.authorizeIntent(receipt,args),args),true);await assert.rejects(next.request({kind:'official_agent_turn',request:q,turn:{index:2,input:{}}}),/REPLAY/);const closed=await next.close();assert.equal(next.verifySealedExecution(closed,{request:q}),true);assert.throws(()=>next.createReadOnlyContinuation({request:q,snapshot:closed,startIndex:2}),/CONTINUATION/);assert.equal(g.frames.filter(f=>f.method==='agent').length,2);assert.throws(()=>instance.authorizeIntent(first,{request:q,index:0,op:'inspect',body:{}}),/CLOSED/);}finally{await next.close();}},{rawTransport:true,gatewayDependencies:g.dependencies,gatewayCredential:()=> 'fixture'});});

test('总max_turns已耗尽或launch未知不能授只读续棒',async t=>{const g=await rawGateway(t);await using(async({instance,q})=>{for(let index=0;index<q.max_turns;index++)await instance.request({kind:'official_agent_turn',request:q,turn:{index,input:{}}});const closed=await instance.close();assert.throws(()=>instance.createReadOnlyContinuation({request:q,snapshot:closed,startIndex:q.max_turns}),/CONTINUATION/);assert.equal(g.frames.filter(f=>f.method==='agent').length,q.max_turns);},{rawTransport:true,gatewayDependencies:g.dependencies,gatewayCredential:()=> 'fixture'});const lost=await rawGateway(t,{loseLaunchAck:true});await using(async({instance,q})=>{await assert.rejects(instance.request({kind:'official_agent_turn',request:q,turn:{index:0,input:{}}}),/UNKNOWN|GATEWAY/);const closed=await instance.close();assert.throws(()=>instance.createReadOnlyContinuation({request:q,snapshot:closed,startIndex:1}),/CONTINUATION/);},{rawTransport:true,gatewayDependencies:lost.dependencies,gatewayCredential:()=> 'fixture'});});

test('控制验收额度/transport必须同中央scope，不能Task8而q64或顶层双声明',async t=>{const g=await rawGateway(t);for(const change of [p=>p.scope.max_turns++,p=>delete p.scope.execution_transport,p=>p.execution_transport=p.scope.execution_transport])await using(async({instance,q,routes})=>{change(routes.get('/api/brain/tasks/'+q.task_id).payload);await assert.rejects(instance.authorizeParentContext(q),/CONTROL_SCOPE/);},{rawTransport:true,scoring:true,controlAcceptance:true,gatewayDependencies:g.dependencies,gatewayCredential:()=> 'fixture'});assert.equal(g.frames.filter(f=>f.method==='agent').length,0);});
test('authority在途但尚无turnintent时同目录重建仍保旧Caller未知，零新launch',async()=>using(async({instance,q,options,createControl,firstRequest,count})=>{const work=instance.authorizeParentContext(q),rejected=assert.rejects(work,/CLOSED/);await firstRequest;assert.equal(instance.snapshot().pending,1);const next=createControl(options);try{await assert.rejects(next.authorizeParentContext(q),/UNKNOWN/);const closed=await next.close();assert.equal(closed.previous_caller_stop_unproven,true);assert.equal(closed.execution_unknown,true);assert.equal(closed.execution_stopped,false);assert.equal(count(),1);}finally{await next.close();await instance.close();await rejected;}},{rawTransport:true,delay:true}));

test('官方run/effective正确且sessionlist阳性，终态跨session或缺session/turn仍拒绝',async t=>{for(const status of ['ok','error','aborted','timeout'])for(const terminalIdentity of ['wrong_session','missing_session','missing_turn']){const g=await rawGateway(t,{status,terminalIdentity});await using(async({instance,q})=>{await assert.rejects(instance.request({kind:'official_agent_turn',request:q,turn:{index:0,input:{}}}),/RAW_TERMINAL/);const closed=await instance.close();assert.equal(closed.execution_unknown,true);assert.equal(closed.execution_stopped,false);assert.equal(g.frames.filter(f=>f.method==='agent').length,1);},{rawTransport:true,gatewayDependencies:g.dependencies,gatewayCredential:()=> 'fixture'});}});

test('官方非ok终态有精确session/实际turn仍可证明本模型域停止，不授业务intent',async t=>{for(const status of ['error','aborted','timeout']){const g=await rawGateway(t,{status});await using(async({instance,q})=>{const receipt=await instance.request({kind:'official_agent_turn',request:q,turn:{index:0,input:{}}}),verified=instance.verifyTurnReceipt(receipt,{request:q,index:0});assert.equal(verified.status,status);assert.equal(verified.turn_id,'actual-fixture-turn');assert.throws(()=>instance.authorizeIntent(receipt,{request:q,index:0,op:'inspect',body:{}}),/RECEIPT/);const closed=await instance.close();assert.equal(instance.verifySealedExecution(closed,{request:q}),true);},{rawTransport:true,gatewayDependencies:g.dependencies,gatewayCredential:()=> 'fixture'});}});

test('新成功协议Worker消费真实agent final而非accepted ACK，raw session不持久也严绑Code预派生executionID而保留requestUUID',async t=>{
 const g=await rawGateway(t,{waitReceiptAbsent:true,sessionGone:true});await using(async({instance,q})=>{
  const receipt=await instance.request({kind:'official_agent_turn',request:q,turn:{index:0,input:{brief:'fixture only'}}}),verified=instance.verifyTurnReceipt(receipt,{request:q,index:0});assert.equal(verified.status,'ok');assert.equal(verified.session_id,hiddenSession(g.frames.find(f=>f.method==='agent').params.idempotencyKey));assert.notEqual(verified.session_id,g.frames.find(f=>f.method==='agent').params.sessionId);assert.equal(verified.source_session_id,g.frames.find(f=>f.method==='agent').params.sessionId);assert.equal(verified.turn_id,'actual-fixture-turn');assert.equal(verified.text,'{"op":"inspect","body":{}}');assert.equal(g.connections(),1);assert.deepEqual(g.frames.map(f=>f.method),['connect','agent','agent.wait']);await instance.close();
 },{rawTransport:true,terminalPolicy:'direct-final-plus-run-wait/v1',gatewayDependencies:g.dependencies,gatewayCredential:()=> 'fixture'});
});

test('producer meta和receipt即使自洽也不能替换Worker原Code sessionId',async t=>{const g=await rawGateway(t,{waitReceiptAbsent:true,sessionGone:true,producerForeignSession:true});await using(async({instance,q})=>{await assert.rejects(instance.request({kind:'official_agent_turn',request:q,turn:{index:0,input:{brief:'fixture only'}}}),/RAW_TERMINAL/);const closed=await instance.close();assert.equal(closed.execution_unknown,true);assert.equal(g.frames.filter(f=>f.method==='agent').length,1);assert.equal(g.frames.filter(f=>f.method==='sessions.list').length,0);},{rawTransport:true,gatewayDependencies:g.dependencies,gatewayCredential:()=> 'fixture'});});

test('新raw journal双身份不能混成旧ID或接受非UUID source；旧重建始终unknown',async t=>{const g=await rawGateway(t);await using(async({instance,q,options,createControl,journalDirectory})=>{const receipt=await instance.request({kind:'official_agent_turn',request:q,turn:{index:0,input:{}}});const verified=instance.verifyTurnReceipt(receipt,{request:q,index:0}),path=join(journalDirectory,readdirSync(journalDirectory).find(n=>/^raw-.*-turn-0.intent.json$/.test(n))),original=readFileSync(path,'utf8'),intent=JSON.parse(original);assert.equal(intent.schema_version,2);assert.equal(intent.session_identity,'internal-session-effects-run/v1');assert.equal(intent.source_session_id,g.frames.find(f=>f.method==='agent').params.sessionId);assert.equal(intent.session_id,hiddenSession(verified.official_run_id));assert.notEqual(intent.source_session_id,intent.session_id);assert.equal(intent.source_session_key,g.frames.find(f=>f.method==='agent').params.sessionKey);await instance.close();try{for(const change of [v=>v.session_id=v.source_session_id,v=>v.schema_version=1,v=>v.session_identity='other',v=>v.source_session_id='-'.repeat(36)]){const wrong=structuredClone(intent);change(wrong);writeFileSync(path,JSON.stringify(wrong));assert.throws(()=>createControl(options),/RAW_JOURNAL/);}writeFileSync(path,original);const rebuilt=createControl(options);try{assert.equal(rebuilt.snapshot().previous_caller_stop_unproven,true);await assert.rejects(rebuilt.request({kind:'official_agent_turn',request:q,turn:{index:1,input:{}}}),/UNKNOWN/);assert.equal(g.frames.filter(f=>f.method==='agent').length,1);}finally{await rebuilt.close();}}finally{writeFileSync(path,original);}},{rawTransport:true,gatewayDependencies:g.dependencies,gatewayCredential:()=> 'fixture'});});

// Only a fixture-scoped reader can supply an archived credential. The live
// controller must never discover credentials just because HOME is populated.
function fixtureCredential(){
 const file=join(process.env.HOME,'.credentials/mmv-official-gateway.env'),st=lstatSync(file);
 if(!st.isFile()||st.isSymbolicLink()||st.uid!==process.getuid()||(st.mode&0o777)!==0o600)throw Error('INVALID_FIXTURE_CREDENTIAL');
 const values=[...readFileSync(file,'utf8').matchAll(/^OPENCLAW_GATEWAY_TOKEN=([^\r\n]+)$/gm)];
 if(values.length!==1)throw Error('INVALID_FIXTURE_CREDENTIAL');
 return values[0][1];
}
async function isolatedDefaultCredential(mode,fn){
 const root=mkdtempSync(join(tmpdir(),'official-default-credential-')),previous=process.env.HOME;
 const dir=join(root,'.credentials'),file=join(dir,'mmv-official-gateway.env');mkdirSync(dir,{mode:0o700});
 const value='OPENCLAW_GATEWAY_TOKEN=fixture-default-only\n';
 if(mode!=='missing'){
  if(mode==='symlink'){const target=join(root,'fixture-token');writeFileSync(target,value,{mode:0o600});symlinkSync(target,file);}
  else writeFileSync(file,mode==='duplicate'?value+value:value,{mode:0o600});
  if(mode==='permissions'){
   chmodSync(file,0o644);
   assert.equal(lstatSync(file).mode&0o777,0o644);
  }
 }
 process.env.HOME=root;
 try{return await fn();}finally{if(previous===undefined)delete process.env.HOME;else process.env.HOME=previous;rmSync(root,{recursive:true,force:true});}
}
test('archived credential replay runs real Caller raw turn',async t=>{
 await isolatedDefaultCredential('valid',async()=>{const g=await rawGateway(t,{expectedToken:'fixture-default-only'});
  await using(async({instance,q})=>{
   const receipt=await instance.request({kind:'official_agent_turn',request:q,turn:{index:0,input:{brief:'isolated fake credential'}}});
   assert.equal(instance.verifyTurnReceipt(receipt,{request:q,index:0}).status,'ok');
   assert.equal(g.frames.filter(f=>f.method==='agent').length,1);
   assert.equal(g.frames.filter(f=>f.method==='agent.wait').length,1);
   const closed=await instance.close();assert.equal(instance.verifySealedExecution(closed,{request:q}),true);
  },{rawTransport:true,gatewayDependencies:g.dependencies,gatewayCredential:fixtureCredential});
 });
});
test('archived credential replay also covers sealed exact-run stop',async t=>{
 await isolatedDefaultCredential('valid',async()=>{const g=await rawGateway(t,{expectedToken:'fixture-default-only',waitUntilAbort:true});
  await using(async({instance,q})=>{
   const work=instance.request({kind:'official_agent_turn',request:q,turn:{index:0,input:{}}});const rejected=assert.rejects(work,/CLOSED/);rejected.catch(()=>{});
   await Promise.race([g.waiting,work]);instance.seal(q);
   const receipt=await instance.request({kind:'official_agent_stop',request:q,turn_index:0});await rejected;
   assert.equal(instance.verifyStopReceipt(receipt,{request:q,index:0}).official_execution_stopped,true);
   assert.equal(g.frames.filter(f=>f.method==='sessions.abort').length,1);
   const closed=await instance.close();assert.equal(instance.verifySealedExecution(closed,{request:q}),true);
  },{rawTransport:true,gatewayDependencies:g.dependencies,gatewayCredential:fixtureCredential});
 });
});
test('archived credential missing, non600, symlink and duplicate declaration reject before first Gateway connection',async t=>{
 for(const mode of ['missing','permissions','symlink','duplicate'])await isolatedDefaultCredential(mode,async()=>{
  const g=await rawGateway(t,{expectedToken:'fixture-default-only'});
  await using(async({instance,q})=>{
   await assert.rejects(instance.request({kind:'official_agent_turn',request:q,turn:{index:0,input:{}}}));
   assert.equal(g.connections(),0,mode);assert.equal(g.frames.length,0,mode);
  },{rawTransport:true,gatewayDependencies:g.dependencies,gatewayCredential:fixtureCredential});
 });
});

 test('真实Caller精确abort与全部close归还后父loop保留失败但允许known-stopped',async t=>{
 const g=await rawGateway(t,{waitUntilAbort:true});
 await using(async({instance,q,journalDirectory})=>{
  const {startPrimaryActivityBroker}=await import('../activity-skill-primary-broker.mjs');
  const {runActivitySkillParentLoop}=await import('../activity-skill-parent-loop.mjs');
  const directory=join(journalDirectory,'parent-broker'),delivery={...q,broker_request_path:join(directory,'broker-request.json')};
  const broker=await startPrimaryActivityBroker({directory,request:delivery,inspect:async()=>({}),phone:async()=>{throw Error('NO_PHONE');},business:async()=>{throw Error('NO_BUSINESS');},authorizeParentContext:()=>instance.authorizeParentContext(q)});
  const signal=new AbortController();
  try{
   const running=runActivitySkillParentLoop({request:q,brokerRequest:delivery,broker,control:instance,signal:signal.signal});
   await Promise.race([g.waiting,running.then(()=>{throw Error('EARLY_PARENT_RETURN');})]);signal.abort();const out=await running;
   assert.equal(out.reason,'official_turn_unverified');assert.equal(out.official_execution_stopped,true);assert.equal(out.model_execution_unknown,false);
   assert.equal(instance.verifySealedExecution(instance.snapshot(),{request:q}),true);
   assert.equal(g.frames.filter(frame=>frame.method==='agent').length,1);
   assert.equal(g.frames.filter(frame=>frame.method==='sessions.abort').length,1);
  }finally{await broker.close();}
 },{rawTransport:true,splitDeadlines:true,gatewayDependencies:g.dependencies,gatewayCredential:()=> 'fixture'});
 });

test('不能从旧凭据自动恢复会话，即使 HOME 有有效配置也不连接',async t=>{
 await isolatedDefaultCredential('valid',async()=>{
  const g=await rawGateway(t,{expectedToken:'fixture-default-only'});
  await using(async({instance,q})=>{
   await assert.rejects(instance.request({kind:'official_agent_turn',request:q,turn:{index:0,input:{}}}));
   assert.equal(g.connections(),0);
  },{rawTransport:true,gatewayDependencies:g.dependencies});
 });
});
