import assert from 'node:assert/strict';
import test from 'node:test';
import { runBusinessRequest } from '../native-business-dispatch.mjs';
import { readNativeRecord } from '../native-record-read.mjs';

const principal={task_id:'aaa',run_id:'bbb',machine_id:'mac',tenant_id:'ccc'};
const request={operation:'discover',input:{}};
const scope={workflow:'douyin_video_discovery',business:{keyword:'手机'},resource:{context:{}},deadline:Date.now()+30000};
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

test('原生业务入口按冻结授权调用通用只读，并在返回前再次核对任务', async () => {
  const {deps, events} = fixture();
  const managed = {...scope, workflow: 'douyin_video_processing'};
  const input = {record_resource: 'collection', payload: {store: 'committed_comment', id: 'row'}};
  deps.readScope = async (owner, mode) => {
    assert.equal(owner, principal);
    assert.deepEqual(mode, {deviceCapture: false, managedRecordRead: true});
    return managed;
  };
  deps.readRecord = async (bound, owner, body) => {
    assert.equal(bound, managed);
    assert.equal(owner, principal);
    assert.equal(body, input);
    events.push('read');
    return {id: 'row'};
  };
  deps.collection = {perform: async () => assert.fail('不能经过旧业务操作')};
  assert.deepEqual(await runBusinessRequest({principal, request: {operation: 'record_read', input}}, deps), {id: 'row'});
  assert.deepEqual(events, ['live', 'live', 'read', 'live']);
});

test('通用记录只读发生撤权后不返回数据库结果', async () => {
  const {deps} = fixture();
  let checks = 0;
  deps.live = async () => {
    if (++checks === 3) throw Error('OWNER_REVOKED');
  };
  deps.readRecord = async () => ({id: 'row'});
  await assert.rejects(runBusinessRequest({principal, request: {operation: 'record_read', input: {}}}, deps), /OWNER_REVOKED/);
});

test('读取后的最后一次任务核对期间发生撤权，仍拒绝返回记录', async () => {
  const {deps} = fixture();
  let reads = 0;
  let owned = true;
  deps.readScope = async () => {
    if (++reads === 3) owned = false;
    return scope;
  };
  deps.live = async () => {
    if (!owned) throw Error('OWNER_REVOKED');
  };
  deps.readRecord = async () => ({id: 'row'});
  await assert.rejects(runBusinessRequest({principal, request: {operation: 'record_read', input: {}}}, deps), /OWNER_REVOKED/);
});

test('通用记录不得在本轮业务截止后返回，即使宿主仍在收尾期', async () => {
  const {deps} = fixture();
  const expiredScope = {...scope, deadline: Date.now() - 1000};
  deps.readScope = async () => expiredScope;
  deps.readRecord = async () => ({id: 'row'});
  await assert.rejects(runBusinessRequest({principal, request: {operation: 'record_read', input: {}}}, deps), /BUSINESS_DEADLINE/);
});

test('通用只读只将宿主声明的记录资源与冻结身份传给现有数据库能力', async () => {
  const grant = {operations: ['read'], policy: {relation: 'inventory.items'}};
  const bound = {
    workflow: 'inventory_check', deadline: Date.now()+10000, business: scope.business,
    resource: {native_record_reads: {inventory_check: {items: grant}}},
  };
  const input = {record_resource: 'items', payload: {id: 'item'}};
  let calls = 0;
  const options = {invoke: async request => {
    calls++;
    assert.equal(request.kind, 'record_read');
    assert.equal(request.identity.task_id, principal.task_id);
    assert.equal(request.identity.run_id, principal.run_id);
    assert.equal(request.binding.business, bound.business);
    assert.deepEqual(request.binding.record_stores, {items: grant});
    assert.deepEqual(JSON.parse(request.args[0]), input);
    return {id:'item'};
  }};
  assert.deepEqual(await readNativeRecord(bound, principal, input, options), {id:'item'});
  await assert.rejects(readNativeRecord({...bound,workflow: 'another_workflow'}, principal, input, options), /RECORD_READ_GRANT/);
  await assert.rejects(readNativeRecord(bound, principal, {...input,record_resource:'foreign'}, options), /RECORD_READ_GRANT/);
  await assert.rejects(readNativeRecord(bound, principal, {...input,tenant_id:'another'}, options), /INPUT_FIELDS/);
  assert.equal(calls,1);
});

test('不同 Workflow 共用同一个记录接口，由声明确定实际数据源', async () => {
  const policies = {
    inventory_check: {entries: {operations: ['read'], policy: {relation: 'inventory.items'}}},
    translation_review: {entries: {operations: ['read'], policy: {relation: 'translation.revisions'}}},
  };
  const input = {record_resource: 'entries', payload: {id: 'same-id'}};
  const sources = [];
  const deps = {
    ...fixture().deps,
    collection: {perform: async () => assert.fail('通用接口不得调用专用业务执行层')},
    readRecord: (bound, caller, request) => readNativeRecord(bound, caller, request, {
      invoke: async ({binding}) => {
        const source = binding.record_stores.entries.policy.relation;
        sources.push(source);
        return {source};
      },
    }),
  };
  for (const workflow of Object.keys(policies)) {
    deps.readScope = async () => ({
      ...scope,
      workflow,
      resource: {native_record_reads: policies},
    });
    const result = await runBusinessRequest({principal, request: {operation: 'record_read', input}}, deps);
    assert.deepEqual(result, {source: policies[workflow].entries.policy.relation});
  }
  assert.deepEqual(sources, ['inventory.items', 'translation.revisions']);
});

