import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {execInput,createRpc,RPC_FILES} from '../leadgen-client.mjs';
import {spawnSync} from 'node:child_process';
import * as client from '../leadgen-client.mjs';

const frozen={deployment:{source_commit:'a'.repeat(40)},files:Object.fromEntries(RPC_FILES.map(path=>['runtime/'+path,'b'.repeat(64)]))};
test('受控原生超时留下可独立读回的同一次操作身份和终态', {skip:process.platform==='win32'}, async()=>{
 const dir=mkdtempSync(join(tmpdir(),'native-operation-red-'));
 const operationId='op-'+Date.now();
 const pids=join(dir,'pids.json'),heartbeat=join(dir,'heartbeat');
 const childCode=`const fs=require('fs');process.on('SIGTERM',()=>{});setInterval(()=>fs.appendFileSync(${JSON.stringify(heartbeat)},'.'),20);setTimeout(()=>process.exit(0),6000)`;
 const code=`const fs=require('fs'),{spawn}=require('child_process');process.on('SIGTERM',()=>{});const child=spawn(process.execPath,['-e',${JSON.stringify(childCode)}],{stdio:'inherit'});fs.writeFileSync(${JSON.stringify(pids)},JSON.stringify({parent:process.pid,child:child.pid}));setInterval(()=>{},1000);setTimeout(()=>process.exit(0),6000)`;
 try {
  await assert.rejects(execInput(process.execPath,['-e',code],{timeoutMs:500,receipt:{runDir:dir,operationId,runId:'fixture-run',taskId:'fixture-task',profile:'fixture-profile',serial:'fixture-serial',sourceCommit:'a'.repeat(40),owner:'fixture-owner',activity:'collect_videos'}}),/EXECUTION_DEADLINE/);
  const receipt=JSON.parse(readFileSync(join(dir,'native-operations',operationId+'.json'),'utf8'));
  assert.equal(receipt.operation_id,operationId);
  assert.equal(receipt.run_id,'fixture-run');
  assert.ok(Number.isSafeInteger(receipt.pid));
  assert.ok(receipt.start_identity);
  assert.equal(receipt.execution_stopped,false);
  assert.equal(receipt.process_coverage,'observed_only');
  assert.equal(receipt.wait_signal,'SIGKILL');
  assert.ok(Array.isArray(receipt.processes)&&receipt.processes.length>=2);
  assert.ok(receipt.processes.every(p=>p.termination?.confirmed===true));
 } finally {
  // 只清理本 fixture 的、命令行仍含本临时目录的进程。
  try {for(const pid of Object.values(JSON.parse(readFileSync(pids,'utf8')))) {
   const ps=spawnSync('/bin/ps',['-ww','-p',String(pid),'-o','command='],{encoding:'utf8'});
   if(ps.status===0&&ps.stdout.includes(dir))try{process.kill(pid,'SIGKILL');}catch{}
  }}catch{}
  rmSync(dir,{recursive:true,force:true});
 }
});
test('真实26.511秒建连加短链解析可在有限预算完成，未核来源或假ID仍拒绝',async()=>{
 const actual={resolved_url:'https://www.douyin.com/video/7691237147096960271',content_id:'7691237147096960271',content_type:'video'};
 // 传输夹具按已观测耗时执行时限合同；不联网、不冒真实取链成功。
 const calls=[];const execute=async(_c,_a,o)=>{
  const wire=JSON.parse(o.input);calls.push({wire,timeout:o.timeoutMs});
  assert.equal(wire.kind,'resolve_share_link');assert.deepEqual(wire.source.files.map(x=>x.path),RPC_FILES);
  if(o.timeoutMs<26511)throw Error('EXECUTION_DEADLINE');
  assert.ok(o.timeoutMs<=60000,'不能无限等待或扩大总体预算');
  return {code:0,stdout:JSON.stringify({ok:true,result:actual}),stderr:''};
 };
 assert.equal(await client.resolveShareViaFrozenPeer({frozen,url:'https://v.douyin.com/MHIr0PxToCo/',execute}),actual.resolved_url);
 await assert.rejects(client.resolveShareViaFrozenPeer({frozen,url:'https://v.douyin.com/MHIr0PxToCo/',execute,timeoutMs:20000}),/EXECUTION_DEADLINE/);
 await assert.rejects(client.resolveShareViaFrozenPeer({frozen:{deployment:frozen.deployment,files:{}},url:'https://v.douyin.com/MHIr0PxToCo/',execute}),/缺远端依赖/);
 await assert.rejects(client.resolveShareViaFrozenPeer({frozen,url:'https://v.douyin.com/MHIr0PxToCo/',execute:async()=>({code:0,stdout:JSON.stringify({ok:true,result:{...actual,content_id:'7691237147096960999'}}),stderr:''})}),/解析回执身份无效/);
});
test('Commander丢失SSH回执时保持停止未知且不再次发起原操作',async()=>{
 const calls=[];const rpc=createRpc({frozen,execute:async(_cmd,_args,opts)=>{
  calls.push(JSON.parse(opts.input).kind);return calls.length===1?{code:255,stdout:'',stderr:'transport closed'}:{code:1,stdout:JSON.stringify({ok:false,error:'RPC_OPERATION_FAILED'}),stderr:''};
 }});
 await assert.rejects(rpc({kind:'commander',receipt:{workflow_key:'douyin_video_discovery'}},{timeoutMs:1000}),error=>{
  assert.match(error.message,/RPC_OPERATION_FAILED/);
  assert.equal(error.executionStopped,false);
  assert.equal(error.receiptMissing,true);
  return true;
 });
 assert.deepEqual(calls,['commander','commander_readback']);
});
test('Commander只读读回自身再断线也保留终止未知，不重发原操作',async()=>{
 const kinds=[];const rpc=createRpc({frozen,execute:async(_cmd,_args,opts)=>{kinds.push(JSON.parse(opts.input).kind);return {code:255,stdout:'',stderr:'Connection closed'};}});
 await assert.rejects(rpc({kind:'commander',receipt:{workflow_key:'douyin_video_discovery'}},{timeoutMs:1000}),error=>{
  assert.equal(error.executionStopped,false);assert.equal(error.receiptMissing,true);return true;
 });
 assert.deepEqual(kinds,['commander','commander_readback']);
});
test('Commander读回缺模型原始证明时仍是终止未知',async()=>{
 const rpc=createRpc({frozen,execute:async(_cmd,_args,opts)=>JSON.parse(opts.input).kind==='commander'
  ?{code:255,stdout:'',stderr:''}
  :{code:0,stdout:JSON.stringify({ok:true,decision:{action:'continue',reason:'伪回执'}}),stderr:''}});
 await assert.rejects(rpc({kind:'commander',receipt:{workflow_key:'douyin_video_discovery'}},{timeoutMs:1000}),error=>{
  assert.match(error.message,/COMMANDER_RETURNED_READBACK_INVALID/);
  assert.equal(error.executionStopped,false);assert.equal(error.receiptMissing,true);return true;
 });
});
test('RPC 固定停止未知错误即使伪报已停也不能放行',async()=>{
 const rpc=createRpc({frozen,execute:async()=>({code:1,stdout:JSON.stringify({ok:false,error:'RPC_EXECUTION_STOP_UNKNOWN',execution_stopped:true}),stderr:''})});
 await assert.rejects(rpc({kind:'commander',receipt:{}},{timeoutMs:1000}),error=>{assert.equal(error.executionStopped,false);return true;});
});
test('队列写入和版本校验失败不得自动重跑',async()=>{
 for(const kind of ['queue','commander']){
  let calls=0;const rpc=createRpc({frozen,execute:async()=>{calls++;return kind==='queue'?{code:255,stdout:'',stderr:''}:{code:1,stdout:JSON.stringify({ok:false,error:'RPC_SOURCE_BYTES_MISMATCH'}),stderr:''};}});
  await assert.rejects(rpc({kind},{timeoutMs:1000}));assert.equal(calls,1);
 }
});

