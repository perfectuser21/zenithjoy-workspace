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

test('登记配送只向本轮 Agent 明确选定的原单提交完整字段', async () => {
  const {readFileSync} = await import('node:fs');
  const {createOutboxDeliveryTool} = await import('../registered-activity/outbox-delivery-tools.mjs');
  const {deliveryDigest} = await import('../registered-activity/outbox-delivery.mjs');
  const {parse} = await import('yaml');
  const contract = parse(readFileSync(new URL('../../../product-map/contracts/douyin_comment_scoring.yaml', import.meta.url), 'utf8'));
  const company = 'a0000000-0000-4000-8000-000000000001';
  const tenant = 'a0000000-0000-4000-8000-000000000002';
  const run = 'a0000000-0000-4000-8000-000000000003';
  const comment = 'a0000000-0000-4000-8000-000000000004';
  const payload = {nickname:'小林',target_douyin_id:'fixture-103',profile_url:'https://example.invalid/u/103',
    comment_body:'现场原评论',source_video_url:'https://example.invalid/v/103'};
  const row = {id:'outbox-103',run_tag:run,comment_id:comment,
    payload,payload_sha256:deliveryDigest(payload),state:'pending',fields:null,fields_sha256:null,feishu_record_id:null,attempted_at:null};
  const c = {company_id:company,tenant_id:tenant,line:'yuesheng',verification:{policy_id:'fixture',policy_version:3}};
  const binding = {task_id:company,run_id:run,deadline_ms:Date.now()+60000,resource:{context:c},
    business:{scope:{comment_ids:[comment]}},record_stores:contract.implementation.foundation_registration.record_stores};
  const fields = {'抖音获客-线索表':payload.nickname,'抖音昵称':payload.nickname,'抖音号':payload.target_douyin_id,
    '主页链接':payload.profile_url,'原始评论':payload.comment_body,'评论作品视频链接':payload.source_video_url,
    '状态':'待触达','发送状态':'未发送','搜索账号':'池转入(自动判定)','IP属地':'测试地区'};
  const proposal = {key:{comment_id:comment},outbox_id:row.id,payload_sha256:row.payload_sha256,
    fields};
  const posted = [];
  const invoke = createOutboxDeliveryTool({
    loadPool:async()=>({end:async()=>{},async query(sql,params) {
      if (sql.includes('tenant_company_profiles')) return {rows:[{db:'zenithjoy',company_id:company,tenant_id:tenant,version:3,policy_id:'fixture'}]};
      assert.deepEqual(params.slice(0,2),['yuesheng',comment]);
      if (sql.startsWith('UPDATE ')) {
        const assignments=sql.split(' SET ')[1].split(' WHERE ')[0];
        for (const [,column,position] of assignments.matchAll(/"(\w+)" = \$(\d+)/g)) row[column]=params[Number(position)-1];
      }
      return {rows:[structuredClone(row)]};
    }}),
    lock:async (_line,fn)=>fn(),
    openOrders:async()=>({all:async()=>posted,fields:async()=>[...Object.keys(fields),'越权列','合规核验状态'].map(field_name=>({field_name,type:1})),
      post:async fields=>{posted.push({record_id:'recTest103',fields});}}),
  });
  const call = (kind,input,activityKey='mark_leads')=>invoke({kind,activityKey,binding,identity:{task_id:company,run_id:run},args:[JSON.stringify(input)]});
  const omitted={...fields}; delete omitted['主页链接'];
  for (const invalid of [
    {fields:{'IP属地':'测试地区'}},{...proposal,key:{comment_id:'other'}},{...proposal,outbox_id:'other'},
    {...proposal,payload_sha256:'0'.repeat(64)},
    {...proposal,fields:omitted},{...proposal,fields:{...fields,'抖音号':'other'}},
    {...proposal,fields:{...fields,'发送状态':'已发送'}},{...proposal,fields:{...fields,'越权列':'x'}},
    {...proposal,fields:{...fields,'合规核验状态':'自报'}},
  ]) await assert.rejects(call('outbox_deliver',invalid));
  assert.equal(posted.length,0);
  const listed=await call('outbox_fields',{},'scoring');
  assert.deepEqual(listed.fields.map(f=>f.name).sort(),Object.keys(fields).sort());
  assert.deepEqual(await call('outbox_deliver',proposal),{state:'confirmed',feishu_record_id:'recTest103'});
  assert.equal((await call('outbox_deliver',proposal,'scoring')).state,'confirmed');
  assert.equal(posted.length,1);
  assert.deepEqual(posted[0].fields,{...fields,'合规核验状态':'[103 bridge:'+row.id+':'+row.payload_sha256+']'});
});

test('revocation after PostgreSQL reservation cannot reach external create or reopen the attempt', async () => {
  let row={state:'pending',fields:null,fields_sha256:null,external_id:null};
  let alive=true, creates=0, reads=0;
  const store={
    read:async()=>structuredClone(row),
    async update({changes}) {
      row={...row,...changes};
      alive=false;
      return {updated:true,row:structuredClone(row)};
    },
  };
  const external={find:async()=>{reads++;return {matches:[],duplicates:[]};},create:async()=>{creates++;}};
  const authorize=async()=>{if(!alive) throw Error('owner revoked');};
  const input={store,key:{id:'one'},fields:{name:'sample'},external,idField:'external_id',authorize};
  await assert.rejects(deliverOnce(input),/owner revoked/);
  assert.equal(row.state,'attempted');
  assert.equal(reads,1);
  assert.equal(creates,0);
  alive=true;
  assert.equal((await deliverOnce(input)).state,'unknown');
  assert.equal(creates,0);
});

test('通用交付使用显式凭据路径，不从业务环境变量取本次身份', async () => {
  const {readFileSync} = await import('node:fs');
  const {createRequire} = await import('node:module');
  const require = createRequire(import.meta.url);
  const {orderClient} = require('../order-record-client.js');
  const reads=[];
  const api=await orderClient({account:'example',base:'base',lead:'tblTest'}, {
    credentialsPath:'/private/generic.json', env:{LEADGEN_FEISHU_CREDENTIALS:'/private/old.json'},
    read:(path)=>{reads.push(path);return JSON.stringify({example:{appId:'fixture',appSecret:'fixture'}});},
    fetcher:async()=>({ok:true,json:async()=>({code:0,tenant_access_token:'fixture'})}),
  });
  assert.ok(api);assert.deepEqual(reads,['/private/generic.json']);
  await assert.rejects(orderClient({account:'example',base:'base',lead:'tblTest'}, {env:{LEADGEN_FEISHU_CREDENTIALS:'/private/old.json'}, read:()=>JSON.stringify({example:{appId:'fixture',appSecret:'fixture'}}),fetcher:async()=>({ok:true,json:async()=>({code:0,tenant_access_token:'fixture'})})}), /CREDENTIALS_PATH_REQUIRED/);
  for(const file of ['native-outbox-delivery.mjs','native-external-record.mjs','registered-activity/order-record-access.mjs','order-record-client.js']) {
    const source=readFileSync(new URL('../'+file,import.meta.url),'utf8');
    assert.doesNotMatch(source,/LEADGEN_FEISHU_CREDENTIALS/);
    assert.match(source,/credentialsPath/);
  }
});
