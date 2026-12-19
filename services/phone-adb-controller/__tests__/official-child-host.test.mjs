import test from 'node:test';
import assert from 'node:assert/strict';
const host=await import('../official-child-host.mjs').catch(e=>{if(e.code==='ERR_MODULE_NOT_FOUND'&&e.url===new URL('../official-child-host.mjs',import.meta.url).href)return {};throw e;});
test('公共official child宿主必须提供受控同进程RPC入口',()=>{assert.equal(typeof host.createPublicOfficialChildRpc,'function');});

import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,cpSync,rmSync,existsSync,realpathSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import {spawnSync} from 'node:child_process';
import {digest} from '../runtime-definition.mjs';
const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const legacyFixture=JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/commander-global-v21.json.gz',import.meta.url))));
for(const delivery of ['delivered','pending'])test('public production dispatch uses one durable owner RPC and preserves completion '+delivery,()=>using(async x=>{
 x.q.worker_deadline_ms=x.q.deadline_ms-2000;x.q.receipt_deadline_ms=x.q.deadline_ms-1000;
 let dispatches=0,waits=0;const dir=join(x.home,'.openclaw/leadgen-activity-runs',x.agent.skillRunKey(x.q)),child=id(81),session='agent:skill-factory:subagent:owner-rpc-fixture';
 let readerOpens=0,readerCloses=0;
 const ownerReadConnectionFactory=async()=>{readerOpens++;return {async read(method,params){
  const parent=params.key??params.sessionKey;
  if(method==='sessions.describe')return {body:{session:{key:parent,sessionId:'owner-fixture',hasActiveRun:false,activeRunIds:[],snapshotAt:Date.now()}}};
  if(method==='chat.history')return {body:{sessionKey:parent,sessionId:'owner-fixture',pendingInputs:{total:0,queuedCount:0,items:[]}}};
  return {body:{ok:true,toolName:'subagents',source:'core',output:{details:{status:'ok',action:'list',callerIsSubagent:false,callerSessionKey:parent,requesterSessionKey:parent,active:[],recent:[{runId:child,sessionKey:session,execution:{state:'finished'},pendingDescendants:0,deliveryStatus:delivery}]}}}};
 },async close(){readerCloses++;return {protocol:'official-owner-read-connection/v1',connection_count:1,reconnect_count:0,pending_request_count:0,request_closed:true,websocket_closed:true,socket_closed:true,shutdown_seen:false,restart_seen:false};}};};
 const rpc=x.host.createPublicOfficialChildRpc({...x.options,agentOptions:{...x.options.agentOptions,ownerReadConnectionFactory,execute:async(command,args)=>{
  if(command===Symbol.for('zenithjoy.archived-owner-v1')){
   assert.deepEqual(args.slice(0,2),['gateway','call'],'public path must not use the blocking agent CLI');const params=JSON.parse(args[args.indexOf('--params')+1]);
   const intent=JSON.parse(readFileSync(join(dir,'owner-rpc-intent.json')));
   if(args[2]==='sessions.describe')return {code:0,stdout:JSON.stringify({session:{key:intent.parent_session_key,sessionId:'owner-fixture',hasActiveRun:false,activeRunIds:[],snapshotAt:Date.now()}})};
   if(args[2]==='chat.history')return {code:0,stdout:JSON.stringify({sessionKey:intent.parent_session_key,sessionId:'owner-fixture',pendingInputs:{total:0,queuedCount:0,items:[]}})};
   if(args[2]==='tools.invoke')return {code:0,stdout:JSON.stringify({ok:true,toolName:'subagents',source:'core',output:{details:{status:'ok',action:'list',callerIsSubagent:false,callerSessionKey:intent.parent_session_key,requesterSessionKey:intent.parent_session_key,active:[],recent:[{runId:child,sessionKey:session,execution:{state:'finished'},pendingDescendants:0,deliveryStatus:delivery}]}}})};
   if(args[2]==='agent'){
    dispatches++;assert.equal(params.idempotencyKey,intent.owner_run_id);assert.equal(args.includes('--expect-final'),false);
    const request=JSON.parse(readFileSync(join(dir,'agent-request.json')));
    writeFileSync(join(dir,'spawn-claimed.json'),JSON.stringify({...request,source_commit:x.q.source_commit,claimed_at:new Date().toISOString()}));
    const raw=JSON.stringify({status:'accepted',runId:child,childSessionKey:session,resolvedProvider:'openai',resolvedModel:'openai/gpt-6.1-sol'});
    const bound=spawnSync('/usr/bin/python3',[join(x.runtime,'commander/wf-agent-handoff.py'),'bind',dir],{input:JSON.stringify({raw_spawn_receipt:raw}),encoding:'utf8'});assert.equal(bound.status,0,bound.stderr);
    return {code:0,stdout:JSON.stringify({status:'accepted',runId:params.idempotencyKey,sessionKey:params.sessionKey,agentId:'work-commander',acceptedAt:Date.now()})};
   }
   assert.equal(args[2],'agent.wait');waits++;assert.equal(params.runId,intent.owner_run_id);
   return {code:0,stdout:JSON.stringify({runId:params.runId,status:'error',startedAt:intent.started_at_ms,endedAt:Date.now()})};
  }
  assert.equal(command,'python3');assert.ok(args.includes('await'));
  writeFileSync(join(dir,'agent-terminal.json'),JSON.stringify({runId:child,status:'error',endedAt:Date.now()}));return {code:0,stdout:''};
 }}});
 const result=await rpc({kind:'activity_skill',request:x.q});assert.equal(dispatches,1);assert.equal(waits,1);assert.equal(readerOpens,1);assert.equal(readerCloses,1);
 assert.equal(result.result.owner_execution_stopped,delivery==='delivered');assert.equal(result.result.child_execution_stopped,true);assert.equal(result.result.execution_stopped,delivery==='delivered');assert.equal(result.result.status,delivery==='delivered'?'error':'unknown');
 assert.equal(existsSync(join(dir,'parent-cli-result.json')),false);assert.equal(existsSync(join(dir,'parent-owner-result.json')),true);
 const closure=JSON.parse(readFileSync(join(dir,'parent-owner-closure.json')));assert.equal(closure.session_quiescent,delivery==='delivered');assert.equal(existsSync(join(dir,'agent-returned.json')),delivery==='delivered');
}));
function legacyWorkspace(home){
 const base=join(home,'.openclaw/commander'),workspace=join(home,'openclaw-root/workspaces-root/clawd-work-commander');
 for(const [name,body]of Object.entries(legacyFixture.files)){const file=join(base,name);mkdirSync(join(file,'..'),{recursive:true});writeFileSync(file,Buffer.from(body,'base64'));}
 writeFileSync(join(base,'runtime-manifest.json'),Buffer.from(legacyFixture.runtime_manifest,'base64'));
 for(const name of ['AGENTS.md','skills/workflow-commander/SKILL.md']){const file=join(workspace,name);mkdirSync(join(file,'..'),{recursive:true});writeFileSync(file,Buffer.from(legacyFixture.files[name],'base64'));}
 return {base,workspace};
}
async function using(fn,{legacy=false}={}){
 const dir=realpathSync(mkdtempSync(join(tmpdir(),'official-child-host-'))),runtime=join(dir,'runtime'),home=join(dir,'home');mkdirSync(home,{mode:0o700});
 cpSync(fileURLToPath(new URL('../',import.meta.url)),runtime,{recursive:true,filter:path=>!path.split('/').some(p=>['__tests__','node_modules','__pycache__'].includes(p))});
 if(process.env.TEST_DROP_SKILL_LAUNCH_GUARD==='1'){const file=join(runtime,'leadgen-skill-agent.mjs');writeFileSync(file,readFileSync(file,'utf8').replace(" if(beforeLaunch!==undefined){if(typeof beforeLaunch!=='function'||await beforeLaunch()!==true)throw Error('RPC_SKILL_LAUNCH_UNAUTHORIZED');}\n",''));}
 if(process.env.TEST_DROP_PUBLIC_CHILD_RELAY==='1'){const file=join(runtime,'leadgen-skill-agent.mjs');writeFileSync(file,readFileSync(file,'utf8').replace("const publicChild=q.primary_host==='official-child-v1'&&q.mode==='execute'&&q.public_domain&&q.execution_transport===undefined&&q.max_turns===undefined;",'const publicChild=false;').replace('get=centralGet','get=async()=>JSON.parse(readFileSync(join(root,"test-central-binding.json"),"utf8"))'));}
 const authority=await import(pathToFileURL(join(runtime,'public-domain-authority.mjs')).href),host=await import(pathToFileURL(join(runtime,'official-child-host.mjs')).href);
 const methodName='douyin-leadgen-activity-103-scoring',methodPath=join(runtime,'skills',methodName,'SKILL.md'),old=readFileSync(methodPath,'utf8'),text=/^  primary_hosts:/m.test(old)?old:old.replace('metadata:\n','metadata:\n  primary_hosts: [official-child-v1]\n');writeFileSync(methodPath,text);
 const sha=s=>createHash('sha256').update(s).digest('hex'),source='a'.repeat(40),runtimeHash='b'.repeat(64),contract={budget:{max_duration_s:30}};
 const run_binding={run_binding_id:id(3),workflow_id:id(4),workflow_definition_version_id:id(5),source_kind:'internal',attempt_key:'task:1',activities:{scoring:{reference_id:id(6),activity_id:id(7),activity_definition_version_id:id(8)}}};
 const identity={mode:'formal',run_id:id(1),task_id:id(2),machine_id:'us-mac-m4',profile_sha256:'c'.repeat(64),run_binding,input:{profile:'mmv-scoring',serial:'none',line:'main'}};
 const input={schema_version:1,workflow_key:'douyin_comment_scoring',task_id:id(2),run_tag:'public_host',profile:'mmv-scoring',serial:'none',line:'main',source_run:null,limit:2,comment_limit:null,run_max_seconds:1800,run_start_ts:Math.floor(Date.now()/1000),discovery_filters:null,collection_budget_s:null};
 const wf={id:id(5),source_commit:source,payload:{key:input.workflow_key,activities:[{slot_key:'scoring',reference_id:id(6),activity_id:id(7),activity_version_id:id(8)}]}};
 const files={};for(const name of ['official-child-host.mjs','leadgen-skill-agent.mjs','runtime-definition.mjs','public-domain-authority.mjs','skill-public-authority.mjs'])files['runtime/'+name]=digest(readFileSync(join(runtime,name)));
 const hostSupport='受控父IPC宿主合同fixture，不冒实际业务通过';writeFileSync(join(runtime,'skills/leadgen-official-child-host.md'),hostSupport);files['runtime/skills/leadgen-official-child-host.md']=digest(hostSupport);
 const frozen={primary_host:'official-child-v1',execution_mode:'agent',agent_input:input,workflow_version:wf,files,deployment:{source_commit:source,target:'mmv',observation_id:id(13)},release:{id:id(12)},public_domain:{...identity,runtime_snapshot_sha256:runtimeHash,company:{tenant_id:id(10),company_id:id(11),version:1,policy_id:'original'}}};frozen.snapshot_sha256=digest(frozen);writeFileSync(join(dir,'run-definition.json'),JSON.stringify(frozen));
 const q={...input,primary_host:'official-child-v1',discovery_input:null,protocol:'leadgen-activity-v1',mode:'execute',run_id:id(1),binding_id:id(3),source_commit:source,workflow_definition_version_id:id(5),release_id:id(12),observation_id:id(13),runtime_snapshot_sha256:frozen.snapshot_sha256,activity_key:'scoring',broker_host:'mmv',broker_request_path:join(dir,'skill-primary/scoring/broker-request.json'),broker_tool_path:join(runtime,'activity-skill-tool.mjs'),nonce:'d'.repeat(48),deadline_ms:Date.now()+10000,public_domain:{identity,run_binding,runtime_snapshot_sha256:runtimeHash,local_snapshot_sha256:frozen.snapshot_sha256},method:{host_support:{sha256:digest(hostSupport),text:hostSupport},name:methodName,version:'1',reference_id:id(6),activity_version_id:id(8),text,sha256:sha(text),support:{text:readFileSync(join(runtime,'skills/leadgen-activity-execution.md'),'utf8')},contract:{activity_version_id:id(8),definition_key:'douyin_comment_scoring.scoring',payload:contract,sha256:digest(contract)}}};q.method.support.sha256=sha(q.method.support.text);
 const binding={id:id(3),run_id:id(1),workflow_id:id(4),workflow_definition_version_id:id(5),source_kind:'internal',task_run_id:id(9),actor:'common-runner',external_origin:null,release_id:id(12),observation_id:id(13),attempt_key:'task:1',payload:{runtime_snapshot_sha256:runtimeHash}};
 q.worker_deadline_ms=q.deadline_ms-2000;q.receipt_deadline_ms=q.deadline_ms-1000;
 writeFileSync(join(runtime,'test-central-binding.json'),JSON.stringify({binding}));
 const av={contract_sha256:digest(contract),payload:{definition_key:q.method.contract.definition_key,contract,implementation_bindings:[{kind:'skill',status:'verified',repo:'perfectuser21/zenithjoy-workspace',revision:source,name:methodName,version:'1',content_sha256:q.method.sha256}]}};
 const task={id:id(2),status:'in_progress',claimed_by:'common-runner',result:{common_runner:{...identity}}};let reads=0,hook=()=>{};
 const get=async path=>{reads++;await hook(path);if(path.endsWith('/definition'))return {binding};if(path.endsWith('/reconciliation'))return {run_id:id(1),run_binding_id:id(3),links:{task_run_id:id(9),task_id:id(2)},task_run:{id:id(9),run_id:id(1),task_id:id(2),status:'running',ended_at:null}};if(path.includes('/tasks/'))return task;if(path.includes('/workflows/'))return {version:wf};return {version:av};};
 const unregister=authority.registerPublicDomainAuthority({runDirectory:dir,identity,business_scope:{run:input.run_tag,run_id:id(1),task_id:id(2),source_commit:source,profile:input.profile,serial:'none',attempt:'a1'},snapshot_authority:{local_snapshot_sha256:frozen.snapshot_sha256,runtime_snapshot_sha256:runtimeHash},deadline_ms:Date.now()+60000,cleanup_deadline_ms:Date.now()+120000});
 let calls=0;const baseRpc=async body=>{calls++;return {ok:true,delegated:body.kind};};
 let forbiddenCalls=0;const attempted=[];const blockedPath=join(dir,'empty-path');mkdirSync(blockedPath);const previousPath=process.env.PATH;process.env.PATH=blockedPath;
 if(legacy)legacyWorkspace(home);
 const options={runDir:dir,frozen,baseRpc,get,agentOptions:{home,...(legacy?{}:{verifyWorkspace:()=>true}),execute:async(command,args,opts)=>{forbiddenCalls++;attempted.push({at:new Date().toISOString(),command,args,timeoutMs:opts?.timeoutMs,blocked:true});throw Error('TEST_MODEL_IO_FORBIDDEN');}}};
 try{await fn({q,task,binding,runtime,home,agent:await import(pathToFileURL(join(runtime,'leadgen-skill-agent.mjs')).href),host,options,dir,unregister,get,calls:()=>calls,reads:()=>reads,forbiddenCalls:()=>forbiddenCalls,setHook:fn=>hook=fn});}finally{const audit=join(realpathSync(tmpdir()),'official-child-host-audit');mkdirSync(audit,{recursive:true,mode:0o700});writeFileSync(join(audit,dir.split('/').at(-1)+'.json'),JSON.stringify({fixture:dir,request:q,attempted,recorded_at:new Date().toISOString()}),{mode:0o600});if(previousPath===undefined)delete process.env.PATH;else process.env.PATH=previousPath;unregister();rmSync(dir,{recursive:true,force:true});}
}
test('受控host仅拦Skill，其他业务保持原RPC，authority不伪child已存在',async()=>using(async x=>{const rpc=x.host.createPublicOfficialChildRpc(x.options);assert.deepEqual(await rpc({kind:'queue'}),{ok:true,delegated:'queue'});assert.equal(x.calls(),1);assert.deepEqual(await rpc({kind:'activity_skill_authority',request:x.q}),{ok:true,authorized:false});assert.equal(x.reads(),5);}));
test('raw快照、旧Method或错误受控路径在中央与模型IO前拒绝',async()=>using(async x=>{for(const frozen of [{...x.options.frozen,execution_transport:'raw-model-v1',max_turns:2},{...x.options.frozen,primary_host:undefined}])assert.throws(()=>x.host.createPublicOfficialChildRpc({...x.options,frozen}));const rpc=x.host.createPublicOfficialChildRpc(x.options);for(const change of [{method:{...x.q.method,text:x.q.method.text.replace(/^  primary_hosts:.*\n(?:    - .*\n)*/m,'')}},{method:{...x.q.method,host_support:{...x.q.method.host_support,text:'other'}}},{broker_request_path:'/tmp/other'},{max_turns:2}])await assert.rejects(()=>rpc({kind:'activity_skill',request:{...x.q,...change}}));assert.equal(x.reads(),0);}));
test('真实runSkillAgent owner await后撤销Task不得launch；未知CLI不伪成功',async()=>using(async x=>{let launches=0;const rpc=x.host.createPublicOfficialChildRpc({...x.options,agentOptions:{...x.options.agentOptions,execute:async()=>{launches++;return {code:0,stdout:'plain parent prose',stderr:''};}}});x.task.status='cancelled';await assert.rejects(()=>rpc({kind:'activity_skill',request:x.q}));assert.equal(launches,0);}));
test('真实Caller返回后Task撤销不得交付迟到成功，原件保留',async()=>using(async x=>{let launches=0;const rpc=x.host.createPublicOfficialChildRpc({...x.options,agentOptions:{...x.options.agentOptions,execute:async(command,args)=>{assert.equal(command,Symbol.for('zenithjoy.archived-owner-v1'));const params=JSON.parse(args[args.indexOf('--params')+1]),dir=join(x.home,'.openclaw/leadgen-activity-runs',x.agent.skillRunKey(x.q));if(args[2]==='agent'){launches++;const child=JSON.parse(readFileSync(join(dir,'child-task.json'),'utf8'));assert.equal(child.host_support.sha256,x.q.method.host_support.sha256);assert.equal(child.host_support.parts.map(path=>readFileSync(path,'utf8')).join(''),x.q.method.host_support.text);x.task.status='cancelled';return {code:0,stdout:JSON.stringify({runId:params.idempotencyKey,sessionKey:params.sessionKey,agentId:'work-commander',status:'accepted',acceptedAt:Date.now()})};}assert.equal(args[2],'agent.wait');return {code:0,stdout:JSON.stringify({runId:params.runId,status:'error',endedAt:Date.now()})};}}});await assert.rejects(()=>rpc({kind:'activity_skill',request:x.q}),/AUTHORITY_REVOKED/);assert.equal(launches,1);assert.equal(existsSync(join(x.options.agentOptions.home,'.openclaw')),true);}));

