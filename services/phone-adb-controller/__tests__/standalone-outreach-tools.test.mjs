import test from 'node:test';
import assert from 'node:assert/strict';
import {createStandaloneOutreachTools} from '../standalone-outreach-tools.mjs';

function fixture({approved=true,sendError}={}){
 const calls=[];
 const result={preflight:{outreach_policy_verified:1},send_dm:{sent:1},write_back:{written:1}};
 const handlers=Object.fromEntries(Object.keys(result).map(step=>[step,async()=>{
  calls.push(step);
  if(step==='send_dm'&&sendError)throw sendError;
  return result[step];
 }]));
 return {calls,tools:createStandaloneOutreachTools({handlers,approved,assertAuthority:async()=>calls.push('guard')})};
}

test('104 uses only the bound steps and rejects out-of-order or model-provided order fields',async()=>{
 const {tools,calls}=fixture();
 await assert.rejects(tools('business',{operation:'send_dm'}),/OUTREACH_STEP_ORDER/);
 await assert.rejects(tools('business',{operation:'preflight',input:{order_id:'another'}}),/OUTREACH_TOOL_INPUT/);
 assert.deepEqual(calls,[]);
 assert.deepEqual(await tools('business',{operation:'preflight'}),{outreach_policy_verified:1});
 assert.deepEqual(await tools('business',{operation:'send_dm'}),{sent:1});
 assert.deepEqual(await tools('business',{operation:'write_back'}),{written:1});
 await assert.rejects(tools('business',{operation:'send_dm'}),/OUTREACH_STEP_ORDER/);
 assert.deepEqual(calls,['guard','preflight','guard','guard','send_dm','guard','guard','write_back','guard']);
});

test('104 rejects missing approval and never repeats a possibly transmitted send',async()=>{
 const rejected=fixture({approved:false});
 await rejected.tools('business',{operation:'preflight'});
 await assert.rejects(rejected.tools('business',{operation:'send_dm'}),/OUTREACH_SEND_NOT_APPROVED/);
 assert.equal(rejected.calls.includes('send_dm'),false);
 const unknown=fixture({sendError:Error('reply lost')});
 await unknown.tools('business',{operation:'preflight'});
 await assert.rejects(unknown.tools('business',{operation:'send_dm'}),/reply lost/);
 await assert.rejects(unknown.tools('business',{operation:'send_dm'}),/OUTREACH_STEP_ORDER/);
 assert.equal(unknown.calls.filter(step=>step==='send_dm').length,1);
});

test('104 preflight reads only the bound company and verified native account and exposes no send when approval is absent',async()=>{
 const {createBoundStandaloneOutreach}=await import('../standalone-outreach-tools.mjs');
 const calls=[],scope={task_id:'task',run_tag:'run104',workflow_key:'douyin_lead_outreach',profile:'cloud-phone-test',serial:'PHONE',line:'yuesheng',limit:1,
  source_commit:'a'.repeat(40),expected_account:'sender',company:{company_id:'company',tenant_id:'tenant',version:7,policy_id:'fixed'},
  outreach_scope:{schema_version:1,record_id:'recExample1',comment_id:'comment',company_id:'company',source_run:'source',mark_run:'mark',
    target_douyin_id:'target',line_key:'yuesheng',run_tag:'run104',profile:'cloud-phone-test',serial:'PHONE'}};
 const config={...scope.company,runtime_config:{platform_accounts:[{profile:scope.profile,douyin_id:'sender',device_serial:'PHONE',verification_status:'verified',enabled:true}]}};
 const adapter=createBoundStandaloneOutreach({scope,environment:{LEADGEN_SEND:'1'},assertAuthority:async()=>{},
  rpc:async request=>{calls.push(request.request.op);return {ok:true,result:config};},
  phone:async request=>{calls.push(request.command);return {stdout:'douyin_id=sender\n'};},
  makeHandlers:({env,state})=>({preflight:async()=>{assert.equal(env.LEADGEN_SEND,'0');assert.equal(state.account,'sender');return {outreach_policy_verified:1};},send_dm:async()=>{throw Error('UNREACHABLE');},write_back:async()=>{}}),
 });
 assert.equal((await adapter.call('business',{operation:'preflight'})).outreach_policy_verified,1);
 await assert.rejects(adapter.call('business',{operation:'send_dm'}),/OUTREACH_SEND_NOT_APPROVED/);
 assert.deepEqual(calls,['company_config','account-current']);
});

