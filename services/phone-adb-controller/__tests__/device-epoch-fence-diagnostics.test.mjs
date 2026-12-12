import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:net';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,realpathSync,writeFileSync} from 'node:fs';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
const load=()=>import('../device-epoch-fence-diagnostics.mjs');
const frame=(id,data)=>{const b=Buffer.alloc(5);b[0]=id;b.writeUInt32LE(data.length,1);return Buffer.concat([b,data]);};
async function fixture(mode='ok'){
 const services=[],server=createServer(s=>{let buffer=Buffer.alloc(0),phase=0;s.on('error',()=>{});s.on('data',b=>{buffer=Buffer.concat([buffer,b]);while(buffer.length>=4){
  if(phase===2){buffer=Buffer.alloc(0);return;}
  const n=parseInt(buffer.subarray(0,4).toString(),16);if(!Number.isInteger(n)||buffer.length<4+n)return;
  const service=buffer.subarray(4,4+n).toString();buffer=buffer.subarray(4+n);services.push(service);
  if(service.endsWith(':features')){s.end('OKAY0008shell_v2');return;}
  if(phase===0){phase=1;s.write('OKAY');continue;}
  phase=2;const wire=Buffer.concat([Buffer.from('OKAY'),frame(1,Buffer.from('31\n')),...(mode==='missing-exit'?[]:[frame(3,Buffer.from([0]))]),...(mode==='trailing'?[Buffer.from('x')]:[])]);s.end(wire);
 }});});await new Promise(r=>server.listen(0,'127.0.0.1',r));
 return {services,endpoint:`tcp:127.0.0.1:${server.address().port}`,close:()=>new Promise(r=>server.close(r))};
}
for(const mode of ['ok','missing-exit','trailing'])test(`固定只读诊断 ${mode} 保留 wire，且不签历史停止`,async()=>{
 const {runDiagnostic}=await load(),f=await fixture(mode),dir=mkdtempSync(join(realpathSync(tmpdir()),'fence-diag-'));let reads=0;
 const scope={endpoint:f.endpoint,serial:'47.100.213.173:10001',maintenance_task_id:'1b0c2057-e381-4c65-bce5-bc93774fcf04'};
 try{const result=await runDiagnostic({query:'sdk',scope,directory:dir,readAuthority:async()=>{reads++;return {scope,lease_until:new Date(Date.now()+60000).toISOString()};}});
 assert.equal(result.wire_complete,mode==='ok');assert.equal(result.original_execution_stopped,false);assert.equal(result.remote_quiescence,'unknown');assert.ok(reads>=2);
 assert.deepEqual(f.services,['host-serial:47.100.213.173:10001:features','host:transport:47.100.213.173:10001','shell,v2,raw:exec /system/bin/getprop ro.build.version.sdk']);
 assert.ok(readFileSync(join(dir,'socket-1.raw')).length);const terminal=JSON.parse(readFileSync(join(dir,'diagnostic.json')));assert.equal(terminal.pending,0);assert.equal(terminal.open_sockets,0);
 }finally{await f.close();rmSync(dir,{recursive:true,force:true});}
});
test('调用者不能注入命令或修改远端，authority 不符不得连接',async()=>{
 const {runDiagnostic,DIAGNOSTIC_COMMANDS}=await load();assert.deepEqual(Object.keys(DIAGNOSTIC_COMMANDS),['sdk','boot_id','processes','input','activity','window']);
 for(const v of Object.values(DIAGNOSTIC_COMMANDS))assert.ok(!/\b(?:input (?:tap|keyevent)|monkey|rm|connect|disconnect)\b/.test(v));
 const directory=mkdtempSync(join(realpathSync(tmpdir()),'fence-noauth-'));try{
 await assert.rejects(runDiagnostic({query:'exec reboot',scope:{},directory,readAuthority:async()=>({})}),/DIAGNOSTIC_QUERY/);
 const result=await runDiagnostic({query:'sdk',scope:{endpoint:'tcp:127.0.0.1:1',serial:'x',maintenance_task_id:'1b0c2057-e381-4c65-bce5-bc93774fcf04'},directory,readAuthority:async()=>({})});assert.equal(result.wire_complete,false);assert.equal(result.error_code,'DIAGNOSTIC_AUTHORITY');
 }finally{rmSync(directory,{recursive:true,force:true});}
});
test('旧listener PID/start换代在下一connect/write前拒绝，不再发命令',async()=>{
 const {runDiagnostic}=await load(),f=await fixture(),directory=mkdtempSync(join(realpathSync(tmpdir()),'fence-daemon-'));let reads=0;const scope={endpoint:f.endpoint,serial:'47.100.213.173:10001',maintenance_task_id:'1b0c2057-e381-4c65-bce5-bc93774fcf04',old_daemon:{pid:91186,start_identity:'old'}};
 try{const result=await runDiagnostic({query:'sdk',scope,directory,readAuthority:async()=>({scope:++reads>=3?{...scope,old_daemon:{pid:91187,start_identity:'new'}}:scope,lease_until:new Date(Date.now()+60000).toISOString()})});assert.equal(result.wire_complete,false);assert.equal(result.error_code,'DIAGNOSTIC_AUTHORITY');assert.deepEqual(f.services,['host-serial:47.100.213.173:10001:features']);}finally{await f.close();rmSync(directory,{recursive:true,force:true});}
});
test('authority读回期间已收到EXIT/EOF仍正确收回，不把可选CloseStdin当失败',async()=>{
 const {runDiagnostic}=await load(),f=await fixture(),directory=mkdtempSync(join(realpathSync(tmpdir()),'fence-eof-'));const scope={endpoint:f.endpoint,serial:'47.100.213.173:10001',maintenance_task_id:'1b0c2057-e381-4c65-bce5-bc93774fcf04'};
 try{const r=await runDiagnostic({query:'sdk',scope,directory,readAuthority:async()=>{await new Promise(r=>setTimeout(r,15));return {scope,lease_until:new Date(Date.now()+60000).toISOString()};}});assert.equal(r.wire_complete,true);assert.equal(r.exit_code,0);}finally{await f.close();rmSync(directory,{recursive:true,force:true});}
});
test('受管云机身份读回可等待 shell 请求之后的有效权属复核', async () => {
 const {readEpochDeviceIdentity}=await import('../device-epoch-fence-admission.mjs');
 const f=await fixture(), directory=mkdtempSync(join(realpathSync(tmpdir()),'fence-cloud-identity-'));
 const scope={endpoint:f.endpoint,serial:'127.0.0.1:15555',maintenance_task_id:'1b0c2057-e381-4c65-bce5-bc93774fcf04'};
 let delayed=false;
 try {
  const serial=await readEpochDeviceIdentity({query:'hardware_serial',scope,directory,managedCloud:true,readAuthority:async()=>{
   if (!delayed && f.services.some(service=>service.startsWith('shell,v2,raw:'))) {
    delayed=true;
    await delay(5250);
   }
   return {scope,lease_until:new Date(Date.now()+60000).toISOString()};
  }});
  assert.equal(delayed,true);
  assert.equal(serial,'31');
  const result=JSON.parse(readFileSync(join(directory,'diagnostic.json')));
  assert.equal(result.wire_complete,true);
  assert.equal(result.open_sockets,0);
  assert.equal(result.pending,0);
 } finally {
  await f.close();
  rmSync(directory,{recursive:true,force:true});
 }
});
for (const rejectedRead of [0, 2, 3]) test(`只读序列号按连接核验进程身份，变化轮次=${rejectedRead}`, async () => {
 const {readEpochDeviceIdentity}=await import('../device-epoch-fence-admission.mjs');
 const f=await fixture(), directory=mkdtempSync(join(realpathSync(tmpdir()),'fence-serial-connections-'));
 const scope={endpoint:f.endpoint,serial:'127.0.0.1:15555',maintenance_task_id:'1b0c2057-e381-4c65-bce5-bc93774fcf04'};
 const leaseUntil=new Date(Date.now()+60_000).toISOString();
 const observations=[];
 try {
  const identity=readEpochDeviceIdentity({
   query:'hardware_serial',scope,directory,managedCloud:true,authorityPerConnection:true,
   readAuthority:async()=>{
    observations.push(f.services.length);
    return {scope:observations.length===rejectedRead?{...scope,serial:'other-device'}:scope,lease_until:leaseUntil};
   },
  });
  if (rejectedRead) await assert.rejects(identity,{code:'EPOCH_DEVICE_IDENTITY'});
  else assert.equal(await identity,'31');
  assert.deepEqual(observations,rejectedRead===2?[0,1]:[0,1,3]);
  assert.equal(f.services.length,rejectedRead===2?1:3);
  const proof=JSON.parse(readFileSync(join(directory,'diagnostic.json')));
  assert.equal(proof.wire_complete,!rejectedRead);
  assert.equal(proof.open_sockets,0);
 } finally {
  await f.close();
  rmSync(directory,{recursive:true,force:true});
 }
});

