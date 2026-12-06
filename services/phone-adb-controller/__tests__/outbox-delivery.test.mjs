import assert from 'node:assert/strict';
import test from 'node:test';
import {deliverOnce} from '../registered-activity/outbox-delivery.mjs';

test('unknown external creation is never repeated and can be recovered by exact readback', async () => {
  let row={state:'pending',fields:null,fields_sha256:null,external_id:null};
  const store={read:async()=>structuredClone(row), async update({expected,changes}){
    if(!Object.entries(expected).every(([key,value])=>JSON.stringify(row[key])===JSON.stringify(value))){
      return {updated:false,row:structuredClone(row)};
    }
    row={...row,...changes};return {updated:true,row:structuredClone(row)};
  }};
  const fields={marker:'stable-action-1',name:'sample'};
  let sends=0, external=null;
  const externalApi={
    find:async()=>({matches:external?[external]:[],duplicates:[]}),
    create:async value=>{sends++;external={id:'external-1',fields:value};throw Error('reply lost');},
  };
  const args={store,key:{id:'one'},fields,external:externalApi,idField:'external_id'};
  const found=await deliverOnce(args);
  assert.equal(found.state,'confirmed');
  assert.equal(sends,1);
  assert.equal((await deliverOnce(args)).external_id,'external-1');
  assert.equal(sends,1);
  await assert.rejects(deliverOnce({...args,fields:{...fields,name:'changed'}}),/delivery_fields/);
  assert.equal(sends,1);
});

test('an attempted slot without a readback stays unknown without a duplicate call', async () => {
  let row={state:'pending',fields:null,fields_sha256:null,external_id:null};
  const store={read:async()=>structuredClone(row),async update({changes}){
    row={...row,...changes};return {updated:true,row:structuredClone(row)};
  }};
  let creates=0;
  const external={find:async()=>({matches:[],duplicates:[]}),create:async()=>{creates++;throw Error('offline');}};
  const input={store,key:{id:'one'},fields:{name:'sample'},external,idField:'external_id'};
  assert.equal((await deliverOnce(input)).state,'unknown');
  assert.equal((await deliverOnce(input)).state,'unknown');
  assert.equal(creates,1);
  assert.equal(row.state,'attempted');
});
