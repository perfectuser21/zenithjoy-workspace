import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash,randomUUID} from 'node:crypto';
import {runBusinessRequest} from '../native-business-dispatch.mjs';
import {verifyWorkflowDelivery} from '../registered-activity/business-readback-verifier.mjs';
import {performOutreach,readOutreach} from '../native-outreach-business.mjs';
const hash=x=>createHash('sha256').update(x).digest('hex');
function setup() {
  const principal={task_id:randomUUID(),run_id:randomUUID(),tenant_id:randomUUID(),machine_id:'isolation'};
  const context={company_id:randomUUID(),tenant_id:principal.tenant_id,profile:'test',line:'yuesheng',sender_id:'sender',source_commit:'a'.repeat(40),verification:{policy_version:1,policy_id:'test'}};
  const scope={record_id:'rec1234567',target_douyin_id:'test_target',profile_url:'https://www.douyin.com/user/test',lead_id:randomUUID(),comment_id:randomUUID(),source_102_run:randomUUID(),source_103_run:randomUUID()};
  const frozen={workflow:'douyin_lead_outreach',business:{scope},resource:{context,authorization_message_sha256:hash('隔离测试')},deadline:Date.now()+60000};
  const row={record_id:scope.record_id,fields:{'状态':'待触达','发送状态':'未发送','抖音号':scope.target_douyin_id,'主页链接':scope.profile_url}};
  const lead={id:scope.lead_id,status:'待触达',send_status:'未发送'};
  const source={outbox_id:randomUUID(),record_id:scope.record_id,payload_sha256:'b'.repeat(64)};
  const auth={message:'隔离测试',message_sha256:hash('隔离测试'),expires_at:frozen.deadline,nonce:'one'};
  let attempted=false,proof=null,count=0;
  const original=async()=>({record:structuredClone(row),lead,source});
  const host={api:{put:async(id,fields)=>{assert.equal(id,scope.record_id);Object.assign(row.fields,fields);},get:async()=>structuredClone(row)},read:original,
    authorize:()=>auth,hasAttempt:()=>attempted,burn:()=>{assert.equal(attempted,false);attempted=true;},checkRisk:async()=>{}};
  const deps={revalidate:async()=>{},original,inLock:async(_binding,fn)=>fn(host),syncLead:async({record,native})=>{
    lead.status=record.fields['状态'];lead.send_status=record.fields['发送状态'];lead.reached_at=new Date(native.sent_at_ms).toISOString();lead.feishu_record_id=scope.record_id;lead.script_version='task-authorized';return {verified:true};
  },actionPort:{ready:async()=>true,owned:async()=>{},prepared:async()=>{},submit:async({order,input,reserve})=>{
    assert.equal(input.evidence.returned,'return-event');
    await reserve();count++;
    proof={...order,status:'sent',delivery_verified:false,sent_at_ms:Date.now(),before_sha256:hash('b'),after_sha256:hash('a'),risk_sha256:hash('r'),ledger_sha256:hash('ledger')};
  },read:async()=>proof}};
  const args=[{},context,frozen,principal];
  const run=(operation,input={})=>performOutreach(...args,{operation,input},deps);
  return {deps,run,args,row,lead,count:()=>count};
}
const evidence={sender:'sender-event',baseline:'base-event',draft:'draft-event',recipient:'recipient-event',returned:'return-event'};
const selected={evidence,send_bounds:'[2,3][40,50]'};
test('缺本次可信五原件服务时仍读取原单，零认领零准备',async()=>{
  const f=setup();delete f.deps.actionPort;
  assert.equal((await f.run('inspect_outreach_order')).record_id,f.row.record_id);
  for(const op of ['claim_outreach_order','prepare_outreach_order'])await assert.rejects(f.run(op),/NATIVE_ACTION_UNAVAILABLE/);
  assert.equal(f.row.fields['状态'],'待触达');
});
test('原单、五引用和单次消费均与受信事务对齐，回执独立从原单和线索读回',async()=>{
  const f=setup();
  await assert.rejects(f.run('claim_outreach_order',{record_id:'recAnother'}));
  await f.run('claim_outreach_order');await f.run('prepare_outreach_order');
  await assert.rejects(f.run('submit_outreach_action',{...selected,evidence:{sender:'self'}}));
  await assert.rejects(f.run('writeback_outreach_order',{status:'sent'}));
  await f.run('submit_outreach_action',selected);
  await assert.rejects(f.run('submit_outreach_action',selected));
  await assert.rejects(f.run('release_outreach_order'));
  assert.equal(f.count(),1);
  await f.run('writeback_outreach_order');
  assert.equal((await readOutreach(...f.args,f.deps)).verified,true);
  f.lead.feishu_record_id='recOther';
  await assert.rejects(readOutreach(...f.args,f.deps));
});
test('消费后回执未知保护原单，拒绝重试、写回和签字',async()=>{
  const f=setup();
  f.deps.actionPort.submit=async({reserve})=>{await reserve();throw Error('unknown after consume');};
  await f.run('claim_outreach_order');await f.run('prepare_outreach_order');
  await assert.rejects(f.run('submit_outreach_action',selected),/unknown/);
  await assert.rejects(f.run('submit_outreach_action',selected));
  await assert.rejects(f.run('writeback_outreach_order'));
  await assert.rejects(readOutreach(...f.args,f.deps));
  assert.equal(f.row.fields['发送状态'],'未发送');
});

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {captureAdbOriginal,readAdbOriginal} from '../native-adb-original.mjs';
import {createOutreachActionPort} from '../native-outreach-action-port.mjs';
test('隔离控制器捕获五份原件，核实时返回树与截图，恰一次提交所选点并独立读账',async t=>{
  const f=setup(),[,context,frozen,principal]=f.args,root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'native-order-')));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  frozen.resource.authorization_state_root=root;
  context.serial='synthetic-phone';context.adb_serial='local-synthetic:1555';
  context.adb_host_config=path.join(root,'adb.json');
  const config=JSON.stringify({transport:'tcp',endpoint:'tcp:127.0.0.1:5045'});
  fs.writeFileSync(context.adb_host_config,config,{mode:0o600});context.adb_host_config_sha256=hash(config);
  const access=fs.accessSync;
  t.mock.method(fs,'accessSync',(file,mode)=>access(file==='/opt/homebrew/bin/adb'?process.execPath:file,mode));
  const originalRoot=path.join(root,'originals'),commands=[],phoneReads=[];
  context.transport='local';context.runtime_root=root;context.android_package='com.ss.android.ugc.aweme';
  for(const k of ['phone_controller','phone_registry','python']){
    context[k]=path.join(root,k);fs.writeFileSync(context[k],k,{mode:0o600});context[k+'_sha256']=hash(k);
  }
  const lease={central_owner:principal.task_id,central_version:'7',expires_at:new Date(Date.now()+60000).toISOString(),local_owner:principal.run_id,local:'lock=held owner='+principal.run_id+' ttl=60s'};
  let owned=false;
  const pkg='com.ss.android.ugc.aweme';
  const chat=fs.readFileSync(new URL('./fixtures/dm-focus/chat-cloud-r4-redacted.xml',import.meta.url),'utf8');
  const png=fs.readFileSync(new URL('./fixtures/managed-dm-visual/typed.png',import.meta.url));
  const control=(text,desc)=>'<node package="'+pkg+'" class="android.widget.Button" enabled="true" clickable="true" bounds="[20,30][80,90]" text="'+text+'" content-desc="'+desc+'"/>';
  let page='sender',taps=0;
  function tree(){
    if(page==='sender')return '<hierarchy>'+control('抖音号：sender','')+control('编辑主页','')+'</hierarchy>';
    if(page==='recipient')return '<hierarchy>'+control('抖音号：test_target','')+'</hierarchy>';
    const empty=chat.replace(/<node [^>]*resource-id="com\.ss\.android\.ugc\.aweme:id\/msg_et"[^>]*\/>/,m=>m.replace(/text="[^"]*"/,'text=""'));
    if(page==='sent')return empty.replace(/(<node [^>]*resource-id="com\.ss\.android\.ugc\.aweme:id\/v6m"[^>]*>)/,'$1'+control('隔离测试',''));
    if(['draft','returned'].includes(page))return chat.replace(/<node [^>]*resource-id="com\.ss\.android\.ugc\.aweme:id\/msg_et"[^>]*\/>/,m=>m.replace(/text="[^"]*"/,'text="隔离测试"').replace('focused="false"','focused="true"')).replace('</hierarchy>',control('','发送')+'</hierarchy>');
    return empty;
  }
  const write=(name,data)=>fs.writeFileSync(path.join(root,name),data,{mode:0o600});
  async function controller(args,options){
    const [op,id]=args;phoneReads.push(op);
    if(op==='foreground')return 'foreground=mCurrentFocus=Window{x '+pkg+'/.MainActivity}';
    if(op==='account-current')return 'douyin_id=sender';
    if(op==='ui-tree-once'){write(id+'.xml',tree());return '';}
    if(op==='snapshot-evidence'){write(id+'.png',png);return '';}
    assert.equal(op,'tap-evidence');assert.equal(taps++,0);assert.deepEqual(args.slice(1,3),['50','60']);
    assert.equal(options.outwardScreenSha256,hash(png));assert.match(f.row.fields['回复结果'],/consumed/);
    const eid=args[3],owner=principal.run_id,common={schema:'outward_ledger_v1',run_id:owner,lock_owner:owner,action:'dm',at_epoch_ms:Date.now(),command:'tap-evidence',after_evidence_id:eid};
    write(eid+'-before.png',png);write(eid+'.png',png);
    write(owner+'-outward-ledger.jsonl',[{...common,event:'attempt',seq:1,action_seq:1,x:50,y:60,serial:context.serial,profile:context.profile,before_evidence_id:eid+'-before',allow_repeat:false},
      {...common,event:'result',seq:2,attempt_seq:1,tap_rc:0,tapped:'yes',evidence:'ok'}].map(r=>JSON.stringify(r)).join('\n'));
    page='sent';
    return 'outward=ok action=dm run_id='+owner+' action_seq=1 tapped=yes evidence=ok before_evidence_id='+eid+'-before after_evidence_id='+eid;
  }
  f.deps.actionPort=createOutreachActionPort({revalidate:f.deps.revalidate,originalRoot,session:async(_binding,fn)=>{
    if(!owned)throw Error('NATIVE_DEVICE_OWNER');return fn({owner:principal.run_id,generation:'7',evidenceRoot:root,controller});
  },pause:async()=>{}});
  assert.equal((await f.run('inspect_outreach_preflight')).native_action_available,true);
  await assert.rejects(f.run('claim_outreach_order'),/NATIVE_DEVICE_OWNER/);
  await assert.rejects(f.run('prepare_outreach_order'),/NATIVE_DEVICE_OWNER/);
  assert.equal(f.row.fields['状态'],'待触达');owned=true;
  const refs={},lockCommands=[];
  context.credentials={brain:path.join(root,'isolated-brain.env')};
  fs.writeFileSync(context.credentials.brain,'BRAIN_INTERNAL_TOKEN=fixture\n',{mode:0o600});
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    assert.equal(url,'http://127.0.0.1:5221/api/brain/device-locks');
    assert.equal(options.method,'GET');
    return {ok:true,json:async()=>({success:true,locks:[{device_name:context.serial,locked_by:lease.central_owner,
      lease_version:lease.central_version,expires_at:lease.expires_at}]})};
  });
  const capture=async format=>captureAdbOriginal(context,principal,{format},{root:originalRoot,deadline:frozen.deadline,
    revalidate:f.deps.revalidate,execLock:async(bin,args)=>{
      assert.equal(bin,context.phone_controller);assert.deepEqual(args,['--profile',context.profile,'lock-status']);
      lockCommands.push(args.at(-1));return {stdout:lease.local};
    },execAdb:async(bin,args)=>{
      assert.equal(bin,'/opt/homebrew/bin/adb');assert.deepEqual(args.slice(0,4),['-P','5045','-s',context.adb_serial]);
      const argv=args.slice(4),file=argv.at(-1);
      if(format==='xml')assert.match(file,/^\/sdcard\/native-window-[a-f0-9-]{36}\.xml$/);
      if(argv[2]==='rm'){assert.deepEqual(argv,['shell','-T','rm','-f',file]);return {stdout:Buffer.alloc(0)};}
      if(argv[2]==='uiautomator'){assert.deepEqual(argv,['shell','-T','uiautomator','dump',file]);return {stdout:Buffer.from('UI hierchary dumped to: '+file)};}
      assert.deepEqual(argv,format==='png'?['exec-out','screencap','-p']:['shell','-T','cat',file]);
      commands.push(format);return {stdout:format==='png'?png:Buffer.from(tree())};
    }});
  lease.central_owner=randomUUID();
  await assert.rejects(capture('xml'),/DEVICE_LEASE/);assert.equal(commands.length,0);
  lease.central_owner=principal.task_id;
  const early=await capture('xml');t.after(()=>fs.rmSync(path.dirname(early.path),{recursive:true,force:true}));
  await f.run('claim_outreach_order');await f.run('prepare_outreach_order');
  await assert.rejects(f.run('observe_outreach_evidence',{role:'sender',original:early.reference}),/ORIGINAL_SCOPE|PREPARED_TIME/);
  commands.length=0;lockCommands.length=0;
  const imported={};
  for(const role of Object.keys(evidence)){
    page=role;
    const receipt=await capture('xml');t.after(()=>fs.rmSync(path.dirname(receipt.path),{recursive:true,force:true}));
    assert.equal(hash(fs.readFileSync(receipt.path)),receipt.sha256);
    const params={role,original:receipt.reference};imported[role]=receipt;
    if(role==='returned'){
      const screen=await capture('png');t.after(()=>fs.rmSync(path.dirname(screen.path),{recursive:true,force:true}));params.screenshot=screen.reference;
    }
    refs[role]=(await f.run('observe_outreach_evidence',params)).reference;
  }
  assert.deepEqual(commands,['xml','xml','xml','xml','xml','png']);assert.deepEqual(phoneReads,[]);
  assert.deepEqual(lockCommands,Array(12).fill('lock-status'));
  await assert.rejects(f.run('observe_outreach_evidence',{role:'draft',original:imported.draft.reference}),/REUSED/);
  assert.throws(()=>readAdbOriginal(context,{...principal,task_id:randomUUID()},imported.sender.reference,'xml',{root:originalRoot}));
  assert.throws(()=>readAdbOriginal({...context,serial:'other'},principal,imported.sender.reference,'xml',{root:originalRoot}),/SCOPE/);
  assert.throws(()=>readAdbOriginal(context,principal,imported.sender.reference,'xml',{root:originalRoot,minimumTime:Date.now()+1}),/SCOPE/);
  const input={evidence:refs,send_bounds:'[20,30][80,90]'};
  await assert.rejects(f.run('submit_outreach_action',{...input,evidence:{...refs,sender:'foreign'}}));
  assert.equal(taps,0);
  assert.equal((await f.run('submit_outreach_action',input)).outcome,'sent');
  await assert.rejects(f.run('submit_outreach_action',input));assert.equal(taps,1);
  await f.run('writeback_outreach_order');
  assert.equal((await readOutreach(...f.args,f.deps)).outcome,'sent');
  const readReceipt=()=>runBusinessRequest({principal},{readOnly:true,readScope:async()=>frozen,
    handlers:new Map([[frozen.workflow,{read:(pool,ctx,scope,owner)=>readOutreach(pool,ctx,scope,owner,f.deps)}]]),
    connect:async()=>({end:async()=>{}})});
  const receipt=await readReceipt();
  const completion={task_id:principal.task_id,run_id:principal.run_id,status:'completed'};
  assert.equal(verifyWorkflowDelivery({run:principal,result:completion,businessReadback:receipt}).verified,true);
  assert.equal(verifyWorkflowDelivery({run:principal,result:{...completion,run_id:randomUUID()},businessReadback:receipt}).verified,false);
  const evidenceDir=path.join(root,'native-outreach',principal.run_id,'managed-dm-evidence');
  const state=JSON.parse(fs.readFileSync(path.join(evidenceDir,'native-observations.json')));
  fs.writeFileSync(path.join(evidenceDir,state.events[2].ref.name),'<hierarchy></hierarchy>');
  await assert.rejects(readReceipt(),/ARTIFACT_CHANGED/);
});
test('预检只读返回单据审批与风险；窗口关闭、能力缺失或旧意图都可见',async()=>{
  const f=setup(),c=f.args[1];
  const approval={message:'隔离测试',message_sha256:hash('隔离测试'),decision_id:'test',claimed:false};
  const settings={company_id:c.company_id,tenant_id:c.tenant_id,start_local:'00:00',end_local:'00:00',paused:false};
  f.deps.approval=()=>approval;f.deps.settings=async()=>settings;
  f.deps.risk=async()=>({status:'available',facts:{ready:true,company_daily_cap:1,remaining:1,company_paused:false}});
  const read=()=>f.run('inspect_outreach_preflight');
  const first=await read();assert.equal(first.ready,true);assert.equal(first.approval.message,'隔离测试');
  assert.equal(first.window.timezone,'Asia/Shanghai');assert.equal(first.risk.remaining,1);
  settings.paused=true;assert.equal((await read()).ready,false);
  settings.paused=false;approval.claimed=true;assert.equal((await read()).ready,false);
  approval.claimed=false;delete f.deps.actionPort;assert.equal((await read()).native_action_available,false);
  assert.equal(f.row.fields['状态'],'待触达');assert.equal(f.count(),0);
});