// 实际启动两层进程；模拟会忽略SIGTERM的设备脚本，不能靠mock声称子进程已停止。
for(const failure of ['deadline','output_limit']){
 test(`执行${failure}后等待自有父子进程退出，返回后不得继续操作`,{skip:process.platform==='win32'},async()=>{
  const dir=mkdtempSync(join(tmpdir(),'leadgen-owned-process-'));
  const ids=join(dir,'pids.json'),heartbeat=join(dir,'heartbeat');
  const childCode=`const fs=require('fs');process.on('SIGTERM',()=>{});setInterval(()=>fs.appendFileSync(${JSON.stringify(heartbeat)},'.'),30);${failure==='output_limit'?"setTimeout(()=>process.stdout.write('x'.repeat(9*1024*1024)),150);":''}`;
  const code=`const fs=require('fs'),{spawn}=require('child_process');process.on('SIGTERM',()=>{});const child=spawn(process.execPath,['-e',${JSON.stringify(childCode)}],{stdio:'inherit'});fs.writeFileSync(${JSON.stringify(ids)},JSON.stringify({parent:process.pid,child:child.pid}));setInterval(()=>{},1000);`;
  try{
   await assert.rejects(execInput(process.execPath,['-e',code],{timeoutMs:failure==='deadline'?600:4000}),failure==='deadline'?/EXECUTION_DEADLINE/:/EXECUTION_OUTPUT_LIMIT/);
   const before=readFileSync(heartbeat,'utf8').length;
   await delay(180);
   assert.equal(readFileSync(heartbeat,'utf8').length,before,'返回失败后仍有旧设备子进程继续动作');
  }finally{
   // 红灯实现会遗留测试进程；仅清理此测试记录的PID，不触碰其他进程。
   try{const pids=JSON.parse(readFileSync(ids,'utf8'));for(const pid of [pids.child,pids.parent])try{process.kill(pid,'SIGKILL');}catch{}}catch{}
   rmSync(dir,{recursive:true,force:true});
  }
 });
}

