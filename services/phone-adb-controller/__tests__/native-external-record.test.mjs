import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {runBusinessRequest} from '../native-business-dispatch.mjs';

const routeGrant = {
  provider:'feishu',base:'appShared1',table:'tblOrders1',credential_alias:'central_identity',
  company_policy:'approved_orders',base_field:'base',table_field:'table',
  id_field:'order_reference',fields:{state:'状态',target:'目标编号',approval_version:'审批版本'},
  matches:{target:'expected_target'},
};
function fixture(workflow='receipt_verification') {
  const tenant_id=randomUUID(),company_id=randomUUID(),task_id=randomUUID(),run_id=randomUUID(),machine_id='fixture';
  const principal={tenant_id,task_id,run_id,machine_id};
  const company={company_id,tenant_id,line:'north-example',verification:{policy_id:'formal-34',policy_version:34}};
  const snapshot={company_id,tenant_id,config_status:'enabled',version:34,runtime_config:{
    routing:{line_key:company.line},policy_id:'formal-34',
    approved_orders:{status:'verified',ssot:'feishu',base:routeGrant.base,table:routeGrant.table},
  }};
  const scope={workflow,skillOnly:true,deadline:Date.now()+20000,
    business:{scope:{order_reference:'recOne0001',expected_target:'target-A'}},resource:{
      context:company,native_company_snapshots:{[workflow]:{fields:['runtime_config.approved_orders']}},
      native_external_record_reads:{[workflow]:{source_order:structuredClone(routeGrant)}},
    }};
  const request={operation:'external_record_read',input:{record_resource:'source_order',payload:{}}};
  const row={record_id:'recOne0001',fields:{'状态':'待处理','目标编号':[{text:'target-A'}],'审批版本':'r34',私密字段:'MASKED_SECRET'}};
  let alive=true,gets=0,sql=0;
  const deps={
    readScope:async (owner,mode)=>{
      assert.deepEqual(owner,principal);
      assert.deepEqual(mode,{deviceCapture:false,managedExternalRecordRead:true});
      return scope;
    },
    live:async ()=>{if(!alive)throw Error('OWNER_REVOKED');},
    connect:async ()=>({
      query:async (_query,args)=>{
        sql++;
        assert.deepEqual(args,[company_id,tenant_id,34,company.line,'formal-34']);
        return {rows:[{db:'zenithjoy',snapshot}]};
      },
      end:async()=>{},
    }),
    openExternalRecords:async (_context,route,deadline)=>{
      assert.deepEqual(route,{account:routeGrant.credential_alias,base:routeGrant.base,lead:routeGrant.table});
      assert.equal(deadline,scope.deadline);
      return {get:async id=>{gets++;assert.equal(id,'recOne0001');return row;}};
    },
  };
  return {request,principal,scope, deps,row,snapshot,counts:()=>({gets,sql}),revoke:()=>{alive=false;}};
}

test('独立 Workflow 仅可读同一原记录与已批准字段，并得到读回指纹', async ()=>{
  for(const workflow of ['receipt_verification','shipment_review']){
    const f=fixture(workflow);
    const result=await runBusinessRequest({principal:f.principal,request:f.request},f.deps);
    assert.equal(result.record_id,'recOne0001');
    assert.equal(result.task_id,f.principal.task_id);
    assert.equal(result.run_id,f.principal.run_id);
    assert.equal(result.company_id,f.snapshot.company_id);
    assert.deepEqual(result.fields,{state:'待处理',target:'target-A',approval_version:'r34'});
    assert.match(result.readback_sha256,/^[0-9a-f]{64}$/);
    assert.equal(result.capability,'read_only');
    assert.doesNotMatch(JSON.stringify(result),/MASKED_SECRET|central_identity|appShared1|tblOrders1/);
    assert.deepEqual(f.counts(),{gets:1,sql:2});
  }
});

test('外部资源拒绝错单、无权限、错政策或撤权，绝无外部写入口', async ()=>{
  const call=(f,request=f.request,deps=f.deps)=>runBusinessRequest({principal:f.principal,request},deps);
  const forged=fixture();
  await assert.rejects(call(forged,{...forged.request,input:{record_resource:'source_order',payload:{record_id:'recOther01'}}}),/INPUT_FIELDS/);
  await assert.rejects(call(forged,{...forged.request,operation:'external_record_update'},{...forged.deps,readScope:async()=>forged.scope}),/LEGACY_OPERATION/);
  assert.deepEqual(forged.counts(),{gets:0,sql:0});
  const misbound=fixture();
  misbound.snapshot.runtime_config.approved_orders.table='tblWrong01';
  await assert.rejects(call(misbound),/EXTERNAL_RECORD_COMPANY_ROUTE/);
  assert.equal(misbound.counts().gets,0);
  const wrong=fixture();
  wrong.row.fields['目标编号']='different-target';
  await assert.rejects(call(wrong),/EXTERNAL_RECORD_SCOPE/);
  const revoked=fixture();
  await assert.rejects(call(revoked,revoked.request,{...revoked.deps,openExternalRecords:async()=>({
    get:async()=>{revoked.revoke();return revoked.row;},
  })}),/OWNER_REVOKED/);
});
