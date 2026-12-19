import test from 'node:test';
import assert from 'node:assert/strict';
import {runBusinessRequest} from '../native-business-dispatch.mjs';

const principal={task_id:'11111111-1111-4111-8111-111111111111',run_id:'22222222-2222-4222-8222-222222222222',tenant_id:'33333333-3333-4333-8333-333333333333',machine_id:'managed-test-worker'};
const input={action_resource:'dispatch',source_version_sha256:'d'.repeat(64)};
const grant=quota_namespace=>({quota_namespace,prepared_relation:'fixture.prepared_actions',quota_relation:'fixture.action_quota',time_zone:'Asia/Shanghai',source_fields:['record_id'],account_field:'account'});
function fixture(workflow, overrides={}) {
  const events=[];
  const scope={workflow,skillOnly:true,deadline:Date.now()+60000,resource:{
    native_action_reservations:{dispatch_asset:{dispatch:grant('dispatch')},process_return:{returns:grant('returns')}},
  },...overrides};
  const deps={
    async live(){events.push('live');},
    async readScope(identity,mode){assert.equal(identity,principal);events.push(mode);return scope;},
    handlers:new Map([[workflow,{perform:async()=>assert.fail('通用占位不得调用专属执行器')}]]),
  };
  const call=(operation, body=input)=>runBusinessRequest({principal,request:{operation,input:body}},deps);
  return {scope,deps,events,call};
}

test('纯 Skill 经通用入口登记持久占位且每次写之前应复核原本任务身份',async()=>{
  const state=fixture('dispatch_asset');
  state.deps.invokeActionReservation=async (scope,owner,request,{authorize})=>{
    assert.equal(scope,state.scope);
    assert.equal(owner,principal);
    assert.deepEqual(request,{operation:'action_reserve',input});
    await authorize();
    await authorize();
    return {reservation_id:'one',first_attempt:true};
  };
  assert.deepEqual(await state.call('action_reserve'),{reservation_id:'one',first_attempt:true});
  assert.ok(state.events.includes('live'));
  assert.ok(state.events.some(value=>value.managedActionReservation===true));
});

test('通用读回只调用受限能力并拒绝运行中已撤权的回执',async()=>{
  const state=fixture('process_return');
  let live=true;
  state.deps.live=async()=>assert.ok(live,'受管 Agent 已撤权');
  state.deps.invokeActionReservation=async (_scope,_principal,request,{authorize})=>{
    assert.equal(request.operation,'action_reservation_read');
    await authorize();
    live=false;
    return {reservation_id:'one',first_attempt:false};
  };
  await assert.rejects(state.call('action_reservation_read',{...input,action_resource:'returns'}),/已撤权/);
});

test('资源发现只显示本 Workflow 能用的原子占位和只读读回形状',async()=>{
  for(const [workflow,resource] of [['dispatch_asset','dispatch'],['process_return','returns']]) {
    const {call}=fixture(workflow);
    const response=await call('describe',{});
    const expected=[{action_resource:resource,payload_keys:['action_resource','source_version_sha256']}];
    assert.deepEqual(response.operations.action_reserve,expected);
    assert.deepEqual(response.operations.action_reservation_read,expected);
  }
});