test('正常执行保留stdout/stderr与真实退出码',async()=>{
 const result=await execInput(process.execPath,['-e',"process.stdout.write('real-output');process.stderr.write('real-error');process.exitCode=7;"],{timeoutMs:3000});
 assert.deepEqual(result,{code:7,stdout:'real-output',stderr:'real-error'});
});

const discovery={kind:'queue',request:{op:'discover',line:'jinuo',run:'receipt-test',video:{videoId:'7617105883093603314',videoUrl:'https://v.douyin.com/yjrYaiSbMcg/'}}};
const receipt=result=>({code:0,stdout:JSON.stringify({ok:true,result}),stderr:''});
test('101 discover 的单次慢 SSH 可用本 Activity 预算取得原写入回执',async()=>{
 const calls=[];const rpc=createRpc({frozen,execute:async(_c,_a,o)=>{
  const op=JSON.parse(o.input).request.op;calls.push({op,timeoutMs:o.timeoutMs});
  if(o.timeoutMs<65000)throw Error('EXECUTION_DEADLINE');
  return receipt({status:'pending',inserted:true});
 }});
 const out=await rpc(discovery,{timeoutMs:240000});
 assert.equal(out.result.inserted,true);assert.deepEqual(calls.map(c=>c.op),['discover']);
 assert.ok(calls[0].timeoutMs>=65000&&calls[0].timeoutMs<=240000);
});
test('101 discover 原回执丢失后慢只读回查归还同一写入，回查失败绝不重写',async()=>{
 for(const readbackFails of [false,true]){
  const calls=[];const rpc=createRpc({frozen,execute:async(_c,_a,o)=>{
   const op=JSON.parse(o.input).request.op;calls.push({op,timeoutMs:o.timeoutMs});
   if(calls.length===1||readbackFails||o.timeoutMs<65000)throw Error('EXECUTION_DEADLINE');
   return receipt({status:'pending',inserted:false,recovered:true});
  }});
  if(readbackFails)await assert.rejects(rpc(discovery,{timeoutMs:240000}),error=>error.receiptMissing===true);
  else assert.equal((await rpc(discovery,{timeoutMs:240000})).result.recovered,true);
  assert.deepEqual(calls.map(c=>c.op),['discover','discover_readback']);
  assert.ok(calls.every(c=>c.timeoutMs>=65000),'两次尝试均需容纳已观测的慢 SSH');
 }
});
test('发现写入丢回执先精确读回已提交行，不重复写入',async()=>{
 const calls=[];const rpc=createRpc({frozen,execute:async(_c,_a,o)=>{const b=JSON.parse(o.input);calls.push(b);return calls.length===1?{code:255,stdout:'',stderr:'secret transport diagnostic'}:receipt({status:'pending',inserted:false,recovered:true});}});
 const out=await rpc(discovery,{timeoutMs:1000});assert.equal(out.result.recovered,true);assert.deepEqual(calls.map(b=>b.request.op),['discover','discover_readback']);assert.deepEqual(calls[1].request.video,discovery.request.video);assert.deepEqual(calls[1].source,calls[0].source);
});
test('发现未提交且读回确实缺行才补写一次，同一输入同一总截止时间',async()=>{
 const calls=[];const rpc=createRpc({frozen,execute:async(_c,_a,o)=>{calls.push({b:JSON.parse(o.input),timeout:o.timeoutMs});return calls.length===1?{code:255,stdout:'',stderr:''}:receipt(calls.length===2?null:{status:'pending',inserted:true});}});
 const out=await rpc(discovery,{timeoutMs:1000});assert.equal(out.result.inserted,true);assert.deepEqual(calls.map(c=>c.b.request.op),['discover','discover_readback','discover']);assert.deepEqual(calls[2].b,calls[0].b);assert.ok(calls[2].timeout<=calls[0].timeout);
});
test('读回自身断网必须失败，不盲补写；补写再次丢失也只做一次',async()=>{
 for(const readbackFails of [true,false]){
  const calls=[];const rpc=createRpc({frozen,execute:async(_c,_a,o)=>{calls.push(JSON.parse(o.input).request.op);return calls.length===2&&!readbackFails?receipt(null):{code:255,stdout:'',stderr:''};}});
  await assert.rejects(rpc(discovery,{timeoutMs:1000}));assert.deepEqual(calls,readbackFails?['discover','discover_readback']:['discover','discover_readback','discover']);
 }
});
test('明确的源校验或数据库错误以及其他写操作不进入发现恢复',async()=>{
 for(const error of ['RPC_SOURCE_BYTES_MISMATCH','RPC_OPERATION_FAILED']){
  let calls=0;const rpc=createRpc({frozen,execute:async()=>{calls++;return {code:1,stdout:JSON.stringify({ok:false,error}),stderr:''};}});
  await assert.rejects(rpc(discovery,{timeoutMs:1000}),new RegExp(error));assert.equal(calls,1);
 }
});

