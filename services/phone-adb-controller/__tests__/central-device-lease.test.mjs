import test from 'node:test';
import assert from 'node:assert/strict';
import {createCentralDeviceLease,verifyCentralTaskAssociation,persistCentralTaskAssociation} from '../central-device-lease.mjs';
import {mkdtempSync,writeFileSync,rmSync,readFileSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';

const TASK='7037d210-2af1-4af9-8635-f93a805e58b6';
test('真实held GET断连只重读GET，owner变化拒绝且不重发acquire POST',async t=>{
 let owner=TASK,reset=false;const requests=[];
 const lock=()=>({device_name:'SERIAL',locked_by:owner,expires_at:new Date(Date.now()+3600000).toISOString()});
 const server=createServer((req,res)=>{
  requests.push(req.method+' '+req.url);
  if(reset&&req.method==='GET'){reset=false;req.socket.destroy();return;}
  res.setHeader('content-type','application/json');
  res.end(JSON.stringify(req.method==='POST'?{acquired:true,lock:lock()}:{success:true,locks:[lock()]}));
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
 const lease=createCentralDeviceLease({brainUrl:'http://127.0.0.1:'+server.address().port,token:'fixture',deviceName:'SERIAL',taskId:TASK,runId:'run__a1'});
 await lease.acquire();reset=true;assert.equal((await lease.verifyHeld()).locked_by,TASK);
 owner='other-task';reset=true;await assert.rejects(()=>lease.verifyHeld(),/OWNER_MISMATCH/);
 assert.equal(requests.filter(r=>r.startsWith('POST ')).length,1);
 assert.equal(requests.filter(r=>r.startsWith('GET ')).length,5);
});

test('真实acquire POST断连仍只提交一次，不自动读回或重发',async t=>{
 const methods=[];const server=createServer(req=>{methods.push(req.method);req.socket.destroy();});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
 const lease=createCentralDeviceLease({brainUrl:'http://127.0.0.1:'+server.address().port,token:'fixture',deviceName:'SERIAL',taskId:TASK,runId:'run__a1'});
 await assert.rejects(()=>lease.acquire(),/CENTRAL_LOCK_UNKNOWN/);assert.deepEqual(methods,['POST']);assert.equal(lease.attempted,true);assert.equal(lease.held,false);
});

test('同一Task GET两次断连共用原8秒窗口，超时不发第二次',async t=>{
 const origin=Date.now();t.mock.timers.enable({apis:['Date'],now:origin});
 const socket=()=>new TypeError('fetch failed',{cause:Object.assign(Error('fixture socket'),{code:'UND_ERR_SOCKET'})});
 const signals=[];
 const lease=createCentralDeviceLease({brainUrl:'http://brain.test:5221',token:'fixture',deviceName:'SERIAL',taskId:TASK,runId:'run__a1',fetcher:async(_url,options)=>{signals.push(options.signal);t.mock.timers.setTime(origin+signals.length*3000);throw socket();}});
 await assert.rejects(()=>lease.verifyTask({}),/UNKNOWN/);assert.equal(signals.length,2);assert.equal(signals[0],signals[1]);
 let expiredCalls=0;t.mock.timers.setTime(origin);
 const expired=createCentralDeviceLease({brainUrl:'http://brain.test:5221',token:'fixture',deviceName:'SERIAL',taskId:TASK,runId:'run__a1',fetcher:async()=>{expiredCalls++;t.mock.timers.setTime(origin+8000);throw socket();}});
 await assert.rejects(()=>expired.verifyTask({}),/UNKNOWN/);assert.equal(expiredCalls,1);
});
test('第二次Task GET挂起只能消耗首次之后剩余窗口',async t=>{
 const origin=Date.now();t.mock.timers.enable({apis:['Date','setTimeout'],now:origin});
 const controller=new AbortController(),timeouts=[],signals=[];
 t.mock.method(AbortSignal,'timeout',ms=>{timeouts.push(ms);setTimeout(()=>controller.abort(new DOMException('timed out','TimeoutError')),ms);return controller.signal;});
 const lease=createCentralDeviceLease({brainUrl:'http://brain.test:5221',token:'fixture',deviceName:'SERIAL',taskId:TASK,runId:'run__a1',fetcher:async(_url,options)=>{
  signals.push(options.signal);
  if(signals.length===1){t.mock.timers.tick(3000);throw new TypeError('fetch failed',{cause:Object.assign(Error('socket'),{code:'UND_ERR_SOCKET'})});}
  return new Promise((_,reject)=>options.signal.addEventListener('abort',()=>reject(options.signal.reason),{once:true}));
 }});
 const failure=assert.rejects(()=>lease.verifyTask({}),/UNKNOWN/);
 await new Promise(resolve=>queueMicrotask(resolve));await new Promise(resolve=>queueMicrotask(resolve));
 assert.equal(signals.length,2);assert.equal(signals[0],signals[1]);assert.deepEqual(timeouts,[8000]);
 t.mock.timers.tick(4999);assert.equal(controller.signal.aborted,false);
 t.mock.timers.tick(1);await failure;assert.equal(controller.signal.aborted,true);assert.equal(signals.length,2);
});
test('中央Task读取与租约POST失败保留有限阶段码和原cause，每次只发一次请求',async()=>{
 for(const [operation,want] of [['verifyTask','CENTRAL_TASK_GET_TRANSPORT'],['acquire','CENTRAL_ACQUIRE_POST_TRANSPORT']]){
  let calls=0;const wire=Object.assign(Error('private bearer must never be journaled'),{code:'ECONNRESET'});
  const lease=createCentralDeviceLease({brainUrl:'http://brain.test:5221',token:'fixture-token',deviceName:'SERIAL',taskId:TASK,runId:'run__a1',fetcher:async()=>{calls++;throw wire;}});
  await assert.rejects(()=>lease[operation]({}),error=>error.message==='CENTRAL_LOCK_UNKNOWN'&&error.code===want&&error.cause===wire);
  assert.equal(calls,1);
 }
});

function fixture({busy=false,offline=false,projectId='68ca6b4f-5e53-4ccf-a2aa-874e5c32bbe6',expectedProjectId,pinVersion=false}={}){
  const calls=[];let leaseVersion=0,owner=busy?'another-task':null,expires=null;
  const fetcher=async(url,options={})=>{
    const path=new URL(url).pathname;calls.push({path,body:options.body?JSON.parse(options.body):null});
    if(offline)throw Error('offline');
    const json=(status,body)=>({status,ok:status===200,json:async()=>body});
    if(path.endsWith('/acquire')){
      const {device_name,locked_by}=JSON.parse(options.body);
      if(owner&&owner!==locked_by)return json(200,{acquired:false,locked_by:owner,expires_at:expires});
      owner=locked_by;expires=new Date(Date.now()+60*60*1000).toISOString();leaseVersion++;
      return json(200,{acquired:true,lock:{device_name,locked_by:owner,expires_at:expires,lease_version:String(leaseVersion)}});
    }
    if(path.endsWith('/release')){
      const body=JSON.parse(options.body);
      if(owner!==body.locked_by||(body.expected_lease_version!==undefined&&body.expected_lease_version!==String(leaseVersion)))return json(409,{success:false});
      owner=null;expires=null;return json(200,{success:true,released:{device_name:'SERIAL',locked_by:null}});
    }
    if(path.endsWith('/tasks/'+TASK))return json(200,{id:TASK,status:'in_progress',project_id:projectId,payload:{workflow_key:'douyin_video_processing',device_serial:'SERIAL',company_line:'jinuo',source_commit:'a'.repeat(40),run_tag:'run'}});
    return json(200,{success:true,locks:[{device_name:'SERIAL',locked_by:owner,expires_at:expires,lease_version:String(leaseVersion)}]});
  };
  const lease=createCentralDeviceLease({brainUrl:'http://brain.test:5221',token:'fixture-token',deviceName:'SERIAL',taskId:TASK,runId:'run__a1',fetcher,expectedProjectId,pinVersion});
  return {lease,calls,get owner(){return owner;},setOffline:v=>{offline=v;},setOwner:v=>{owner=v;},replaceVersion:()=>{leaseVersion++;}};
}

test('原子获取后精确读回，同 Task 续租，再按 owner 释放并读回',async()=>{
  const f=fixture();await f.lease.acquire();assert.equal(f.owner,TASK);
  assert.deepEqual(f.calls.map(c=>c.path.split('/').at(-1)),['acquire','device-locks']);
  await f.lease.renew();assert.equal(f.owner,TASK);
  await f.lease.release();assert.equal(f.owner,null);
  assert.deepEqual(f.calls.map(c=>c.path.split('/').at(-1)),['acquire','device-locks','acquire','device-locks','release','device-locks']);
  assert.ok(f.calls.filter(c=>c.body?.locked_by).every(c=>c.body.locked_by===TASK));
});

test('被别的 owner 持有、Brain 离线、无 Task 绑定均阻止设备操作',async()=>{
  const busy=fixture({busy:true});await assert.rejects(busy.lease.acquire(),/CENTRAL_LOCK_BUSY/);
  const offline=fixture({offline:true});await assert.rejects(offline.lease.acquire(),/CENTRAL_LOCK_UNKNOWN/);
  assert.throws(()=>createCentralDeviceLease({brainUrl:'http://brain.test',token:'fixture',deviceName:'SERIAL',taskId:null,runId:'run__a1',fetcher:async()=>{}}),/CENTRAL_LOCK_TASK_REQUIRED/);
});

test('中央锁 owner 必须来自已登记、已认领且与本次来源吻合的 Brain Task',async()=>{
  const f=fixture();
  const task=await f.lease.verifyTask({workflowKey:'douyin_video_processing',companyLine:'jinuo',sourceCommit:'a'.repeat(40),runTag:'run'});
  assert.equal(task.id,TASK);assert.equal(f.calls[0].path,'/api/brain/tasks/'+TASK);
  await assert.rejects(f.lease.verifyTask({workflowKey:'douyin_video_discovery',companyLine:'jinuo',sourceCommit:'a'.repeat(40),runTag:'run'}),/CENTRAL_LOCK_TASK_MISMATCH/);
});

test('已有的实时 Task 和租约投影沿用原校验，且不会重复请求',async()=>{
  const {lease,calls}=fixture();
  const scope={workflowKey:'douyin_video_processing',companyLine:'jinuo',sourceCommit:'a'.repeat(40),runTag:'run'};
  const task=await lease.verifyTask(scope);
  const central=await lease.acquire();
  const count=calls.length;
  assert.equal(lease.verifyCurrentAuthority({task,central},scope),task);
  assert.throws(()=>lease.verifyCurrentAuthority({task:{...task,status:'blocked'},central},scope),/CENTRAL_LOCK_TASK_MISMATCH/);
  assert.throws(()=>lease.verifyCurrentAuthority({task,central:{...central,locked_by:null}},scope),/CENTRAL_LOCK_OWNER_MISMATCH/);
  assert.throws(()=>lease.verifyCurrentAuthority({task,central:{...central,expires_at:new Date().toISOString()}},scope),/CENTRAL_LOCK_EXPIRED/);
  assert.equal(calls.length,count);
});

test('其他公司的合法项目可运行，调用方声明项目时必须精确一致',async()=>{
  const other='11111111-2222-4333-8444-555555555555';
  const taskFields={workflowKey:'douyin_video_processing',companyLine:'jinuo',sourceCommit:'a'.repeat(40),runTag:'run'};
  const valid=fixture({projectId:other,expectedProjectId:other});
  assert.equal((await valid.lease.verifyTask(taskFields)).project_id,other);
  const mismatch=fixture({projectId:other,expectedProjectId:'68ca6b4f-5e53-4ccf-a2aa-874e5c32bbe6'});
  await assert.rejects(mismatch.lease.verifyTask(taskFields),/CENTRAL_LOCK_TASK_MISMATCH/);
});

test('官方无 Task 字段的 binding 以 Brain Task 与实时中心租约建立受控关联',async()=>{
  const f=fixture({expectedProjectId:'68ca6b4f-5e53-4ccf-a2aa-874e5c32bbe6'});
  await f.lease.acquire();
  const base={lease:f.lease,workflowKey:'douyin_video_processing',companyLine:'jinuo',sourceCommit:'a'.repeat(40),runTag:'run',
    taskId:TASK,projectId:'68ca6b4f-5e53-4ccf-a2aa-874e5c32bbe6',deviceName:'SERIAL',runId:'run__a1',
    binding:{id:'binding-id',run_id:'run__a1',task_id:null},scope:{task_id:TASK,run_id:'run__a1',serial:'SERIAL',source_commit:'a'.repeat(40)},
    snapshotSha256:'b'.repeat(64)};
  const receipt=await verifyCentralTaskAssociation(base);
  assert.equal(receipt.task_id,TASK);assert.equal(receipt.binding_id,'binding-id');
  assert.equal(f.calls.at(-1).path,'/api/brain/device-locks');
  await assert.rejects(verifyCentralTaskAssociation({...base,binding:{...base.binding,task_id:'another-task'}}),/CENTRAL_TASK_ASSOCIATION_MISMATCH/);
  await assert.rejects(verifyCentralTaskAssociation({...base,binding:{...base.binding,run_id:'other__a1'}}),/CENTRAL_TASK_ASSOCIATION_MISMATCH/);
  await assert.rejects(verifyCentralTaskAssociation({...base,scope:{...base.scope,task_id:null}}),/CENTRAL_TASK_ASSOCIATION_MISMATCH/);
  await assert.rejects(verifyCentralTaskAssociation({...base,workflowKey:'douyin_video_discovery'}),/CENTRAL_LOCK_TASK_MISMATCH/);
  f.setOwner(null);await assert.rejects(verifyCentralTaskAssociation(base),/CENTRAL_LOCK_OWNER_MISMATCH/);
  f.setOwner('another-task');await assert.rejects(verifyCentralTaskAssociation(base),/CENTRAL_LOCK_OWNER_MISMATCH/);
  f.setOwner(TASK);
  await f.lease.release();
  await assert.rejects(verifyCentralTaskAssociation(base),/CENTRAL_LOCK_NOT_HELD/);
});

test('受控 Task 关联保留原字节、0600 且拒绝同路径换绑',t=>{
  const dir=mkdtempSync(join(tmpdir(),'central-task-association-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const receipt={kind:'verified_external_task_association',task_id:TASK,binding_id:'binding-id'};
  persistCentralTaskAssociation(dir,receipt);
  const path=join(dir,'central-task-association.json'),original=readFileSync(path,'utf8');
  assert.equal(statSync(path).mode&0o777,0o600);
  persistCentralTaskAssociation(dir,receipt);assert.equal(readFileSync(path,'utf8'),original);
  assert.throws(()=>persistCentralTaskAssociation(dir,{...receipt,binding_id:'other'}),/CENTRAL_TASK_ASSOCIATION_CHANGED/);
});

test('绑定租约版本后，同 Task 重新领锁也不能让旧运行继续或释放新租约',async()=>{
 const f=fixture({pinVersion:true});
 assert.equal((await f.lease.acquire()).lease_version,'1');
 f.replaceVersion();
 await assert.rejects(f.lease.verifyHeld(),/CENTRAL_LOCK_VERSION_MISMATCH/);
 await assert.rejects(f.lease.release(),/CENTRAL_LOCK_UNKNOWN/);
 assert.equal(f.owner,TASK);
 assert.equal(f.calls.find(c=>c.path.endsWith('/release')).body.expected_lease_version,'1');
});

test('绑定租约版本后，正常收尾只释放当时取得的版本',async()=>{
 const f=fixture({pinVersion:true});
 await f.lease.acquire();
 await f.lease.release();
 assert.equal(f.owner,null);
 assert.equal(f.calls.find(c=>c.path.endsWith('/release')).body.expected_lease_version,'1');
});