for(const legacy of [false,true])test('真实子Node薄客户端经父IPC授权，Task撤销后phone/business零新增 '+(legacy?'固定2.1兼容':'原strict'),async()=>using(async x=>{
 const runtime=join(x.dir,'runtime'),agent=await import(pathToFileURL(join(runtime,'leadgen-skill-agent.mjs')).href),{startPrimaryActivityBroker}=await import(pathToFileURL(join(runtime,'activity-skill-primary-broker.mjs')).href);
 const home=x.options.agentOptions.home,q=x.q,officialDir=join(home,'.openclaw/leadgen-activity-runs',agent.skillRunKey(q));mkdirSync(officialDir,{recursive:true,mode:0o700});
 if(!legacy)for(const folder of ['.openclaw/commander','openclaw-root/workspaces-root/clawd-work-commander'])for(const name of ['AGENTS.md','skills/workflow-commander/SKILL.md']){const path=join(home,folder,name);mkdirSync(join(path,'..'),{recursive:true});writeFileSync(path,readFileSync(join(runtime,'commander',name)));}
 const identity={run_id:q.run_id,task_id:q.task_id,parent_session_key:'agent:work-commander:fixture',nonce:q.nonce,expires_at:q.deadline_ms/1000},child=id(30);
 const records={'activity-request.json':q,'agent-request.json':identity,'spawn-claimed.json':{...identity,source_commit:q.source_commit},'agent-binding.json':{...identity,child_session_key:'agent:skill-factory:subagent:fixture',child_run_id:child},'spawn-receipt.json':{runId:child,childSessionKey:'agent:skill-factory:subagent:fixture',resolvedProvider:'openai',resolvedModel:'gpt-6.1-sol'}};
 for(const [name,value]of Object.entries(records))if(!legacy||name!=='spawn-claimed.json')writeFileSync(join(officialDir,name),JSON.stringify(value),{mode:0o600});
 if(legacy){const args=[join(runtime,'leadgen-skill-agent.mjs'),'claim',officialDir],claimed=spawnSync(process.execPath,args,{encoding:'utf8',env:{...process.env,HOME:home}});assert.equal(claimed.status,0,claimed.stderr);assert.equal(JSON.parse(claimed.stdout).nonce,q.nonce);assert.notEqual(spawnSync(process.execPath,args,{encoding:'utf8',env:{...process.env,HOME:home}}).status,0);assert.equal(agent.skillExecutionIdentity(q,{home}).child_run_id,child);}
 let effects=0;const rpc=x.host.createPublicOfficialChildRpc(x.options),directory=join(x.dir,'skill-primary/scoring');
 const broker=await startPrimaryActivityBroker({directory,request:q,authorize:async()=> (await rpc({kind:'activity_skill_authority',request:q})).authorized,inspect:async()=>({}),phone:async()=>{effects++;return {};},business:async()=>{effects++;return {};}});
 try{assert.equal((await agent.relayActivityTool(officialDir,'business',{operation:'inspect.test',input:{}},{home,surface:'gateway_exec',requireSurface:true})).ok,true);assert.equal(effects,1);await assert.rejects(()=>agent.relayActivityTool(officialDir,'business',{operation:'inspect.test',input:{}},{home,surface:'exec_gateway',requireSurface:true}),/SURFACE_CHANGED/);writeFileSync(join(officialDir,'spawn-receipt.json'),JSON.stringify({...records['spawn-receipt.json'],runId:id(31)}),{mode:0o600});await assert.rejects(()=>agent.relayActivityTool(officialDir,'business',{operation:'inspect.test',input:{}},{home,surface:'gateway_exec',requireSurface:true}),/UNAUTHORIZED/);writeFileSync(join(officialDir,'spawn-receipt.json'),JSON.stringify(records['spawn-receipt.json']),{mode:0o600});assert.equal(effects,1);x.task.status='cancelled';await assert.rejects(()=>agent.relayActivityTool(officialDir,'business',{operation:'inspect.test',input:{}},{home}));await assert.rejects(()=>agent.relayActivityTool(officialDir,'phone',{command:'status',args:[]},{home}));x.unregister();await assert.rejects(()=>agent.relayActivityTool(officialDir,'business',{operation:'inspect.test',input:{}},{home}));assert.equal(effects,1);if(legacy){let stopped=0;const stopOptions={home,execute:async()=>{stopped++;writeFileSync(join(officialDir,'child-stop-readback.json'),JSON.stringify({runId:child,status:'aborted',endedAt:Date.now()}),{mode:0o600});return {code:0,stdout:'',stderr:''};}};assert.equal((await agent.stopSkillAgent(q,stopOptions)).child_execution_stopped,true);assert.equal((await agent.stopSkillAgent(q,stopOptions)).execution_stopped,false);assert.equal(stopped,1);}}finally{await broker.close();}
},{legacy}));