test('单次SSH超时已关闭进程后可读回，但总预算用尽不再发请求',async()=>{
 for(const exhausted of [false,true]){
  let calls=0;const rpc=createRpc({frozen,execute:async()=>{calls++;if(calls===1){if(exhausted)await delay(280);throw Error('EXECUTION_DEADLINE');}return receipt({status:'pending',inserted:false,recovered:true});}});
  if(exhausted){await assert.rejects(rpc(discovery,{timeoutMs:250}),/EXECUTION_DEADLINE/);assert.equal(calls,1);}
  else {const r=await rpc(discovery,{timeoutMs:1000});assert.equal(r.result.recovered,true);assert.equal(calls,2);}
 }
});


test('缺RPC回执保留固定诊断而不泄漏远端stdout、stderr或任务输入',async()=>{
 const cases=[
  {code:255,stdout:'',stderr:'Connection reset by peer secret-remote-token',transport:'connection_closed'},
  {code:255,stdout:'',stderr:'Permission denied (publickey). secret-remote-token',transport:'authentication'},
  {code:255,stdout:'',stderr:'Connection timed out secret-remote-token',transport:'timeout'},
  {code:0,stdout:'secret-remote-token',stderr:'secret-remote-token',transport:'invalid_receipt'},
  {code:0,stdout:'',stderr:'secret-remote-token',transport:'empty_stdout'},
 ];
 for(const row of cases){
  let calls=0;const rpc=createRpc({frozen,execute:async()=>{calls++;return row;}});
  await assert.rejects(rpc({kind:'outreach_policy',private_input:'private-task-content'},{timeoutMs:1000}),error=>{
   assert.equal(error.receiptMissing,true);assert.match(error.message,/远端没有合法回执/);
   assert.ok(error.message.includes('kind=outreach_policy'));assert.ok(error.message.includes('exit='+row.code));
   assert.ok(error.message.includes('stdout_bytes='+Buffer.byteLength(row.stdout)));
   assert.ok(error.message.includes('transport='+row.transport));
   assert.ok(!error.message.includes('secret-remote-token')&&!error.message.includes('private-task-content'));
   return true;
  });assert.equal(calls,1,'诊断不能引入重发或重试');
 }
});


