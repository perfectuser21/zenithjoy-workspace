import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdtempSync,rmSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createRequire} from 'node:module';
import {createOutreachHandlers} from '../leadgen-outreach.mjs';
import {createBoundStandaloneOutreach} from '../standalone-outreach-tools.mjs';

const require=createRequire(import.meta.url);
const route=require('../line-routes.js').routeOf('jinuo');
function fixture(mode){
 const home=mkdtempSync(join(tmpdir(),'outreach-mode-'));
 const profile='jinoshengyuan-work',sender='sender123',serial='SERIAL',run='fake104';
 const scope=mode==='exact'?{schema_version:1,record_id:'recEXACT123456',comment_id:'comment123',company_id:'company-test',source_run:'source102',mark_run:'mark103',target_douyin_id:'target123',line_key:'jinuo',run_tag:run,profile,serial}:null;
 const state={source_commit:'a'.repeat(40),account:sender,outreach_scope:scope,company_config:{company_id:'company-test',tenant_id:'tenant-test',version:1,product_ids:[],policy_id:'policy-test',runtime_config:{contact_rules:{ssot:'feishu',feishu_base:route.base,orders_table:route.lead,approved_scripts_table:route.script},platform_accounts:[{profile,verification_status:'verified',enabled:true,douyin_id:sender,device_serial:serial}]}}};
 const env={HOME:home,P:profile,SERIAL:serial,WFR_TAG:run,LEADGEN_LINE:'jinuo',LEADGEN_SEND:'1',LEADGEN_LIMIT:'1',LEADGEN_OUTREACH_MODE:mode,WFR_RUN_DIR:home};
 const rpc=async()=>({result:{line_key:'jinuo',profile,sender_douyin_id:sender,daily_cap:10,template:{id:'script-B',version:'B',message:'批准内容'}}});
 return {home,scope,state,env,rpc,clean:()=>rmSync(home,{recursive:true,force:true})};
}

test('104 exact 模式RPC若回错飞书记录，手机发送和额度写入前拒绝',async()=>{
 const f=fixture('exact');let phoneCalls=0;
 try{
  const handlers=createOutreachHandlers({env:f.env,state:f.state,rpc:f.rpc,phone:async()=>{phoneCalls++;},queue:async()=>[{id:'recOTHER123456',line_key:'jinuo',douyin_id:'target123',sender_douyin_id:'sender123',script_id:'script-B',script_version:'B',message:'批准内容'}]});
  await handlers.preflight();
  await assert.rejects(handlers.send_dm(),/OUTREACH_SCOPE_ORDER_MISMATCH/);
  assert.equal(phoneCalls,0);
 }finally{f.clean();}
});

test('104普通模式预检及空队列保持原skipped语义，不要求精确scope',async()=>{
 const f=fixture('company_queue');let input;
 try{
  const handlers=createOutreachHandlers({env:f.env,state:f.state,rpc:f.rpc,phone:async()=>{throw Error('手机不应执行');},queue:async(_op,request)=>{input=request;return [];}});
  await handlers.preflight();
  const result=await handlers.send_dm();
  assert.equal(result.status,'skipped');
  assert.equal(input.outreach_mode,'company_queue');
  assert.equal(input.outreach_scope,null);
 }finally{f.clean();}
});

test('104 现行话术变更后在领单和扣额度前拒绝旧批准正文',async()=>{
 const f=fixture('exact');
 const sender=f.state.account;
 const order=f.scope;
 const task='approved-task';
 const messageSha256=createHash('sha256').update('另一篇已批准正文').digest('hex');
 const operations=[];
 try{
  const tools=createBoundStandaloneOutreach({
   scope:{task_id:task,workflow_key:'douyin_lead_outreach',run_tag:order.run_tag,
    profile:order.profile,serial:order.serial,line:order.line_key,limit:1,source_commit:f.state.source_commit,
    company:f.state.company_config,expected_account:sender,outreach_scope:order,
    outreach_approval:{protocol:'standalone-outreach-approval/v1',task_id:task,record_id:order.record_id,
     sender_douyin_id:sender,target_douyin_id:order.target_douyin_id,message_sha256:messageSha256,
     expires_at:new Date(Date.now()+30_000).toISOString()}},
   environment:f.env,
   assertAuthority:async()=>{},
   rpc:async request=>{
    operations.push(request.request?.op??request.kind);
    if(request.kind==='queue')return {ok:true,result:f.state.company_config};
    if(request.kind==='outreach_policy')return f.rpc();
    throw Error('不应领取或准备原订单');
   },
   phone:async request=>{
    operations.push(request.command);
    assert.equal(request.command,'account-current');
    return {stdout:'douyin_id='+sender+'\n'};
   },
  });
  await assert.rejects(tools.call('business',{operation:'preflight'}),/OUTREACH_APPROVED_MESSAGE_MISMATCH/);
  assert.deepEqual(operations,['company_config','account-current','outreach_policy']);
  assert.equal(existsSync(join(f.home,'bin-harvest/state')),false);
 }finally{f.clean();}
});