test('104 verifies an exact approved body at the provider before native send',async()=>{
 const {createBoundStandaloneOutreach}=await import('../standalone-outreach-tools.mjs');
 const {createHash}=await import('node:crypto');
 const approvedText='approved only';
 const confirmedSend={sent:1,outcome:'sent',message_delta_verified:1};
 const digest=createHash('sha256').update(approvedText).digest('hex');
 const scope={task_id:'task',run_tag:'run104',workflow_key:'douyin_lead_outreach',profile:'cloud-phone-test',serial:'PHONE',line:'yuesheng',limit:1,
  source_commit:'a'.repeat(40),expected_account:'sender',company:{company_id:'company',tenant_id:'tenant',version:7,policy_id:'fixed'},
  outreach_scope:{schema_version:1,record_id:'recExample1',comment_id:'comment',company_id:'company',source_run:'source',mark_run:'mark',
   target_douyin_id:'target',line_key:'yuesheng',run_tag:'run104',profile:'cloud-phone-test',serial:'PHONE'},
  outreach_approval:{protocol:'standalone-outreach-approval/v1',task_id:'task',record_id:'recExample1',sender_douyin_id:'sender',
   target_douyin_id:'target',message_sha256:digest,expires_at:new Date(Date.now()+30000).toISOString()}};
 const config={...scope.company,runtime_config:{platform_accounts:[{profile:scope.profile,douyin_id:'sender',device_serial:'PHONE',verification_status:'verified',enabled:true}]}};
 for(const text of [approvedText,'unapproved text']){
  const actions=[];
  const tools=createBoundStandaloneOutreach({scope,environment:{},assertAuthority:async()=>{},
   rpc:async()=>({ok:true,result:config}),
   phone:async request=>{actions.push(request.command);return {stdout:'douyin_id=sender\n'};},
   makeHandlers:({phone})=>({preflight:async()=>({outreach_policy_verified:1}),
    send_dm:async()=>{await phone('private-message-send','sender','target',Buffer.from(text).toString('base64'));return confirmedSend;},
    write_back:async()=>({written:1,outreach_readback_failures:0})}),
  });
  await tools.call('business',{operation:'preflight'});
  assert.equal(tools.readEvidence(),null);
  if(text===approvedText){
   assert.deepEqual(await tools.call('business',{operation:'send_dm'}),confirmedSend);
   assert.equal(tools.readEvidence(),null);
   await tools.call('business',{operation:'write_back'});
   assert.deepEqual(tools.readEvidence(),{order_id:scope.outreach_scope.record_id,message_sha256:digest});
  }else {
   await assert.rejects(tools.call('business',{operation:'send_dm'}),/OUTREACH_APPROVED_MESSAGE_MISMATCH/);
   assert.equal(tools.readEvidence(),null);
  }
  assert.deepEqual(actions,text===approvedText?['account-current','private-message-send']:['account-current']);
 }
});

test('public 104 RPC only permits approved mutations on its frozen exact order',async()=>{
 const {assertStandaloneOutreachRequest}=await import('../public-domain-pg.mjs');
 const order={record_id:'recExample1',target_douyin_id:'target'};
 const scope={task_id:'task',workflow_key:'douyin_lead_outreach',run_tag:'run104',line:'yuesheng',profile:'cloud',expected_account:'sender',outreach_scope:order};
 const policy={kind:'outreach_policy',line:scope.line,profile:scope.profile,sender_douyin_id:'sender'};
 assert.doesNotThrow(()=>assertStandaloneOutreachRequest(scope,policy));
 const config={kind:'queue',request:{op:'company_config',step:'104',run:scope.run_tag,line:scope.line,limit:1}};
 assert.doesNotThrow(()=>assertStandaloneOutreachRequest(scope,config));
 assert.throws(()=>assertStandaloneOutreachRequest(scope,{...config,request:{...config.request,op:'discover'}}),/PUBLIC_DOMAIN_PG_SCOPE/);
 const claim={kind:'outreach',request:{op:'claim_outreach',run:scope.run_tag,line:scope.line,limit:1,profile:scope.profile,sender_douyin_id:'sender',outreach_mode:'exact',outreach_scope:order}};
 assert.throws(()=>assertStandaloneOutreachRequest(scope,claim),/PUBLIC_DOMAIN_PG_SCOPE/);
 scope.outreach_approval={protocol:'standalone-outreach-approval/v1',task_id:scope.task_id,record_id:order.record_id,sender_douyin_id:'sender',target_douyin_id:'target',message_sha256:'a'.repeat(64),expires_at:new Date(Date.now()+30000).toISOString()};
 assert.throws(()=>assertStandaloneOutreachRequest(scope,claim),/PUBLIC_DOMAIN_PG_SCOPE/);
 claim.request.message_sha256=scope.outreach_approval.message_sha256;
 assert.doesNotThrow(()=>assertStandaloneOutreachRequest(scope,claim));
 assert.throws(()=>assertStandaloneOutreachRequest(scope,{...claim,request:{...claim.request,outreach_scope:{...order,record_id:'recOther'}}}),/PUBLIC_DOMAIN_PG_SCOPE/);
 const prepare={kind:'outreach',request:{...claim.request,op:'prepare_outreach',id:order.record_id,target_douyin_id:'target',message_sha256:'a'.repeat(64)}};
 assert.doesNotThrow(()=>assertStandaloneOutreachRequest(scope,prepare));
 assert.throws(()=>assertStandaloneOutreachRequest(scope,{...prepare,request:{...prepare.request,message_sha256:'b'.repeat(64)}}),/PUBLIC_DOMAIN_PG_SCOPE/);
});

