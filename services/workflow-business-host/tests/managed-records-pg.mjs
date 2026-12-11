import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {readFileSync,realpathSync} from 'node:fs';
import {basename,join} from 'node:path';
import {tmpdir} from 'node:os';
import pg from 'pg';
import {createScopedRecordStore} from '../../phone-adb-controller/registered-activity/scoped-record-store.mjs';
import {readManagedReceipt} from '../../phone-adb-controller/registered-activity/record-receipts.mjs';
import {createRecordTools} from '../../phone-adb-controller/registered-activity/record-store-tools.mjs';

const dir=process.env.PGHOST;
assert.match(basename(dir),/^native-collection-test\.[A-Za-z0-9]+$/);
assert.equal(realpathSync(dir),join(realpathSync(tmpdir()),basename(dir)));
assert.equal(readFileSync(dir+'/fixture-owner','utf8'),process.env.FIXTURE_OWNER);
const pool=new pg.Pool({host:dir,database:'zenithjoy',user:'native_test'});
const tenant=randomUUID(),other=randomUUID(),run=randomUUID();
const policy={relation:'generic_fixture.records',scope:{tenant_id:'tenant_id'},key:['item_id'],fields:['body','phase'],
  update:{fields:['body','phase'],expected:['body','phase']}};
const context={tenant_id:tenant,run_id:run};
const original={item_id:'example',body:'first',phase:'pending'};
try {
  await pool.query('CREATE SCHEMA generic_fixture; CREATE TABLE generic_fixture.records(tenant_id uuid NOT NULL,item_id text NOT NULL,body text NOT NULL,phase text NOT NULL,PRIMARY KEY(tenant_id,item_id));');
  await pool.query('CREATE SCHEMA zenithjoy; CREATE TABLE zenithjoy.tenant_company_profiles(company_id uuid,tenant_id uuid,config_version int,config_status text,runtime_config jsonb);');
  const store=createScopedRecordStore(pool,policy,context);
  const wrongTenant=createScopedRecordStore(pool,policy,{...context,tenant_id:other});
  const insert=await store.insert(original);
  assert.equal(insert.inserted,true);
  assert.equal(insert.row.tenant_id,tenant);
  const replay=await store.insert({...original,body:'must not replace'});
  assert.equal(replay.inserted,false);
  assert.equal(replay.row.body,'first');
  assert.equal(await wrongTenant.read({item_id:'example'}),null);
  await assert.rejects(store.read({item_id:'example',tenant_id:other}),/record_fields/);
  const claim=await store.update({key:{item_id:'example'},expected:{body:'first',phase:'pending'},changes:{phase:'claimed'}});
  assert.equal(claim.updated,true);
  const stale=await store.update({key:{item_id:'example'},expected:{body:'first',phase:'pending'},changes:{phase:'forged'}});
  assert.equal(stale.updated,false);
  assert.equal(stale.row.phase,'claimed');
  let authorization=0;
  const revoke=createScopedRecordStore(pool,policy,context,{authorizeUpdate:async()=>{
    if(++authorization===2) throw Error('OWNER_REVOKED');
  }});
  await assert.rejects(revoke.update({key:{item_id:'example'},expected:{body:'first',phase:'claimed'},changes:{phase:'complete'}}),/OWNER_REVOKED/);
  assert.equal((await store.read({item_id:'example'})).phase,'claimed');
  const result={text:'same-run result'};
  const reference='native:'+randomUUID();
  const sha256=createHash('sha256').update(JSON.stringify(result)).digest('hex');
  const receipts=readManagedReceipt({audio:{reference,kind:'asr_transcribe',result,sha256}});
  assert.deepEqual(receipts({actionName:reference,kind:'asr_transcribe'}).result,result);
  assert.throws(()=>receipts({actionName:reference,kind:'company_snapshot'}),/record_receipt_scope/);
  result.text='tampered';
  assert.throws(()=>receipts({actionName:reference,kind:'asr_transcribe'}),/record_receipt_scope/);
  const raw=await pool.query('SELECT tenant_id,item_id,body,phase FROM generic_fixture.records');
  assert.deepEqual(raw.rows,[{tenant_id:tenant,item_id:'example',body:'first',phase:'claimed'}]);
  const workflowCalls=[];
  const sharedPool={query:pool.query.bind(pool),connect:pool.connect.bind(pool),end:async()=>{}};
  const invoke=createRecordTools({loadPool:async()=>sharedPool},{managedCompany:true});
  for (const [workflow,owner] of [['inventory_review',tenant],['translation_review',other]]) {
    const company=randomUUID(),task_id=randomUUID(),run_id=randomUUID();
    const companyContext={company_id:company,tenant_id:owner,line:'sample',verification:{policy_id:'policy',policy_version:1}};
    await pool.query('INSERT INTO zenithjoy.tenant_company_profiles VALUES($1,$2,1,\'enabled\',$3)',
      [company,owner,{policy_id:'policy',routing:{line_key:'sample'}}]);
    const identity={task_id,run_id};
    const binding={...identity,workflow,deadline_ms:Date.now()+30000,business:{},resource:{context:companyContext},
      record_stores:{entries:{operations:['read','insert'],policy}}};
    const call=(kind,input,extra={})=>invoke({kind,binding,identity,activityKey:'step',
      args:[JSON.stringify({record_resource:'entries',payload:input})],...extra});
    const item_id=workflow+'-item';
    assert.equal((await call('record_insert',{item_id,body:'observed',phase:'pending'})).inserted,true);
    assert.equal((await call('record_read',{item_id})).body,'observed');
    await assert.rejects(call('record_read',{item_id},{identity:{...identity,run_id:randomUUID()}}),/BUSINESS_IDENTITY/);
    const count=await pool.query('SELECT count(*)::int AS count FROM generic_fixture.records WHERE tenant_id=$1 AND item_id=$2',[owner,item_id]);
    assert.equal(count.rows[0].count,1);
    workflowCalls.push(workflow);
  }
  assert.deepEqual(workflowCalls,['inventory_review','translation_review']);
  console.log('通用记录真实 PG：插入、幂等、租户隔离、条件更新、撤权回滚和回执完整性通过');
} finally {await pool.end();}
