import assert from 'node:assert/strict';
import test from 'node:test';
import { runBusinessRequest } from '../native-business-dispatch.mjs';

const principal={task_id:'aaa',run_id:'bbb',machine_id:'mac',tenant_id:'ccc'};
const request={operation:'discover',input:{}};
const scope={workflow:'douyin_video_discovery',business:{keyword:'手机'},resource:{context:{}}};
const fixture=()=> {
  const events=[];
  const db={end:async()=>events.push('close')};
  const deps={
    readScope:async()=>scope, connect:async()=>db, live:async()=>events.push('live'),
    handlers:new Map([[scope.workflow, {
      perform:async(p,ctx,f,o,r,{revalidate})=>{
        assert.equal(p,db);assert.equal(ctx,scope.resource.context);assert.deepEqual(r,request);
        await revalidate();events.push('write');return {count:1};
      },
      read:async()=>({task_id:principal.task_id,run_id:principal.run_id,verified:true,internal_id:'secret-receipt'})
    }]])
  };
  return {events,deps};
};
test('业务写操作使用原单路由与宿主连接，再次核对任务后执行', async()=>{
  const {events,deps}=fixture();
  assert.deepEqual(await runBusinessRequest({principal,request},deps),{count:1});
  assert.deepEqual(events,['live','live','write','close']);
});
test('只读核验只返回摘要，拒绝错单并释放数据库连接',async()=>{
  const {deps,events}=fixture();
  const result=await runBusinessRequest({principal},{...deps,readOnly:true});
  assert.match(result.evidence[0].ref,/^business-readback:sha256:[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(result).includes('secret'));
  deps.handlers.get(scope.workflow).read=async()=>({verified:true,task_id:'other',run_id:'bbb'});
  await assert.rejects(runBusinessRequest({principal},{...deps,readOnly:true}));
  assert.deepEqual(events,['close','close']);
});
test('原单重读变化、伪注入来源、跨路由都终止',async()=>{
  const {deps,events}=fixture();let i=0;
  deps.readScope=async()=>++i===1?scope:{...scope,business:{}};
  await assert.rejects(runBusinessRequest({principal,request},deps));
  await assert.rejects(runBusinessRequest({principal,request,workflow:scope.workflow},deps));
  deps.readScope=async()=>({...scope,workflow:'bogus'});
  await assert.rejects(runBusinessRequest({principal,request},deps));
  assert.ok(!events.includes('write'));
});
test('原始设备观察只调用一次采集，不启动业务事务，每次验证仍使用原单',async()=>{
  const {deps}=fixture();
  const events=[];
  const deviceScope={...scope,workflow:'inventory_check',deadline:Date.now()+30000};
  deps.readScope=async(o,mode)=>{assert.equal(o,principal);assert.deepEqual(mode,{deviceCapture:true});return deviceScope;};
  deps.connect=async()=>assert.fail('设备读操作无数据库');
  deps.capture=async(ctx,o,i,{revalidate,deadline})=>{
    assert.equal(ctx,scope.resource.context);assert.equal(deadline,deviceScope.deadline);assert.equal(o,principal);
    await revalidate();events.push(i.format);return {reference:'original'};
  };
  const receipt=await runBusinessRequest({principal,request:{operation:'capture_adb_original',input:{format:'xml'}}},deps);
  assert.deepEqual(receipt,{reference:'original'});assert.deepEqual(events,['xml']);
});