test('父授权await期间加载workspace变化，真实CLI前同步重核拒绝',async()=>{
 const {runSkillAgent}=await import('../leadgen-skill-agent.mjs');const home=mkdtempSync(join(tmpdir(),'skill-workspace-await-'));let launches=0;
 const root=fileURLToPath(new URL('../',import.meta.url));
 for(const folder of ['.openclaw/commander','openclaw-root/workspaces-root/clawd-work-commander'])for(const name of ['AGENTS.md','skills/workflow-commander/SKILL.md']){const path=join(home,folder,name);mkdirSync(join(path,'..'),{recursive:true});writeFileSync(path,readFileSync(join(root,'commander',name)));}
 const q={protocol:'leadgen-activity-v1',run_id:'workspace_await__a1',binding_id:'fixed-binding',activity_key:'scoring',nonce:'e'.repeat(48),deadline_ms:Date.now()+10000,source_commit:'a'.repeat(40),broker_host:'mmv',broker_request_path:'/private/tmp/fixture/broker-request.json',broker_tool_path:'/private/tmp/fixture/activity-skill-tool.mjs',mode:'repair',method:{name:'fixture',version:'1',text:'fixture'}};
 try{await assert.rejects(()=>runSkillAgent(q,{home,beforeLaunch:async()=>{await Promise.resolve();writeFileSync(join(home,'openclaw-root/workspaces-root/clawd-work-commander/AGENTS.md'),'changed during awaited authority');return true;},execute:async()=>{launches++;return {code:0,stdout:'plain prose',stderr:''};}}),/RPC_SKILL_COMMANDER_WORKSPACE_DRIFT/);assert.equal(launches,0);}finally{rmSync(home,{recursive:true,force:true});}
});

