// 只用隔离TCP server和本地C客户端；实际managed入口，不连接手机。
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer,createConnection} from 'node:net';
import {spawn,spawnSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {phoneLockFixtureEnv} from './helpers/phone-lock-fixture.mjs';
const wrapper=new URL('../adb-managed-client.py',import.meta.url).pathname;

async function fixture(t,adbPeer){
 const dir=mkdtempSync(join(tmpdir(),'collection-leaf-scope-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const c=join(dir,'client.c'),client=join(dir,'client'),calls=join(dir,'client-calls');
 writeFileSync(c,`#include <stdio.h>\n#include <string.h>\n#include <stdlib.h>\n#include <unistd.h>\n#include <errno.h>\nint main(int argc,char **argv){FILE *f=fopen(getenv("LEAF_FIXTURE_CALLS")?getenv("LEAF_FIXTURE_CALLS"):${JSON.stringify(calls)},"a");if(!f)return 12;for(int i=1;i<argc;i++)fprintf(f,"%s ",argv[i]);fprintf(f,"\\n");fclose(f);if(argc==2&&!strcmp(argv[1],"version"))puts("Android Debug Bridge version 1.0.41");else if(!strcmp(argv[argc-1],"sleep-probe")){sleep(5);return 0;}else if(!strcmp(argv[argc-1],"fork-probe")){int pid=fork();if(pid<0){fprintf(stderr,"fork_denied=%d\\n",errno);return 77;}if(pid==0){FILE *g=fopen(getenv("LEAF_FIXTURE_ESCAPE"),"w");if(g){fputs("escaped",g);fclose(g);}return 0;}return 0;}else puts("device");return 0;}\n`);
 const cc=spawnSync('cc',[c,'-o',client],{encoding:'utf8'});assert.equal(cc.status,0,'实际leaf夹具必须成功编译：'+cc.stderr);
 const sockets=new Set(),server=createServer(s=>{sockets.add(s);s.on('close',()=>sockets.delete(s));s.on('error',()=>{});if(adbPeer){adbPeer(s);return;}let bytes=Buffer.alloc(0);s.on('data',b=>{bytes=Buffer.concat([bytes,b]);if(bytes.length<4)return;const n=parseInt(bytes.subarray(0,4).toString(),16);if(bytes.length<4+n)return;const q=bytes.subarray(4,4+n).toString(),body=q==='host:version'?'0029':q==='host:devices'?'NO-DEVICE\tdevice\n':null;if(body===null){s.end('FAIL0003bad');return;}s.end('OKAY'+Buffer.byteLength(body).toString(16).padStart(4,'0')+body);});});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>{for(const s of sockets)s.destroy();server.close();});
 const config=join(dir,'policy.json');writeFileSync(config,JSON.stringify({schema_version:1,host_id:'xian-m4',transport:'usb',endpoint:'tcp:127.0.0.1:'+server.address().port,forbidden_ports:[],adb_bin:client,adb_sha256:createHash('sha256').update(readFileSync(client)).digest('hex')}),{mode:0o600});
 const run=(args,extra={})=>new Promise(resolve=>{const p=spawn('python3',[wrapper,...args],{env:{...process.env,HOME:dir,ZJ_ADB_HOST_CONFIG:config,LEAF_FIXTURE_CALLS:calls,...extra}});let stdout='',stderr='';p.stdout.on('data',b=>stdout+=b);p.stderr.on('data',b=>stderr+=b);p.on('close',code=>resolve({code,stdout,stderr}));});
 return {dir,client,calls,config,run,policy:JSON.parse(readFileSync(config,'utf8'))};
}

for(const args of [['version'],['-s','NO-DEVICE','get-state']])test('collection scope声明后缺父broker不可绕到直接实际ADB：'+args.join(' '),async t=>{
 const f=await fixture(t);
 const baseline=await f.run(args);assert.equal(baseline.code,0,baseline.stderr);assert.ok(existsSync(f.calls),'先证明真实managed路径及实际Cleaf可用');rmSync(f.calls);
 const r=await f.run(args,{WFR_COLLECTION_LEAF_SOCKET:join(f.dir,'absent-parent.sock'),WFR_COLLECTION_LEAF_NONCE:'a'.repeat(48)});
 assert.notEqual(r.code,0,'缺父producer不能默默回落到原actualclient');
 assert.equal(existsSync(f.calls),false,'version/route设备分支也必须全部经父producer');
});


for(const mode of ['normal','fork-probe'])test('parent真实producer执行实际Darwin nofork leaf：'+mode,{skip:process.platform!=='darwin'},async t=>{
 const f=await fixture(t);
 const {startCollectionLeafProducer}=await import('../collection-leaf-producer.mjs');
 const escaped=join(f.dir,'escaped'),p=await startCollectionLeafProducer({directory:f.dir,policy:f.policy,serial:'NO-DEVICE',deadlineMs:Date.now()+30000,env:{...process.env,LEAF_FIXTURE_CALLS:f.calls,LEAF_FIXTURE_ESCAPE:escaped}});
 try{
  const result=await f.run(['-s','NO-DEVICE',...(mode==='normal'?['get-state']:['shell','fork-probe'])],p.env);
  const snapshot=await p.seal();
  assert.ok(snapshot.leaves.length>=2,'version和实际命令都须由父真正执行并登记');
  assert.ok(snapshot.leaves.every(x=>x.intent_at&&x.started_at&&x.ended_at&&Number.isInteger(x.pid)&&x.boundary==='darwin-sandbox-deny-process-fork-v1'));
  assert.equal(existsSync(escaped),false,'实际内核nofork必须挡住原生C fork');
  if(mode==='normal'){assert.equal(result.code,0,result.stderr);assert.equal(snapshot.complete,true);assert.ok(snapshot.leaves.every(x=>x.code===0));}
  else{assert.notEqual(result.code,0);assert.match(result.stderr,/fork_denied=/);assert.equal(snapshot.complete,false);}
 }finally{await p.close();}
});

test('parentproducer必须先核对外部clientpin，不采信当前client自报或callertrue',async t=>{
 const f=await fixture(t);const {startCollectionLeafProducer}=await import('../collection-leaf-producer.mjs');
 await assert.rejects(()=>startCollectionLeafProducer({directory:f.dir,policy:{...f.policy,adb_sha256:'0'.repeat(64)},serial:'NO-DEVICE',deadlineMs:Date.now()+30000,env:process.env,verified:true}),/COLLECTION_CLIENT_PIN_MISMATCH/);
 assert.equal(existsSync(f.calls),false);
});


test('seal封入口并drain已接入但未提交请求，不能先签complete后补污染',{skip:process.platform!=='darwin'},async t=>{
 const f=await fixture(t),{startCollectionLeafProducer}=await import('../collection-leaf-producer.mjs');
 const p=await startCollectionLeafProducer({directory:f.dir,policy:f.policy,serial:'NO-DEVICE',deadlineMs:Date.now()+30000,env:{...process.env,LEAF_FIXTURE_CALLS:f.calls}});
 try{
  assert.equal((await f.run(['version'],p.env)).code,0);
  const c=createConnection(p.env.WFR_COLLECTION_LEAF_SOCKET);c.on('error',()=>{});await new Promise(r=>c.once('connect',r));c.write('{');
  await new Promise(r=>setImmediate(r));
  const sealed=await p.seal();assert.equal(sealed.complete,false);assert.deepEqual(p.snapshot(),sealed);c.destroy();
 }finally{await p.close();}
});

test('父intent账写失败有界退出并保持unknown，不把active泄漏到整条deadline',{skip:process.platform!=='darwin'},async t=>{
 const f=await fixture(t),{startCollectionLeafProducer}=await import('../collection-leaf-producer.mjs');
 const p=await startCollectionLeafProducer({directory:f.dir,policy:f.policy,serial:'NO-DEVICE',deadlineMs:Date.now()+30000,env:{...process.env,LEAF_FIXTURE_CALLS:f.calls}});
 try{
  mkdirSync(p.snapshot().ledger);const began=Date.now(),result=await f.run(['version'],p.env);assert.notEqual(result.code,0);
  const sealed=await p.seal();assert.equal(sealed.complete,false);assert.ok(Date.now()-began<3000);assert.equal(existsSync(f.calls),false);
 }finally{await p.close();}
});


for(const mode of ['wrong-nonce','wrong-serial','extra-fake-terminal','deadline'])test('父实际leaf失败边界：'+mode,{skip:process.platform!=='darwin'},async t=>{
 const f=await fixture(t),{startCollectionLeafProducer}=await import('../collection-leaf-producer.mjs');
 const p=await startCollectionLeafProducer({directory:f.dir,policy:f.policy,serial:'NO-DEVICE',deadlineMs:Date.now()+(mode==='deadline'?800:30000),env:{...process.env,LEAF_FIXTURE_CALLS:f.calls}});
 try{
  if(mode==='deadline'){const r=await f.run(['-s','NO-DEVICE','shell','sleep-probe'],p.env);assert.notEqual(r.code,0);}
  else{
   const q={nonce:p.env.WFR_COLLECTION_LEAF_NONCE,argv:mode==='wrong-serial'?['-H','127.0.0.1','-P',f.policy.endpoint.split(':').at(-1),'-s','OTHER','get-state']:['version']};
   if(mode==='wrong-nonce')q.nonce='0'.repeat(48);if(mode==='extra-fake-terminal'){q.started_at=Date.now();q.code=0;}
   const response=await new Promise((yes,no)=>{const c=createConnection(p.env.WFR_COLLECTION_LEAF_SOCKET);let body='';c.on('connect',()=>c.end(JSON.stringify(q)));c.on('data',b=>body+=b);c.on('error',no);c.on('end',()=>yes(JSON.parse(body)));});assert.equal(response.ok,false);assert.equal(existsSync(f.calls),false);
  }
  assert.equal((await p.seal()).complete,false);
 }finally{await p.close();}
});

test('父进程只将已核对硬件绑定的网络地址传给真实 ADB 子进程',{skip:process.platform!=='darwin'},async t=>{
 const f=await fixture(t),{startCollectionLeafProducer}=await import('../collection-leaf-producer.mjs');
 const policy={...f.policy,schema_version:2},serial='TEST-DEVICE',locator='127.0.0.1:15555';
 const producer=await startCollectionLeafProducer({directory:f.dir,policy,serial,deadlineMs:Date.now()+10000,
  assertAdmission:async()=>({authorized:true,serial,endpoint:policy.endpoint,adb_serial:locator})});
 try{
  assert.equal(existsSync(f.calls),false);
  const port=policy.endpoint.split(':').at(-1);
  const result=await new Promise((resolve,reject)=>{
   const peer=createConnection(producer.env.WFR_COLLECTION_LEAF_SOCKET);
   let data='';
   peer.on('error',reject);
   peer.on('data',chunk=>data+=chunk);
   peer.on('end',()=>resolve(JSON.parse(data)));
   peer.on('connect',()=>peer.end(JSON.stringify({nonce:producer.env.WFR_COLLECTION_LEAF_NONCE,
    argv:['-H','127.0.0.1','-P',port,'-s',serial,'get-state']})));
  });
  assert.equal(result.code,0);
  assert.equal(readFileSync(f.calls,'utf8').trim(),'-H 127.0.0.1 -P '+port+' -s '+locator+' get-state');
 }finally{await producer.close();}
});

for(const result of ['valid','invalid-before','changed-after'])test('轻盈底座父进程独立核验设备操作前后的 epoch '+result,{skip:process.platform!=='darwin'},async t=>{
 const f=await fixture(t),{startCollectionLeafProducer}=await import('../collection-leaf-producer.mjs');
 const policy={...f.policy,schema_version:2,instance_id:'fixture-private'},serial='TEST-DEVICE',locator='127.0.0.1:15555';
 const proof={protocol:'device-epoch-fence-admission/v1',authorized:true,epoch_id:'fixture-epoch',task_id:'fixture-task',run_id:'fixture-run',source_commit:'a'.repeat(40),instance_id:policy.instance_id,serial,endpoint:policy.endpoint,adb_serial:locator};
 let checks=0;
 const producer=await startCollectionLeafProducer({directory:f.dir,policy,serial,deadlineMs:Date.now()+10000,parentEpochAdmission:true,
  assertAdmission:async()=>{
   checks++;
   if(result==='invalid-before')return {...proof,serial:'OTHER'};
   if(result==='changed-after'&&checks===2)return {...proof,adb_serial:'127.0.0.1:15556'};
   return proof;
  }});
 try{
  assert.equal(producer.env.WFR_COLLECTION_PARENT_EPOCH,'1');
  const port=policy.endpoint.split(':').at(-1);
  const response=await new Promise((resolve,reject)=>{
   const peer=createConnection(producer.env.WFR_COLLECTION_LEAF_SOCKET);
   let data='';
   peer.on('error',reject);
   peer.on('data',chunk=>data+=chunk);
   peer.on('end',()=>resolve(JSON.parse(data)));
   peer.on('connect',()=>peer.end(JSON.stringify({nonce:producer.env.WFR_COLLECTION_LEAF_NONCE,
    argv:['-H','127.0.0.1','-P',port,'-s',serial,'get-state']})));
  });
  const snapshot=await producer.seal();
  assert.equal(response.ok,result==='valid');
  assert.equal(checks,result==='invalid-before'?1:2);
  assert.equal(existsSync(f.calls),result!=='invalid-before');
  if(existsSync(f.calls))assert.equal(readFileSync(f.calls,'utf8').trim(),'-H 127.0.0.1 -P '+port+' -s '+locator+' get-state');
  assert.equal(snapshot.complete,result==='valid');
 }finally{await producer.close();}
});

test('父进程将 USB 静态序列请求绑定到核验过的 transport ID',{skip:process.platform!=='darwin'},async t=>{
 const f=await fixture(t);
 const {startCollectionLeafProducer}=await import('../collection-leaf-producer.mjs');
 const serial='USB-ONLY',port=f.policy.endpoint.split(':').at(-1);
 const proof={protocol:'standalone-usb-admission/v1',authorized:true,serial,endpoint:f.policy.endpoint,
  usb_path:'1-2.1',transport_id:'42',daemon_sha256:'b'.repeat(64),lease_version:'10',lease_expires_at_ms:Date.now()+10000};
 const producer=await startCollectionLeafProducer({directory:f.dir,policy:f.policy,
  serial,deadlineMs:Date.now()+10000,env:{...process.env,LEAF_FIXTURE_CALLS:f.calls},
  parentUsbAdmission:true,assertAdmission:async()=>proof});
 try{
  const result=await new Promise((resolve,reject)=>{
   const peer=createConnection(producer.env.WFR_COLLECTION_LEAF_SOCKET);
   let data='';
   peer.on('error',reject);
   peer.on('data',chunk=>data+=chunk);
   peer.on('end',()=>resolve(JSON.parse(data)));
   peer.on('connect',()=>peer.end(JSON.stringify({nonce:producer.env.WFR_COLLECTION_LEAF_NONCE,
    argv:['-H','127.0.0.1','-P',port,'-s',serial,'get-state']})));
  });
  assert.equal(result.code,0);
  assert.equal(readFileSync(f.calls,'utf8').trim(),'-H 127.0.0.1 -P '+port+' -t 42 get-state');
 }finally{await producer.close();}
});

test('USB 真控制器经冻结 Python 代理把设备命令交给已核验的 transport',{skip:process.platform!=='darwin'},async t=>{
 const f=await fixture(t);
 const {startCollectionLeafProducer}=await import('../collection-leaf-producer.mjs');
 const serial='NO-DEVICE',port=f.policy.endpoint.split(':').at(-1);
 const registry=join(f.dir,'phone-profiles.tsv');
 writeFileSync(registry,'fixture\tNO-DEVICE\tdevice\t720\t1280\n',{mode:0o600});
 const proof={protocol:'standalone-usb-admission/v1',authorized:true,serial,endpoint:f.policy.endpoint,
  usb_path:'1-2.1',transport_id:'42',daemon_sha256:'b'.repeat(64),lease_version:'10',lease_expires_at_ms:Date.now()+10000};
 const producer=await startCollectionLeafProducer({directory:f.dir,policy:f.policy,
  serial,deadlineMs:Date.now()+15000,env:{...process.env,LEAF_FIXTURE_CALLS:f.calls},
  parentUsbAdmission:true,assertAdmission:async()=>proof});
 try{
  const outcome=await new Promise(resolve=>{
   const shell=new URL('../douyin-phone-adb',import.meta.url).pathname;
   const child=spawn('/bin/zsh',[shell,'--profile','fixture','status'],{env:{
    ...process.env,...producer.env,HOME:f.dir,...phoneLockFixtureEnv(registry,join(f.dir,'phone')),
    ZJ_ADB_HOST_CONFIG:f.config,WFR_COLLECTION_POLICY_FILE:f.config,
    ADB_SERVER_SOCKET:f.policy.endpoint,DOUYIN_ADB_PORT:port,
   }});
   let stdout='',stderr='';
   child.stdout.on('data',chunk=>stdout+=chunk);
   child.stderr.on('data',chunk=>stderr+=chunk);
   child.on('close',code=>resolve({code,stdout,stderr}));
  });
  assert.equal(outcome.code,0,outcome.stderr);
  assert.match(outcome.stdout,/NO-DEVICE device device/);
  const nativeCalls=readFileSync(f.calls,'utf8').trim().split('\n').map(line=>line.trim()).filter(line=>line!=='version');
  assert.deepEqual(nativeCalls,[
   '-H 127.0.0.1 -P '+port+' -t 42 get-state',
   '-H 127.0.0.1 -P '+port+' -t 42 shell getprop ro.product.model',
  ]);
 }finally{await producer.close();}
});

const usbWireCases=[
 ...['none','daemon-replaced','lease-replaced','lease-expired','socket-lost','return-lost'].map(failure=>({name:'点击',failure,args:['input','tap','120','320'],command:'input tap 120 320'})),
 ...[
  {name:'输入法启用',args:['ime','enable','com.android.adbkeyboard/.AdbIME'],command:'ime enable com.android.adbkeyboard/.AdbIME'},
  {name:'输入法切换',args:['ime','set','com.android.adbkeyboard/.AdbIME'],command:'ime set com.android.adbkeyboard/.AdbIME'},
  {name:'清空输入',args:['am','broadcast','-a','ADB_CLEAR_TEXT'],command:'am broadcast -a ADB_CLEAR_TEXT'},
  {name:'正文输入',args:['am','broadcast','-a','ADB_INPUT_B64','--es','msg','dGVzdA=='],command:'am broadcast -a ADB_INPUT_B64 --es msg dGVzdA=='},
  {name:'页面跳转',args:['am','start','-a','android.intent.action.VIEW','-d','https://example.net/path?a=1&b=2'],command:"am start -a android.intent.action.VIEW -d 'https://example.net/path?a=1&b=2'"},
 ].flatMap(action=>['none','daemon-replaced'].map(failure=>({...action,failure}))),
];
for(const {name,failure,args,command} of usbWireCases)test('USB '+name+'在已绑定的连接上执行 '+failure,{skip:process.platform!=='darwin'},async t=>{
 const service='shell,v2,raw:'+command;
 const requests=[];let connections=0,checks=0;
 const f=await fixture(t,socket=>{
  connections++;
  let buffer=Buffer.alloc(0);
  socket.on('data',chunk=>{
   buffer=Buffer.concat([buffer,chunk]);
   while(buffer.length>=4){
    const length=parseInt(buffer.subarray(0,4).toString(),16);
    if(buffer.length<4+length)return;
    const request=buffer.subarray(4,4+length).toString();
    buffer=buffer.subarray(4+length);
    requests.push(request);
    if(request==='host:transport-id:42'){
     if(failure==='socket-lost'){socket.destroy();return;}
     socket.write('OKAY');
    }else if(request===service){
     if(failure==='return-lost'){socket.end('OKAY');return;}
     socket.end(Buffer.concat([Buffer.from('OKAY'),Buffer.from([3,1,0,0,0,0])]));
    }else socket.destroy();
   }
  });
 });
 const {startCollectionLeafProducer}=await import('../collection-leaf-producer.mjs');
 const serial='USB-ONLY',port=f.policy.endpoint.split(':').at(-1);
 const proof={protocol:'standalone-usb-admission/v1',authorized:true,serial,endpoint:f.policy.endpoint,
  usb_path:'1-2.1',transport_id:'42',daemon_sha256:'b'.repeat(64),lease_version:'10',lease_expires_at_ms:Date.now()+10000};
 const producer=await startCollectionLeafProducer({directory:f.dir,policy:f.policy,
  serial,deadlineMs:Date.now()+10000,env:{...process.env,LEAF_FIXTURE_CALLS:f.calls},
  parentUsbAdmission:true,assertAdmission:async()=>{
   checks++;
   if(failure==='daemon-replaced'&&checks>1)return {...proof,daemon_sha256:'a'.repeat(64)};
   if(failure==='lease-replaced'&&checks>1)return {...proof,lease_version:'11'};
   if(failure==='lease-expired'&&checks>1)return {...proof,lease_expires_at_ms:Date.now()-1};
   return proof;
  }});
 try{
  const result=await new Promise((resolve,reject)=>{
   const peer=createConnection(producer.env.WFR_COLLECTION_LEAF_SOCKET);
   let data='';
   peer.on('error',reject);
   peer.on('data',chunk=>data+=chunk);
   peer.on('end',()=>resolve(JSON.parse(data)));
   peer.on('connect',()=>peer.end(JSON.stringify({nonce:producer.env.WFR_COLLECTION_LEAF_NONCE,
    argv:['-H','127.0.0.1','-P',port,'-s',serial,'shell',...args]})));
  });
  assert.ok(!existsSync(f.calls),'旧 adb CLI 不能在新连接上执行受保护的命令');
  assert.equal(connections,1,'发生断线也使用单一连接');
  if(failure==='none'){
   assert.equal(result.code,0);
   assert.deepEqual(requests,['host:transport-id:42',service]);
   assert.equal((await producer.seal()).requests_returned,true);
  }else{
   assert.equal(result.ok,false);
   assert.deepEqual(requests,failure==='return-lost'?['host:transport-id:42',service]:['host:transport-id:42']);
   assert.equal((await producer.seal()).requests_returned,false);
  }
 }finally{await producer.close();}
});