test('未spawn证明只认同次原生调用，不认错误属性或序列化消息',async()=>{
 assert.equal(typeof client.executionDidNotStart,'function');
 for(const error of [null,{},Error('EXECUTION_START_FAILED'),Object.assign(Error('missing'),{code:'ENOENT',execution_started:false})]){assert.equal(client.executionDidNotStart(error),false);assert.equal(client.executionDidNotStart(error,'openclaw',[]),false);}
 const args=[];let error;try{await execInput('/nonexistent/unified-commander-native-start-fixture',args,{timeoutMs:1000});}catch(e){error=e;}
 assert.ok(error);assert.equal(client.executionDidNotStart(error,'/nonexistent/unified-commander-native-start-fixture',args),true);assert.equal(client.executionDidNotStart(error,'openclaw',args),false);assert.equal(client.executionDidNotStart(error,'/nonexistent/unified-commander-native-start-fixture',[]),false);assert.equal(client.executionDidNotStart(JSON.parse(JSON.stringify(error)),'/nonexistent/unified-commander-native-start-fixture',args),false);
});

test('旧 M4 订单 RPC 不得加载 Brain 凭据或发出本地及远端请求',()=>{
 let calls=0;
 for(const local of [true,false]){
  assert.throws(()=>createRpc({frozen,local,managedOutreach:true,execute:()=>{calls++}}),/RPC_OUTREACH_RELAY_SCOPE/);
 }
 assert.equal(calls,0);
});

test('获客 RPC 生产按冻结协议选目录，候选固定提交，均不再加载旧依赖',async()=>{
 const sha=frozen.deployment.source_commit;
 const {frozenHelpers,V1,V2}=await import('../deployment-protocol.mjs');
 for(const protocol of [V1,V2])for(const environment of ['production','staging:'+sha]){
  let command;
  const rpc=createRpc({frozen:{...frozen,files:{...frozen.files,...Object.fromEntries(Object.entries(frozenHelpers).map(([k,v])=>['runtime/'+k,v]))},deployment:{...frozen.deployment,environment,protocol}},execute:async(cmd,args)=>{
   assert.equal(cmd,'ssh');command=args.at(-1);return receipt({status:'pending',inserted:true});
  }});
  await rpc(discovery,{timeoutMs:1000});
  const root=environment==='production'?'leadgen-scripts':'phone-candidates/'+sha+'/runtime';
  if(protocol===V1&&environment==='production')assert.ok(command.endsWith('cd ~/.openclaw/leadgen-scripts && node leadgen-rpc.mjs'));
  else {
   assert.ok(command.endsWith('cd ~/.local/share/zenithjoy/'+root+' && node leadgen-rpc.mjs'));
   assert.doesNotMatch(command,/openclaw/i);
  }
  assert.match(command,/unset NODE_PATH/);
  assert.doesNotMatch(command,/brain\.env/);
 }
});