test('fixture默认禁止真实模型IO且PATH隔离，拒绝原始argv先保全再清理',async()=>using(async x=>{const rpc=x.host.createPublicOfficialChildRpc(x.options),result=await rpc({kind:'activity_skill',request:x.q});assert.equal(x.forbiddenCalls(),2,'one agent attempt plus exact-key read-only wait after lost ACK');assert.equal(result.result.execution_stopped,false);assert.match(process.env.PATH,/empty-path$/);}));

test('真实2.1字节包仅public official-child经实际父授权后到达一次Gateway fixture',()=>using(async x=>{
 let effects=0;const rpc=x.host.createPublicOfficialChildRpc({...x.options,agentOptions:{...x.options.agentOptions,execute:async()=>{effects++;throw Error('FIXTURE_GATEWAY_REFUSED');}}});
 const result=await rpc({kind:'activity_skill',request:x.q});assert.equal(effects,2,'one agent attempt plus exact-key read-only wait');assert.equal(result.result.execution_stopped,false);assert.ok(x.reads()>=10,'both fresh parent checks remain');
 const dir=join(x.home,'.openclaw/leadgen-activity-runs',x.agent.skillRunKey(x.q)),receipt=JSON.parse(readFileSync(join(dir,'commander-workspace-compatibility.json')));
 assert.equal(receipt.actual_version,'2.1');assert.equal(receipt.expected_version,'2.2');assert.equal(receipt.not_deployed_version,'2.2');assert.equal(receipt.read_only,true);
 assert.equal(readFileSync(join(x.home,'.openclaw/commander/runtime-manifest.json')).equals(Buffer.from(legacyFixture.runtime_manifest,'base64')),true);
},{legacy:true}));
test('兼容前必须真public live授权，拒绝不预留owner、不建Skill目录、不调Gateway',()=>using(async x=>{
 x.task.status='cancelled';const rpc=x.host.createPublicOfficialChildRpc(x.options);await assert.rejects(()=>rpc({kind:'activity_skill',request:x.q}));assert.ok(x.reads()>0);assert.equal(existsSync(join(x.home,'.openclaw/leadgen-owner-turns')),false);assert.equal(x.forbiddenCalls(),0);assert.equal(existsSync(join(x.home,'.openclaw/leadgen-activity-runs')),false);
},{legacy:true}));
test('缺少可信beforeLaunch不因public旗标获得固定兼容',()=>using(async x=>{
 let effects=0;await assert.rejects(()=>x.agent.runSkillAgent(x.q,{home:x.home,execute:async()=>{effects++;return {code:0,stdout:'',stderr:''};}}),/LAUNCH_UNAUTHORIZED/);assert.equal(existsSync(join(x.home,'.openclaw/leadgen-owner-turns')),false);assert.equal(effects,0);assert.equal(existsSync(join(x.home,'.openclaw/leadgen-activity-runs')),false);
},{legacy:true}));
for(const drift of ['task','bytes'])test('两次fresh授权之间'+drift+'漂移仍在Gateway前拒绝',()=>using(async x=>{
 let passes=0;x.setHook(path=>{if(path.endsWith('/definition')&&++passes===2){if(drift==='task')x.task.status='cancelled';else writeFileSync(join(x.home,'openclaw-root/workspaces-root/clawd-work-commander/skills/workflow-commander/SKILL.md'),'drift');}});
 const rpc=x.host.createPublicOfficialChildRpc(x.options);await assert.rejects(()=>rpc({kind:'activity_skill',request:x.q}));assert.equal(passes,2);assert.equal(x.forbiddenCalls(),0);assert.equal(existsSync(join(x.home,'.openclaw/leadgen-activity-runs')),false);
},{legacy:true}));
test('固定兼容拒绝raw104接手非public显式undefined未知字节单边差AGENTS及自签manifest',()=>using(async x=>{
 const verify=x.agent.verifyCommanderWorkspace,base=join(x.home,'.openclaw/commander'),workspace=join(x.home,'openclaw-root/workspaces-root/clawd-work-commander');
 for(const change of [{mode:'repair'},{workflow_key:'douyin_lead_outreach'},{public_domain:undefined},{primary_host:undefined},{execution_transport:'raw-model-v1'},{execution_transport:undefined},{max_turns:undefined},{transport_generation:0},{continuation_cause:'verification_failed'}])assert.throws(()=>verify({home:x.home,request:{...x.q,...change}}),/RPC_SKILL_COMMANDER_WORKSPACE_DRIFT/);
 const cases=[()=>writeFileSync(join(workspace,'skills/workflow-commander/SKILL.md'),'unknown'),()=>writeFileSync(join(base,'skills/workflow-commander/SKILL.md'),readFileSync(join(x.runtime,'commander/skills/workflow-commander/SKILL.md'))),()=>writeFileSync(join(workspace,'AGENTS.md'),'unknown'),()=>writeFileSync(join(base,'runtime-manifest.json'),'{}'),()=>{const file=join(base,'wf-v2.py');writeFileSync(file,readFileSync(file)+'\n# changed');const m=JSON.parse(readFileSync(join(base,'runtime-manifest.json')));m.files['wf-v2.py']=createHash('sha256').update(readFileSync(file)).digest('hex');m.runtime_snapshot_sha256=digest(m.files);writeFileSync(join(base,'runtime-manifest.json'),JSON.stringify(m));}];
 for(const mutate of cases){legacyWorkspace(x.home);mutate();assert.throws(()=>verify({home:x.home,request:x.q}),/RPC_SKILL_COMMANDER_WORKSPACE_DRIFT/);}
 legacyWorkspace(x.home);writeFileSync(join(base,'.deploying'),'active');assert.throws(()=>verify({home:x.home,request:x.q}),/RPC_SKILL_COMMANDER_DEPLOYING/);assert.equal(x.forbiddenCalls(),0);
},{legacy:true}));

test('static兼容不允许外部binding借public旗标越过父真实准入',()=>using(async x=>{
 x.binding.source_kind='external';const rpc=x.host.createPublicOfficialChildRpc(x.options);await assert.rejects(()=>rpc({kind:'activity_skill',request:x.q}));assert.equal(x.forbiddenCalls(),0);assert.equal(existsSync(join(x.home,'.openclaw/leadgen-owner-turns')),false);
},{legacy:true}));