test('统一订单入口重新核验 Brain 的本轮原单、定义、正文和设备租约',async()=>{
 const {randomUUID}=await import('node:crypto');
 const {digest}=await import('../runtime-definition.mjs');
 const {verifyManagedOutreachRelay}=await import('../public-domain-pg.mjs');
 const task_id=randomUUID(),run_id=randomUUID(),task_run_id=randomUUID(),run_binding_id=randomUUID();
 const workflow_id=randomUUID(),workflow_definition_version_id=randomUUID(),release_id=randomUUID(),observation_id=randomUUID();
 const company={company_id:randomUUID(),tenant_id:randomUUID(),version:1,policy_id:'frozen'};
 const source='a'.repeat(40),run='outreach-fixture',profile='usb-fixture',serial='USB-FIXTURE',line='yuesheng';
 const order={record_id:'recExample1',target_douyin_id:'recipient'};
 const approval={protocol:'standalone-outreach-approval/v1',task_id,record_id:order.record_id,
  sender_douyin_id:'sender',target_douyin_id:'recipient',message_sha256:'b'.repeat(64),expires_at:new Date(Date.now()+60_000).toISOString()};
 const scope={task_id,workflow_key:'douyin_lead_outreach',source_commit:source,run_tag:run,profile,serial,line,
  expected_account:'sender',machine_id:'xian-mac-m4',company,outreach_scope:order,outreach_approval:approval};
 const skill={name:'douyin-leadgen-direct',version:'1',path:'skill/SKILL.md',source_commit:source,sha256:'c'.repeat(64)};
 const claimed_at=new Date().toISOString(),claimer='fixture-worker';
 const identity={protocol:'codex-exec-v1',task_id,run_id,task_run_id,claimer,claimed_at,machine_id:scope.machine_id,
  profile_sha256:'d'.repeat(64),skill,scope_sha256:digest(scope),company,approved_keywords:[],run_binding:{
   run_binding_id,workflow_id,workflow_definition_version_id,attempt_key:task_id+':1',
   activities:{send_dm:{reference_id:randomUUID(),activity_id:randomUUID(),activity_definition_version_id:randomUUID()}},
  }};
 const task={id:task_id,status:'in_progress',claimed_by:claimer,claimed_at,payload:{execution_mode:'standalone-skill',skill,scope},
  result:{codex_skill_direct:identity,standalone_outreach_approval:approval}};
 const definition={binding:{id:run_binding_id,run_id,task_run_id,source_kind:'internal',workflow_id,workflow_definition_version_id,release_id,observation_id,
  actor:claimer,attempt_key:task_id+':1'},release:{id:release_id,target:'xian-m4',environment:'staging:'+source},
  workflow:{source_commit:source,payload:{key:scope.workflow_key}}};
 const reconciliation={links:{task_id,task_run_id},task_run:{id:task_run_id,task_id,run_id,status:'running',ended_at:null,
  context:{source:'standalone-skill',executor_kind:'codex-exec-v1',executor:claimer,claimed_at,skill,scope}}};
 const locks={success:true,locks:[{device_name:serial,locked_by:task_id,lease_version:'12',expired:false,expires_at:new Date(Date.now()+60_000).toISOString()}]};
 const records=new Map([[ '/api/brain/tasks/'+task_id,task],['/api/brain/runs/'+run_id+'/definition',definition],
  ['/api/brain/runs/'+run_id+'/reconciliation',reconciliation],['/api/brain/device-locks',locks]]);
 const input={kind:'outreach',managed_outreach:{task_id,run_id,lease_version:'12'},
  source:{commit:source,execution:{run,run_id,profile,line}},
  request:{op:'claim_outreach',line,run,limit:1,profile,sender_douyin_id:'sender',outreach_mode:'exact',
   outreach_scope:order,message_sha256:approval.message_sha256}};
 const verify=(value=input)=>verifyManagedOutreachRelay({input:value,environment:'staging:'+source,read:async key=>{assert.ok(records.has(key));return records.get(key);}});
 assert.deepEqual(await verify(),scope);
 await assert.rejects(verify({...input,request:{...input.request,message_sha256:'f'.repeat(64)}}),/PUBLIC_DOMAIN_PG_SCOPE/);
 await assert.rejects(verify({...input,managed_outreach:{...input.managed_outreach,lease_version:'13'}}),/PUBLIC_DOMAIN_PG_SCOPE/);
 reconciliation.task_run.status='completed';
 await assert.rejects(verify(),/PUBLIC_DOMAIN_PG_SCOPE/);
});