test('通用记录插入使用宿主记录授权，并在提交前复核身份', async () => {
  const {deps,events}=fixture();
  const managed={...scope,workflow:'inventory_check'};
  const input={record_resource:'items',payload:{sku:'A-1',label:'Item'}};
  deps.readScope=async (owner,mode)=>{
    assert.equal(owner,principal);
    assert.deepEqual(mode,{deviceCapture:false,managedRecordInsert:true});
    return managed;
  };
  deps.insertRecord=async (bound,owner,body,{authorizeInsert})=>{
    assert.equal(bound,managed);
    assert.equal(owner,principal);
    assert.equal(body,input);
    await authorizeInsert();
    events.push('insert');
    await authorizeInsert();
    return {inserted:true,row:input.payload};
  };
  const response=await runBusinessRequest({principal,request:{operation:'record_insert',input}},deps);
  assert.deepEqual(response,{inserted:true,row:input.payload});
  assert.deepEqual(events,['live','live','live','insert','live','live']);
});

test('资源自描述只投影本 Workflow 已授权的调用形状', async () => {
  const {deps} = fixture();
  const managed = {...scope, workflow:'archive_curation', deadline:Date.now()+30000, resource:{
    context:{credentials:'private-token', adb_host_config:'/private/adb', adb_host_config_sha256:'1'.repeat(64)},
    native_record_inserts:{archive_curation:{collection:{
      operations:['insert'], by_store:{entries:{operations:['insert'],
        policy:{relation:'archive.entries',scope:{tenant_id:'tenant_id'},key:['id'],fields:['title','evidence']},
        evidence:{column:'evidence',formats:{xml:'tree',png:'screenshot'}},
      }, denied:{operations:['read'],policy:{relation:'archive.denied'}}}},
    }, foreign:{all:{operations:['insert'],policy:{relation:'other.hidden',key:['id'],fields:['value']}}}},
    native_company_snapshots:{archive_curation:{fields:['wiki.products']}},
  }};
  const call = input => runBusinessRequest({principal,request:{operation:'describe',input}}, deps);
  deps.readScope=async (identity,mode)=>{
    assert.equal(identity,principal);
    assert.deepEqual(mode,{deviceCapture:false,managedDescribe:true});
    return managed;
  };
  deps.connect=async()=>assert.fail('描述不查询数据库');
  const result = await call({});
  assert.deepEqual(result,{protocol:'foundation-business-capabilities/v1',operations:{
    record_insert:[{record_resource:'collection',stores:[{store:'entries',relation:'archive.entries',
      key:['id'],fields:['title','evidence'],payload_keys:['store','record','evidence'],evidence_formats:['xml','png']}]}],
    company_snapshot:{fields:['wiki.products']},capture_adb_original:{formats:['xml','png']},
  }});
  assert.doesNotMatch(JSON.stringify(result),/tenant_id|private-token|\/private\/adb|foreign|denied/);
  await assert.rejects(call({workflow:'foreign'}),/BUSINESS_INPUT_FIELDS/);
  const old=deps.readScope;
  let attempts=0;
  deps.readScope=async (...args)=>++attempts===1 ? old(...args) : {...managed,resource:{}};
  await assert.rejects(call({}),/SCOPE_CHANGED/);
});

test('纯 Skill 开启后旧 Workflow 执行器无法被调用，已有历史单仍兼容', async () => {
  const {deps, events} = fixture();
  deps.readScope = async () => ({...scope,skillOnly:true});
  await assert.rejects(runBusinessRequest({principal,request},deps), /BUSINESS_LEGACY_OPERATION/);
  await assert.rejects(runBusinessRequest({principal},{...deps,readOnly:true}), /BUSINESS_LEGACY_OPERATION/);
  assert.ok(!events.includes('write') && !events.includes('close'));
  deps.readScope = async () => scope;
  assert.deepEqual(await runBusinessRequest({principal,request},deps), {count:1});
});

test('纯 Skill 通过通用宿主执行授权交付、字段和原单读回', async () => {
  const {deps} = fixture();
  const scoped = {...scope, workflow:'parcel_inspection', skillOnly:true, resource:{
    native_outbox_deliveries:{
      parcel_inspection:{parcels:{delivery:{},external_route:{account:'hidden-account',base:'hidden-base',lead:'hidden-table'}}},
      another_workflow:{foreign:{}},
    },
  }};
  deps.readScope=async (_,mode)=>{
    assert.deepEqual(mode,{deviceCapture:false,managedDescribe:true});
    return scoped;
  };
  const {operations}=await runBusinessRequest({principal,request:{operation:'describe',input:{}}},deps);
  assert.deepEqual(operations,{
    outbox_fields:[{delivery_resource:'parcels',payload_keys:[]}],
    outbox_deliver:[{delivery_resource:'parcels',payload_keys:['key','outbox_id','payload_sha256','qualification_status','fields']}],
    outbox_read:[{delivery_resource:'parcels',payload_keys:[]}],
  });
  assert.doesNotMatch(JSON.stringify(operations),/hidden|foreign/);
  deps.readScope = async (owner,mode) => {
    assert.equal(owner,principal);
    assert.deepEqual(mode,{deviceCapture:false,managedOutbox:true});
    return scoped;
  };
  deps.invokeOutbox = async (bound,owner,request,{authorize}) => {
    assert.equal(bound,scoped);
    assert.equal(owner,principal);
    await authorize();
    return {operation:request.operation};
  };
  for (const operation of ['outbox_fields','outbox_deliver','outbox_read']) {
    const request={operation,input:{delivery_resource:'parcels',payload:{}}};
    assert.deepEqual(await runBusinessRequest({principal,request},deps),{operation});
  }
});
