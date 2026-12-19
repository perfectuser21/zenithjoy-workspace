// 父进程独占实际ADB进程与账；wrapper只可请求命令，不可提交started/exit证明。
import {spawn} from 'node:child_process';
import {createConnection,createServer} from 'node:net';
import {once} from 'node:events';
import {mkdirSync,readFileSync,realpathSync,statSync,appendFileSync,chmodSync,unlinkSync} from 'node:fs';
import {join,isAbsolute} from 'node:path';
import {randomBytes,createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {epochTransportSerial} from './device-epoch-fence-reference.mjs';
import {adbRequest,createShellV2Decoder} from './adb-shell-v2-protocol.mjs';
const sandbox='/usr/bin/sandbox-exec';
// 精确复用PR2147 ccfcbfb7 wf-v2-processes.py的单叶子边界，绝不套在允许fork的父shell。
const profile='(version 1)(allow default)(deny process-fork)';
const localVersionProfile='(version 1)(allow default)(deny process-fork)(deny network*)';
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function pinnedClient(policy){
 if(!isAbsolute(policy?.adb_bin||'')||!/^[a-f0-9]{64}$/.test(policy?.adb_sha256||''))throw Error('COLLECTION_CLIENT_PIN_REQUIRED');
 const actual=realpathSync(policy.adb_bin),info=statSync(actual);
 if(!info.isFile()||(info.mode&0o022)||policy.adb_realpath&&actual!==policy.adb_realpath||sha(readFileSync(actual))!==policy.adb_sha256)throw Error('COLLECTION_CLIENT_PIN_MISMATCH');
 return actual;
}
async function run(command,args,env,timeoutMs,onStart=()=>{},beforeSpawn=()=>{}){
 return new Promise((resolve,reject)=>{
  beforeSpawn();
  const p=spawn(command,args,{env,stdio:['ignore','pipe','pipe']}),chunks=[[],[]];let bytes=0,tainted=false,force,startError;
  const timer=setTimeout(()=>{tainted=true;p.kill('SIGTERM');force=setTimeout(()=>p.kill('SIGKILL'),200);},Math.max(1,timeoutMs));
  p.once('spawn',()=>{try{onStart(p.pid);}catch(error){startError=error;tainted=true;p.kill('SIGKILL');}});p.once('error',error=>{startError=error;});
  for(const [index,stream] of [p.stdout,p.stderr].entries())stream.on('data',b=>{bytes+=b.length;if(bytes>8*1024*1024){tainted=true;p.kill('SIGKILL');}else chunks[index].push(b);});
  p.once('close',(code,signal)=>{clearTimeout(timer);clearTimeout(force);if(startError){reject(startError);return;}resolve({code,signal,tainted,stdout:Buffer.concat(chunks[0]),stderr:Buffer.concat(chunks[1])});});
 });
}
// A transport ID identifies a device only within the server that assigned it.
async function runUsbShell({port,transportId,command,deadlineMs,admit,start}){
 const failure=()=>Error('COLLECTION_USB_SHELL_CONNECTION');
 const socket=createConnection({host:'127.0.0.1',port:Number(port)});
 const closed=once(socket,'close').catch(()=>{});
 const chunks=socket[Symbol.asyncIterator]();
 let buffer=Buffer.alloc(0);
 const timer=setTimeout(()=>socket.destroy(failure()),Math.max(1,deadlineMs-Date.now()));
 async function expectOkay(){
  while(buffer.length<4){
   const {done,value}=await chunks.next();
   if(done)throw failure();
   buffer=Buffer.concat([buffer,value]);
  }
  if(buffer.subarray(0,4).toString()!=='OKAY')throw failure();
  buffer=buffer.subarray(4);
 }
 try{
  await once(socket,'connect');
  start(process.pid);
  if(socket.destroyed||socket.readableEnded||Date.now()>=deadlineMs)throw failure();
  socket.write(adbRequest('host:transport-id:'+transportId));
  await expectOkay();
  const leaseExpiresAt=await admit();
  // A restarted server cannot take over this socket.
  if(socket.destroyed||socket.readableEnded||Date.now()>=deadlineMs)throw failure();
  if(!Number.isSafeInteger(leaseExpiresAt)||Date.now()>=leaseExpiresAt)throw Error('COLLECTION_LEAF_USB_LEASE_EXPIRED');
  socket.write(adbRequest('shell,v2,raw:'+command));
  await expectOkay();
  const decoder=createShellV2Decoder();
  decoder.push(buffer);
  for(let next=await chunks.next();!next.done;next=await chunks.next())decoder.push(next.value);
  const {exit_code:code,stdout,stderr}=decoder.finish();
  return {code,signal:null,tainted:false,stdout,stderr};
 }finally{
  clearTimeout(timer);
  socket.destroy();
  await closed;
 }
}

function usbShellCommand(argv){
 if(argv[6]!=='shell')return undefined;
 const [tool,action,...args]=argv.slice(7);
 const tap=tool==='input'&&action==='tap';
 const ime=tool==='ime'&&['enable','set'].includes(action);
 const launch=tool==='am'&&action==='start';
 const text=tool==='am'&&action==='broadcast'&&args[0]==='-a'&&['ADB_CLEAR_TEXT','ADB_INPUT_B64'].includes(args[1]);
 if(!tap&&!ime&&!launch&&!text)return undefined;
 if((tap&&(args.length!==2||!args.every(value=>/^(?:0|[1-9]\d{0,5})$/.test(value))))||
    (ime&&(args.length!==1||!/^[-\w.$]+\/[-\w.$]+$/.test(args[0])))||
    args.some(value=>/[^\x20-\x7e]/.test(value)))throw Error('COLLECTION_LEAF_COMMAND_REFUSED');
 // Preserve argv boundaries for URLs, component names and text payloads.
 return [tool,action,...args].map(value=>/^[-\w./:=+]+$/.test(value)?value:"'"+value.replaceAll("'","'\\''")+"'").join(' ');
}

const prelaunchExpired=new WeakSet();
export const isPrelaunchExpired=error=>prelaunchExpired.has(error);
export async function startCollectionLeafProducer({directory,policy,serial,deadlineMs,admissionDeadlineMs,env=process.env,assertAdmission,beginLocalVersion,parentEpochAdmission=false,parentUsbAdmission=false}){
 const fenced=policy?.schema_version===2;
 if(fenced&&typeof assertAdmission!=='function')throw Error('COLLECTION_FENCED_ADMISSION_REQUIRED');
 if(parentEpochAdmission&&!fenced)throw Error('COLLECTION_PARENT_EPOCH_REQUIRES_FENCE');
 if(parentUsbAdmission&&(policy?.schema_version!==1||policy.transport!=='usb'||typeof assertAdmission!=='function'))
  throw Error('COLLECTION_PARENT_USB_REQUIRES_ADMISSION');
 const usbIdentity=proof=>{
  if(proof?.protocol!=='standalone-usb-admission/v1'||proof.authorized!==true||proof.serial!==serial||
    proof.endpoint!==policy.endpoint||!/^[1-9]\d*$/.test(proof.transport_id||'')||
    !/^[-0-9.]+$/.test(proof.usb_path||'')||!/^[a-f0-9]{64}$/.test(proof.daemon_sha256||'')||
    typeof proof.lease_version!=='string'||!/^[1-9]\d{0,9}$/.test(proof.lease_version))
   throw Error('COLLECTION_LEAF_USB_IDENTITY');
  return JSON.stringify([proof.transport_id,proof.usb_path,proof.daemon_sha256,proof.lease_version]);
 };
 const epochIdentity=proof=>{
  if(proof?.protocol!=='device-epoch-fence-admission/v1'||proof.authorized!==true||proof.serial!==serial||proof.endpoint!==policy.endpoint||proof.instance_id!==policy.instance_id)throw Error('COLLECTION_LEAF_DEVICE_IDENTITY');
  return JSON.stringify([proof.epoch_id,proof.task_id,proof.run_id,proof.source_commit,proof.adb_serial]);
 };
 const launchActive=()=>{if(admissionDeadlineMs!==undefined&&(!Number.isSafeInteger(admissionDeadlineMs)||admissionDeadlineMs>deadlineMs||Date.now()>=admissionDeadlineMs))throw Error('COLLECTION_LEAF_ADMISSION_DEADLINE');};
 launchActive();
 const binary=pinnedClient(policy);
 if(process.platform!=='darwin')throw Error('COLLECTION_NOFORK_UNSUPPORTED');
 if(!/^[A-Za-z0-9_.:-]{1,200}$/.test(serial||'')||!Number.isSafeInteger(deadlineMs))throw Error('COLLECTION_LEAF_SCOPE_INVALID');
 if(deadlineMs<=Date.now()){const error=Error('COLLECTION_LEAF_DEADLINE_BEFORE_LAUNCH');prelaunchExpired.add(error);throw error;}
 const endpoint=policy.endpoint?.match(/^tcp:127\.0\.0\.1:([0-9]{1,5})$/);
 if(!endpoint||Number(endpoint[1])<1||Number(endpoint[1])>65535)throw Error('COLLECTION_LEAF_ROUTE_INVALID');
 const clean=fenced?Object.fromEntries(Object.entries(env).filter(([key])=>['HOME','PATH','LANG','TMPDIR','TZ'].includes(key)||/^LC_[A-Z_]+$/.test(key))):{...env};for(const key of Object.keys(clean))if(/^(?:DYLD_|LD_|PYTHON|NODE_OPTIONS$|NODE_PATH$)/.test(key))delete clean[key];
 // 每个producer实证内核拒绝fork；仅检查sandbox-exec文件存在不足以签发。
 const positive=await run(sandbox,['-p',profile,'/usr/bin/true'],clean,2000,()=>{},launchActive);
 const negative=await run(sandbox,['-p',profile,'/bin/sh','-c','/usr/bin/true & wait'],clean,2000,()=>{},launchActive);
 if(positive.code!==0||positive.tainted||negative.code===0||negative.tainted||!/fork: (?:Operation not permitted|Resource temporarily unavailable)/.test(negative.stderr.toString()))throw Error('COLLECTION_NOFORK_BOUNDARY_UNVERIFIED');
 mkdirSync(directory,{recursive:true,mode:0o700});
 const socket=join(tmpdir(),'cl-'+randomBytes(12).toString('hex')+'.sock'),nonce=randomBytes(24).toString('hex');
 const ledger=join(directory,'collection-leaves-'+randomBytes(8).toString('hex')+'.jsonl');
 const leaves=[],clients=new Set(),finishedClients=new WeakSet();let active=0,sealed=false,tainted=false,returnUnknown=false,draining,epochFenceLost=false;
 const append=entry=>appendFileSync(ledger,JSON.stringify(entry)+'\n',{mode:0o600});
 const dispatch=async request=>{
  if(returnUnknown)throw Error('COLLECTION_LEAF_RETURN_UNKNOWN');
  if(epochFenceLost)throw Object.assign(Error('EPOCH_ADMISSION_LOST'),{epochFenceLost:true});
  if(sealed||Date.now()>=deadlineMs||active)throw Error('COLLECTION_LEAF_CLOSED_OR_BUSY');
  if(!request||Object.keys(request).sort().join(',')!=='argv,nonce'||request.nonce!==nonce||!Array.isArray(request.argv)||request.argv.some(x=>typeof x!=='string'||x.length>12000||x.includes('\0')))throw Error('COLLECTION_LEAF_REQUEST_INVALID');
  const argv=request.argv,version=argv.length===1&&argv[0]==='version';
  if(!version&&(argv.length<7||JSON.stringify(argv.slice(0,6))!==JSON.stringify(['-H','127.0.0.1','-P',endpoint[1],'-s',serial])||!['get-state','shell','exec-out','pull'].includes(argv[6])))throw Error('COLLECTION_LEAF_COMMAND_REFUSED');
  if(pinnedClient(policy)!==binary)throw Error('COLLECTION_CLIENT_PIN_MISMATCH');
  const usbCommand=parentUsbAdmission?usbShellCommand(argv):undefined;
  active++;
  let entry;
  try{
   const localVersion=fenced&&version&&beginLocalVersion?beginLocalVersion():null;
   const assertActive=()=>{
    launchActive();
    if(sealed||Date.now()>=deadlineMs||localVersion&&Date.now()>=localVersion.deadlineMs)throw Error('COLLECTION_LEAF_CLOSED_OR_BUSY');
   };
   if(localVersion)localVersion.assertActive();
   const proof=!localVersion&&typeof assertAdmission==='function'?await assertAdmission():undefined;
   const admittedEpoch=parentEpochAdmission&&!version?epochIdentity(proof):undefined;
   const admittedUsb=parentUsbAdmission&&!version?usbIdentity(proof):undefined;
   let transportArgv=argv;
   if(admittedUsb!==undefined)transportArgv=[...argv.slice(0,4),'-t',proof.transport_id,...argv.slice(6)];
   if(fenced&&!version&&proof?.adb_serial!==undefined){
    if(proof.authorized!==true||proof.serial!==serial||proof.endpoint!==policy.endpoint)throw Error('COLLECTION_LEAF_DEVICE_IDENTITY');
    const transport=epochTransportSerial({serial,adb_serial:proof.adb_serial});
    transportArgv=[...argv.slice(0,5),transport,...argv.slice(6)];
   }
   if(sealed||Date.now()>=deadlineMs)throw Error('COLLECTION_LEAF_CLOSED_OR_BUSY');
   if(pinnedClient(policy)!==binary)throw Error('COLLECTION_CLIENT_PIN_MISMATCH');
   entry={sequence:leaves.length+1,argv_sha256:sha(JSON.stringify(transportArgv)),intent_at:Date.now(),boundary:usbCommand?'xian-usb-pinned-adb-socket-v1':'darwin-sandbox-deny-process-fork-v1'};leaves.push(entry);
   append({...entry,phase:'intent'});
   const sandboxProfile=localVersion?localVersionProfile:profile;
   const childEnv=localVersion?{}:{...clean,ADB_SERVER_SOCKET:policy.endpoint};
   const processDeadline=localVersion?Math.min(deadlineMs,localVersion.deadlineMs):deadlineMs;
   const start=pid=>{entry.pid=pid;entry.started_at=Date.now();append({...entry,phase:'started'});};
   const result=usbCommand
    ?await runUsbShell({port:endpoint[1],transportId:proof.transport_id,command:usbCommand,deadlineMs:processDeadline,start,
      async admit(){
       const beforeWrite=await assertAdmission();
       assertActive();
       if(usbIdentity(beforeWrite)!==admittedUsb)throw Error('COLLECTION_LEAF_USB_IDENTITY');
       return beforeWrite.lease_expires_at_ms;
      }})
    :await run(sandbox,['-p',sandboxProfile,binary,...transportArgv],childEnv,processDeadline-Date.now(),start,assertActive);
   entry.ended_at=Date.now();entry.code=result.code;entry.signal=result.signal;entry.tainted=result.tainted;
   // This is a lifecycle proof from our nofork child close, not business success.
   const dumpCrashReturned=result.code===137&&result.signal===null&&!result.tainted&&result.stderr.length===0
    &&/^[A-Za-z0-9_-]{1,80}$/.test(env.P||'')
    &&argv.length===11&&argv[6]==='shell'&&argv[7]==='uiautomator'&&argv[8]==='dump'&&argv[9]==='--compressed'
    &&argv[10]===`/sdcard/douyin-leadgen-ui-${env.P}.xml`;
   entry.dump_crash_returned=dumpCrashReturned;
   entry.request_returned=(dumpCrashReturned||[0,1].includes(result.code))&&!result.signal&&!result.tainted&&!/fork_denied=|fork(?:\(\))?: (?:Operation not permitted|Resource temporarily unavailable)/.test(result.stderr.toString());
   if(!entry.request_returned){
    returnUnknown=true;
    // Private forensic metadata only: never persist native stderr or raw argv.
    entry.command_family=version?'version':argv[6];
    entry.stderr_bytes=result.stderr.length;
    entry.stderr_sha256=sha(result.stderr);
   }
   append({...entry,phase:'exit'});
   if(result.code!==0||result.signal||result.tainted)tainted=true;
   if(localVersion){
    localVersion.assertActive();
    if(pinnedClient(policy)!==binary)throw Error('COLLECTION_CLIENT_PIN_MISMATCH');
   }else if(typeof assertAdmission==='function'){
    try{
     const after=await assertAdmission();
     if(admittedEpoch!==undefined&&epochIdentity(after)!==admittedEpoch)throw Error('COLLECTION_LEAF_DEVICE_IDENTITY');
     if(admittedUsb!==undefined&&usbIdentity(after)!==admittedUsb)throw Error('COLLECTION_LEAF_USB_IDENTITY');
    }catch(error){
     if(version)throw error;
     // 退出证据已写入。复查失败会撤销后续执行能力，同时保留已收到的原生命令回执。
     throw Object.assign(new Error(error instanceof Error?error.message:String(error),{cause:error}),{epochFenceLost:true});
    }
   }
   return {ok:true,code:result.code??124,stdout:result.stdout.toString('base64'),stderr:result.stderr.toString('base64')};
  }catch(error){tainted=true;if(error.epochFenceLost){epochFenceLost=true;try{append({...entry,phase:'epoch_fence_lost',new_leaf_returned:entry?.request_returned===true});}catch{}}else{returnUnknown=true;try{append({...entry,phase:'unknown'});}catch{}}throw error;}finally{active--;}
 };
 const server=createServer({allowHalfOpen:true},client=>{
  clients.add(client);client.once('close',()=>{clients.delete(client);if(!finishedClients.has(client)){tainted=true;returnUnknown=true;}});client.on('error',()=>{});let bytes='';
  client.setTimeout(Math.max(1,deadlineMs-Date.now()),()=>{tainted=true;returnUnknown=true;client.destroy();});
  client.on('data',b=>{bytes+=b;if(bytes.length>32000){tainted=true;returnUnknown=true;client.destroy();}});
  client.on('end',async()=>{try{const response=await dispatch(JSON.parse(bytes));finishedClients.add(client);client.end(JSON.stringify(response)+'\n');}catch(error){tainted=true;if(error.epochFenceLost)epochFenceLost=true;else returnUnknown=true;finishedClients.add(client);client.end(JSON.stringify({ok:false,error:String(error.message)})+'\n');}});
 });
 await new Promise((yes,no)=>{server.once('error',no);server.listen(socket,yes);});chmodSync(socket,0o600);
 const drain=()=>draining??=(async()=>{
  sealed=true;
  for(const client of clients){if(!finishedClients.has(client)){tainted=true;returnUnknown=true;}client.destroy();}
  await new Promise(r=>server.close(r));
  while(active&&Date.now()<deadlineMs+3000)await sleep(10);
  try{unlinkSync(socket);}catch(error){if(error.code!=='ENOENT')throw error;}
  if(active){tainted=true;returnUnknown=true;throw Error('COLLECTION_LEAF_DRAIN_UNVERIFIED');}
 })();
 const returned=()=>sealed&&!returnUnknown&&active===0&&leaves.every(x=>x.started_at&&x.ended_at&&x.request_returned===true);
 const snapshot=()=>({complete:sealed&&!tainted&&active===0&&leaves.length>0&&leaves.every(x=>x.started_at&&x.ended_at&&x.code===0&&!x.signal&&!x.tainted),empty_complete:sealed&&!tainted&&active===0&&leaves.length===0,requests_returned:returned()&&leaves.length>0,empty_requests_returned:returned()&&leaves.length===0,...(fenced?{epoch_fence_lost:epochFenceLost}:{}),leaves:structuredClone(leaves),ledger});
 return {env:{WFR_COLLECTION_LEAF_SOCKET:socket,WFR_COLLECTION_LEAF_NONCE:nonce,WFR_COLLECTION_LEAF_DEADLINE_MS:String(admissionDeadlineMs??deadlineMs),...(parentEpochAdmission?{WFR_COLLECTION_PARENT_EPOCH:'1'}:{})},isReturnUnknown:()=>returnUnknown,
  seal:async()=>{await drain();return snapshot();},close:drain,snapshot};
}