test('普通身份读回仍拒绝超过五秒的权属复核', async () => {
 const {readEpochDeviceIdentity}=await import('../device-epoch-fence-admission.mjs');
 const f=await fixture(), directory=mkdtempSync(join(realpathSync(tmpdir()),'fence-default-identity-'));
 const scope={endpoint:f.endpoint,serial:'fixture-device',maintenance_task_id:'1b0c2057-e381-4c65-bce5-bc93774fcf04'};
 let delayed=false;
 try {
  await assert.rejects(readEpochDeviceIdentity({query:'hardware_serial',scope,directory,readAuthority:async()=>{
   if (!delayed && f.services.some(service=>service.startsWith('shell,v2,raw:'))) {
    delayed=true;
    await delay(5250);
   }
   return {scope,lease_until:new Date(Date.now()+60000).toISOString()};
  }}),{code:'EPOCH_DEVICE_IDENTITY'});
  assert.equal(delayed,true);
  const result=JSON.parse(readFileSync(join(directory,'diagnostic.json')));
  assert.equal(result.error_code,'DIAGNOSTIC_DEADLINE');
  assert.equal(result.wire_complete,false);
  assert.equal(result.open_sockets,0);
 } finally {
  await f.close();
  rmSync(directory,{recursive:true,force:true});
 }
});
test('受管云机不会用自己的预算延长还未耗尽的外层准入期限', async () => {
 const {readEpochDeviceIdentity}=await import('../device-epoch-fence-admission.mjs');
 const f=await fixture(), directory=mkdtempSync(join(realpathSync(tmpdir()),'fence-cloud-short-budget-'));
 const scope={endpoint:f.endpoint,serial:'127.0.0.1:15555',maintenance_task_id:'1b0c2057-e381-4c65-bce5-bc93774fcf04'};
 try {
  await assert.rejects(readEpochDeviceIdentity({query:'hardware_serial',scope,directory,managedCloud:true,
   readBudget:{deadlineMs:Date.now()+100},readAuthority:async()=>{
    await delay(150);
    return {scope,lease_until:new Date(Date.now()+60000).toISOString()};
   }
  }),{code:'EPOCH_DEVICE_IDENTITY'});
  assert.equal(JSON.parse(readFileSync(join(directory,'diagnostic.json'))).error_code,'DIAGNOSTIC_DEADLINE');
  assert.deepEqual(f.services,[]);
 } finally {
  await f.close();
  rmSync(directory,{recursive:true,force:true});
 }
});
test('云机身份读回遵守外层已到期的准入期限', async () => {
 const {readEpochDeviceIdentity}=await import('../device-epoch-fence-admission.mjs');
 const f=await fixture(), directory=mkdtempSync(join(realpathSync(tmpdir()),'fence-cloud-budget-'));
 const scope={endpoint:f.endpoint,serial:'127.0.0.1:15555',maintenance_task_id:'1b0c2057-e381-4c65-bce5-bc93774fcf04'};
 try {
  await assert.rejects(readEpochDeviceIdentity({query:'hardware_serial',scope,directory,
   readBudget:{deadlineMs:Date.now()-1},readAuthority:async()=>{throw Error('unexpected authority read');}
  }),{code:'EPOCH_ADMISSION_DEADLINE'});
  assert.deepEqual(f.services,[]);
 } finally {
  await f.close();
  rmSync(directory,{recursive:true,force:true});
 }
});
test('Python epoch 外层允许真实云机只读闭包超过十五秒且按原绝对预算授权', {timeout:30000}, async () => {
 const f=await fixture(),root=realpathSync(mkdtempSync(join(realpathSync(tmpdir()),'fence-python-budget-')));
 const task='1b0c2057-e381-4c65-bce5-bc93774fcf04',run='2b0c2057-e381-4c65-bce5-bc93774fcf04',commit='a'.repeat(40);
 const module=fileURLToPath(new URL('../adb-host-instance-policy.py',import.meta.url));
 const identityModule=new URL('../device-epoch-fence-admission.mjs',import.meta.url).href;
 const runDir=join(root,run), verifier=join(root,'verifier.mjs');
 const sorted=value=>Array.isArray(value)?value.map(sorted):value&&typeof value==='object'
  ?Object.fromEntries(Object.keys(value).sort().map(key=>[key,sorted(value[key])])):value;
 const definition='b'.repeat(64),runtime='c'.repeat(64),deadline=Date.now()+25000;
 const frozen={deployment:{source_commit:commit},phone_scope:{source_commit:commit},
  foundation_worker:{protocol:'commander-foundation-v1',task_id:task,run_id:run,definition_sha256:definition,runtime_revision:runtime}};
 mkdirSync(runDir,{mode:0o700});
 writeFileSync(join(runDir,'run-definition.json'),JSON.stringify({...frozen,
  snapshot_sha256:createHash('sha256').update(JSON.stringify(sorted(frozen))).digest('hex')}),{mode:0o600});
 writeFileSync(join(runDir,'manifest.json'),JSON.stringify({profile:{cwd:join(runDir,'bundle')},run:{task_id:task,run_id:run,definition_sha256:definition,runtime_revision:runtime,input:{run_tag:run},deadline_ms:deadline}}),{mode:0o600});
 writeFileSync(verifier,`
import {setTimeout as delay} from 'node:timers/promises';
import {existsSync,mkdirSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {readEpochDeviceIdentity} from ${JSON.stringify(identityModule)};
const [command,option,dir,deadlineOption,deadline]=process.argv.slice(2);
if(command!=='verify-epoch'||option!=='--run-dir')process.exit(2);
const directory=join(dir,'wire');mkdirSync(directory,{mode:0o700});
const scope={endpoint:${JSON.stringify(f.endpoint)},serial:'127.0.0.1:15555',maintenance_task_id:${JSON.stringify(task)}};
await delay(11000);
let delayed=false;
const wire=join(directory,'socket-1.raw');
const value=await readEpochDeviceIdentity({query:'hardware_serial',scope,directory,managedCloud:true,
 ...(deadlineOption==='--read-deadline-ms'?{readBudget:{deadlineMs:Number(deadline)}}:{}),
 readAuthority:async()=>{
  if(!delayed&&existsSync(wire)&&statSync(wire).size>=22){delayed=true;await delay(5500);}
  return {scope,lease_until:new Date(Date.now()+60000).toISOString()};
 }});
if(!delayed)process.exit(2);
console.log(JSON.stringify({authorized:true,value,deadline:Number(deadline)}));`,{mode:0o600});
 const python=`import importlib.util,json,os,subprocess,sys
spec=importlib.util.spec_from_file_location('policy',sys.argv[1])
policy=importlib.util.module_from_spec(spec)
spec.loader.exec_module(policy)
context={'node':{'path':sys.argv[2]},'module':sys.argv[3],'manifest':{'source_commit':'a'*40},'env':{'PATH':os.environ['PATH']}}
print(json.dumps(policy.verifier_answer(context,['verify-epoch','--run-dir',sys.argv[4]],subprocess.run)))`;
 try {
  const {stdout}=await promisify(execFile)('python3',['-I','-c',python,module,process.execPath,verifier,runDir],
   {timeout:28000,env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});
  const returned=JSON.parse(stdout);
  assert.equal(returned.value,'31');
  assert.equal(returned.authorized,true);
  assert.ok(Date.now()<deadline,'must return before the original outer deadline');
  assert.deepEqual(f.services,['host-serial:127.0.0.1:15555:features','host:transport:127.0.0.1:15555','shell,v2,raw:exec /system/bin/getprop ro.serialno']);
  const terminal=JSON.parse(readFileSync(join(runDir,'wire','diagnostic.json')));
  assert.equal(terminal.wire_complete,true);
  assert.equal(terminal.open_sockets,0);
 } finally {
  await f.close();
  rmSync(root,{recursive:true,force:true});
 }
});
test('补充诊断固定只读活动与元数据；proc路径仅接受维护scope整数PID',async()=>{
 const {compileDiagnosticCommand,SUPPLEMENTAL_DIAGNOSTIC_COMMANDS,PROCESS_DIAGNOSTIC_COMMANDS}=await load();
 assert.equal(compileDiagnosticCommand('activity_starter',{}),'exec /system/bin/dumpsys activity starter');
 assert.match(SUPPLEMENTAL_DIAGNOSTIC_COMMANDS.exit_guardian_metadata,/^exec \/system\/bin\/toybox sha256sum /);
 for(const q of Object.keys(PROCESS_DIAGNOSTIC_COMMANDS)){const command=compileDiagnosticCommand(q,{diagnostic_process_pid:195});assert.match(command,/\/proc\/195\//);assert.ok(!command.includes('environ'));for(const bad of ['195;reboot',0,-1,1.1,undefined])assert.throws(()=>compileDiagnosticCommand(q,{diagnostic_process_pid:bad}),/DIAGNOSTIC_PROCESS_PID/);}
 assert.throws(()=>compileDiagnosticCommand('cat /proc/195/environ',{}),/DIAGNOSTIC_QUERY/);
});
test('不完整补采JSON不能以CLI exit0被误认作成功；单query仍固定枚举',async()=>{
 const {diagnosticExitCode,validateDiagnosticQuery}=await import('../device-epoch-fence-review.mjs');assert.equal(diagnosticExitCode({diagnostics:[{wire_complete:false,exit_code:null}]}),2);assert.equal(diagnosticExitCode({diagnostics:[{wire_complete:true,exit_code:1}]}),2);assert.equal(diagnosticExitCode({diagnostics:[{wire_complete:true,exit_code:0}]}),0);assert.equal(validateDiagnosticQuery('exit_guardian_metadata'),'exit_guardian_metadata');assert.throws(()=>validateDiagnosticQuery('sh -c reboot'),/DIAGNOSTIC_QUERY/);
});

test('cloud Task pacing preserves every diagnostic authority read and rejects a late authorization before phone I/O',async()=>{
 const {createCloudBrainReadPacer}=await import('../device-epoch-fence-cloud-host-reads.mjs');
 const {runDiagnostic}=await load(),f=await fixture();
 const scope={endpoint:f.endpoint,serial:'47.100.213.173:10001',maintenance_task_id:'1b0c2057-e381-4c65-bce5-bc93774fcf04'};
 const paths=[scope.maintenance_task_id,'0874e3fc-b7c2-46a6-b97e-cdc1264a693c','8c3b3479-3565-4f62-b211-9abbb898d740'].map(id=>'/tasks/'+id);
 const observed=[],directories=[];
 let now=0;
 const read=createCloudBrainReadPacer(async path=>{observed.push(path);return {path};},{
  now:()=>now,sleep:async ms=>{now+=ms;},
 });
 const authorize=async()=>{
  assert.deepEqual((await Promise.all(paths.map(read))).map(row=>row.path),paths);
  return {scope,lease_until:new Date(Date.now()+60_000).toISOString()};
 };
 const directory=()=>{const dir=mkdtempSync(join(realpathSync(tmpdir()),'zj-cloud-paced-diagnostic-'));directories.push(dir);return dir;};
 try{
  const ok=await runDiagnostic({query:'sdk',scope,directory:directory(),readAuthority:authorize});
  assert.equal(ok.wire_complete,true);
  assert.ok(observed.length>=18 && observed.length%paths.length===0);
  assert.deepEqual(f.services,[
   'host-serial:'+scope.serial+':features','host:transport:'+scope.serial,'shell,v2,raw:exec /system/bin/getprop ro.build.version.sdk',
  ]);
  f.services.length=0;
  const late=await runDiagnostic({query:'sdk',scope,directory:directory(),timeoutMs:5,readAuthority:async()=>{
   await new Promise(resolve=>setTimeout(resolve,25));
   return authorize();
  }});
  assert.equal(late.error_code,'DIAGNOSTIC_DEADLINE');
  assert.equal(late.wire_complete,false);
  assert.deepEqual(f.services,[]);
 }finally{await f.close();for(const dir of directories)rmSync(dir,{recursive:true,force:true});}
});
