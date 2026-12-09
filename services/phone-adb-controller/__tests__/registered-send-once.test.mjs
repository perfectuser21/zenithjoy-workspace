import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {createSendTools} from '../registered-activity/managed-send-once.mjs';

import {dmAgentObserver,inputSteps,simulateOrderInput} from './helpers/dm-agent-observation.mjs';
import {createDmStepTools} from '../registered-activity/managed-dm-step.mjs';

const pkg='com.ss.android.ugc.aweme', sha=x=>createHash('sha256').update(x).digest('hex');
const base=fs.readFileSync(fileURLToPath(new URL('./fixtures/dm-focus/chat-cloud-r4-redacted.xml',import.meta.url)),'utf8');
const control=(text,label,other='')=>'<node package="'+pkg+'" class="android.widget.Button" text="'+text+'" content-desc="'+label+'" enabled="true" clickable="true" bounds="[20,30][80,90]" '+other+'/>';
function fixture(t,factory=createSendTools) {
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'managed-send-')));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const binding={run_directory:dir,run_id:'run',task_id:'task',deadline_ms:Date.now()+120000,resource:{context:{android_package:'com.ss.android.ugc.aweme',profile:'prof',serial:'serial'}},business:{scope:{record_id:'rec123456'}},workflow:'test'};
  const order={task_id:'task',run_id:'run',record_id:'rec123456',sender_douyin_id:'me',target_douyin_id:'target',profile_url:'https://www.douyin.com/user/target',message:'验收文本',message_sha256:sha('验收文本'),nonce:'nonce',expires_at:binding.deadline_ms};
  const pixels = new Map();
  const pictureFor=()=>{
    const name=state.page==='probe'?'profile':state.send?'sent':state.typed?'typed':'chat';
    return fs.readFileSync(new URL('./fixtures/managed-dm-visual/'+name+'.png',import.meta.url));
  };
  const state={page:'home',taps:0,burns:0,typed:false,send:false};
  const profile=id=>'<hierarchy>'+control('抖音号：'+id,'')+control('','更多')+(state.direct?control('发私信',''):'')+'</hierarchy>';
  function xml(){
    if(state.page==='web')return '<hierarchy><node package="'+pkg+'" class="android.webkit.WebView">'+control('抖音号 '+(state.webWrong?'other':'target'),'')+control('打开抖音看更多内容','')+'</node></hierarchy>';
    if(state.page==='profile')return profile('target');
    if(state.page==='probe')return profile(state.wrong?'other':'target');
    if(state.page==='menu')return '<hierarchy>'+control('发私信','')+'</hierarchy>';
    if(state.page!=='chat')return '<hierarchy>'+control('首页','')+'</hierarchy>';
    let x=base.replace(/<node [^>]*resource-id="com\.ss\.android\.ugc\.aweme:id\/msg_et"[^>]*\/>/,m=>m.replace(/text="[^"]*"/,'text="'+(state.typed?'验收文本':'')+'"').replace('focused="false"','focused="'+state.typed+'"'));
    if(state.typed)x=x.replace('</hierarchy>',control('','发送')+'</hierarchy>');
    if(state.send||state.duplicate)x=x.replace(/(<node [^>]*resource-id="com\.ss\.android\.ugc\.aweme:id\/v6m"[^>]*>)/,'$1'+control('验收文本',''));
    if(state.risk&&state.send)x=x.replace('</hierarchy>',control('今日私信次数已达上限','')+'</hierarchy>');
    return x;
  }
  async function controller(a,options) {
    const ime=simulateOrderInput(a,state,order,()=>{state.typed=true;});if(ime!==null)return ime;
    if(a[0]==='foreground')return 'foreground=mCurrentFocus=Window{abc u0 '+pkg+'/.MainActivity}';
    if(a[0]==='account-current'){assert.equal(a[2],'--verify-own-profile');return 'douyin_id='+(state.senderWrong?'other':'me');}
    if(a[0]==='open-bound-profile'){state.page=state.directChat?'chat':state.web?'web':'profile';return '';}
    if(a[0]==='snapshot-evidence'){fs.writeFileSync(path.join(dir,a[1]+'.png'),pictureFor(),{mode:0o600});return '';}
    if(a[0]==='ui-tree-once'){fs.writeFileSync(path.join(dir,a[1]+'.xml'),xml(),{mode:0o600});return '';}
    if(a[0]==='back'){assert.equal(state.page,'probe');state.page='chat';return '';}
    if(a[0]==='tap'){
      if(state.page==='web')state.page='profile';
      else if(state.page==='profile')state.page=state.direct?'chat':'menu';
      else if(state.page==='menu')state.page='chat';
      else if(state.page==='chat' && Number(a[1])===127)state.page='probe';
      return '';
    }
    if(a[0]==='text-input'){assert.equal(a[1],order.message);state.typed=true;return '';}
    if(a[0]==='tap-evidence'){
      assert.equal(state.burns,1);assert.equal(options.outwardDeadlineMs,order.expires_at);assert.match(options.outwardForeground,/^foreground=mCurrentFocus=/);assert.deepEqual(a.slice(4),[state.mixed?'800':'0','--outward','dm']);
      const before=pictureFor();
      state.taps++;state.typed=false;state.send=true;
      if(state.throwAfterTap)throw Error('device lost');
      const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9vS0UAAAAASUVORK5CYII=','base64');
      for(const suffix of ['.png','-before.png'])fs.writeFileSync(path.join(dir,a[3]+suffix),
        state.mixed?(suffix==='.png'?pictureFor():before):png,{mode:0o600});
      const common={schema:'outward_ledger_v1',run_id:'run',lock_owner:'run',action:'dm',at_epoch_ms:Date.now(),command:'tap-evidence',after_evidence_id:a[3]};
      const rows=[{...common,event:'attempt',seq:1,action_seq:1,x:Number(a[1]),y:Number(a[2]),serial:'serial',profile:'prof',before_evidence_id:a[3]+'-before',allow_repeat:false},
        {...common,event:'result',seq:2,attempt_seq:1,tap_rc:0,tapped:'yes',evidence:'ok'}];
      if(state.missingResult)rows.pop();
      if(state.extraAttempt)rows.push({...rows[0],seq:3,action_seq:2});
      fs.writeFileSync(path.join(dir,'run-outward-ledger.jsonl'),rows.map(x=>JSON.stringify(x)).join('\n')+'\n',{mode:0o600});
      return 'outward=ok action=dm run_id=run attempt_seq=1 action_seq=1 tapped=yes evidence=ok before_evidence_id='+a[3]+'-before after_evidence_id='+a[3];
    }
    throw Error('unexpected '+a[0]);
  }
  const api=factory({session:async(b,fn)=>fn({owner:'run',controller,evidenceRoot:dir}),prepared:async()=>({...order}),
    observePixels:async(_req,_host,mode,source)=>{
      const raw=source?fs.readFileSync(source.file):pictureFor();
      const fields={dm_page:'chat',dm_chat_title:'测试会话',dm_risk:'clear',
        dm_editor_bounds:'[82,1123][500,1192]',dm_recipient_avatar_bounds:'[94,37][160,103]',dm_send_bounds:'[20,30][80,90]',
        dm_editor_value:mode==='focus'||state.send?'EMPTY_FIELD':order.message,
        dm_outgoing_messages:JSON.stringify(state.send?[order.message]:[])};
      if(mode==='identity'){fields.dm_page='profile';fields.douyin_id='target';}
      const key=String(pixels.size);
      pixels.set(key,{raw_object_fields:fields,image_sha256:sha(raw)});
      return {visual_action:key,image_sha256:sha(raw)};
    },
    readImage:(_binding,key)=>pixels.get(key),
    reserve:async()=>{if(state.burns)throw Error('spent');state.burns++;if(state.reserveLost)throw Error('reserve_reply_lost');return {...order,reserved:true};},pause:async()=>{}});
  const bounds='[20,30][80,90]';
  const defaults={open_native:{bounds},open_menu:{bounds},enter_chat:{bounds},type_message:{bounds:'[82,1123][500,1192]'},send_once:{avatar_bounds:'[94,37][160,103]',send_bounds:bounds}};
  const call=(actionName,args)=>api.invoke({binding,kind:'outward_send_once',actionName,args:args??(defaults[actionName]?[JSON.stringify(defaults[actionName])]:[])});
  const stage=async()=>{for(const a of ['open_target','open_menu','enter_chat','type_message'])await call(a);};
  const observe=factory===createDmStepTools?dmAgentObserver(t,binding,order,dir,controller,'test','xml'):null;
  return {state,binding,api,call,stage,order,defaults,observe,controller,pixels,dir};
}
test('单次外发前重核原单收件号并消费一次，独立读回现场',async t=>{
 const f=fixture(t);await f.stage();await f.call('send_once');
 assert.equal(f.state.taps,1);assert.equal((await f.api.read({binding:f.binding})).status,'sent');
 await assert.rejects(f.call('send_once'));assert.equal(f.state.taps,1);
});
test('聊天被切换、旧气泡、过期、agent指定坐标均无法外发',async t=>{
 for(const fault of ['wrong','duplicate','expired','raw']){
  const f=fixture(t);await f.stage();f.state[fault]=true;
  if(fault==='expired')f.order.expires_at=Date.now()-1;
  await assert.rejects(f.call('send_once',fault==='raw'?['100','20']:undefined));assert.equal(f.state.taps,0);
 }
});
test('点击结果丢失不得重试，风险提示优先于成功气泡',async t=>{
 const f=fixture(t);await f.stage();f.state.throwAfterTap=true;await f.call('send_once');
 assert.equal((await f.api.read({binding:f.binding})).status,'unknown');await assert.rejects(f.call('send_once'));assert.equal(f.state.taps,1);
 const r=fixture(t);await r.stage();r.state.risk=true;await r.call('send_once');
 assert.equal((await r.api.read({binding:r.binding})).status,'rate_limited');
});

test('Agent 选错导航控件、缺观察或任意操作都不能触机',async t=>{
 const f=fixture(t);await f.call('open_target');
 for(const args of [[],['{}'],['{"bounds":"[99,100][120,140]"}'],['{"bounds":"[20,30][80,90]","body":"自定正文"}']]){
   await assert.rejects(f.call('open_menu',args));assert.equal(f.state.page,'profile');
 }
});

test('二次真机尝试、缺失账本结果和篡改的原件不能证明已发',async t=>{
 for(const reason of ['missingResult','extraAttempt']){
  const f=fixture(t);await f.stage();f.state[reason]=true;
  await f.call('send_once').catch(()=>{});await assert.rejects(f.api.read({binding:f.binding}));
 }
 const g=fixture(t);await g.stage();await g.call('send_once');
 const dir=path.join(g.binding.run_directory,'managed-dm-evidence'),e=JSON.parse(fs.readFileSync(path.join(dir,'observed.json')));
 fs.appendFileSync(path.join(dir,e.after.name),'changed');
 await assert.rejects(g.api.read({binding:g.binding}));
});

test('网页中转须由Agent选择，发送账号或打开的资料不符时停止',async t=>{
 const f=fixture(t);f.state.web=true;await f.call('open_target');
 await assert.rejects(f.call('open_menu'));assert.equal(f.state.page,'web');
 f.state.webWrong=true;await assert.rejects(f.call('open_native'));assert.equal(f.state.page,'web');
 f.state.webWrong=false;await f.call('open_native');await f.call('open_menu');assert.equal(f.state.page,'menu');
 const g=fixture(t);g.state.senderWrong=true;await assert.rejects(g.call('open_target'));assert.equal(g.state.page,'home');
});
test('独立动作名可以重观测和更正过时节点，换名也不能再次消费',async t=>{
 const f=fixture(t);await f.call('open_target');
 await assert.rejects(f.call('open_menu',['{"bounds":"[4,5][6,7]"}']));
 await f.call('open_menu-2',['{"bounds":"[20,30][80,90]"}']);
 assert.equal((await f.call('observe-2',[])).phase,'menu');
 await f.call('enter_chat');await f.call('type_message');await f.call('send_once');
 await assert.rejects(f.call('send_once-2',['{"avatar_bounds":"[94,37][160,103]","send_bounds":"[20,30][80,90]"}']));
 assert.equal(f.state.taps,1);
});

test('预算提交响应丢失保留未知，不能报告尚未尝试或再次预订',async t=>{
 const f=fixture(t);await f.stage();f.state.reserveLost=true;
 assert.equal((await f.call('send_once')).status,'unknown');
 assert.equal((await f.call('observe',[])).attempt_protected,true);
 assert.equal((await f.api.read({binding:f.binding})).status,'unknown');
 assert.equal(f.state.taps,0);assert.equal(f.state.burns,1);
});

test('现场有直接私信入口或已在聊天页时不要求经过菜单，现成聊天必须先核真实对方',async t=>{
 const profile=fixture(t);profile.state.direct=true;await profile.call('open_target');
 await profile.call('enter_chat');assert.equal(profile.state.page,'chat');
 await profile.call('type_message');assert.equal(profile.state.typed,true);
 for(const wrong of [false,true]){
  const f=fixture(t);f.state.directChat=true;f.state.wrong=wrong;await f.call('open_target');
  const args=[JSON.stringify({bounds:'[82,1123][500,1192]'})];
  if(wrong){await assert.rejects(f.call('type_message',args));assert.equal(f.state.typed,false);}
  else{await f.call('type_message',args);assert.equal(f.state.typed,true);}
  assert.equal(f.state.burns,0);assert.equal(f.state.taps,0);
 }
});


test('a guarded send can switch to pixels after tree drafting using the archived empty baseline',async t=>{
 const {state,binding,api,defaults}=fixture(t);
 binding.business.observation_mode='tree_first';
 state.mixed=true;
 const request=(kind,actionName,selection)=>api.invoke({kind,binding,activityKey:'send_dm',actionName,
  args:selection?[JSON.stringify(selection)]:[]});
 for(const action of ['open_target','open_menu','enter_chat','type_message']){
  await request('phone_guarded_navigate',action,defaults[action]);
 }
 const result=await request('phone_guarded_send','send_once',{...defaults.send_once,evidence_mode:'vision_only'});
 assert.equal(result.status,'sent');
 assert.equal((await api.read({binding})).status,'sent');
 assert.equal(state.taps,1);
});

test('原生树直接入口只聚焦和输入，真实头像核号后一次提交，未知结果永久保留',async t=>{
 for(const fault of ['none','wrong','lost']){
  const {api,binding,state,defaults,observe}=fixture(t,createDmStepTools);
  const button=defaults.open_menu.bounds,field=defaults.type_message.bounds,avatar=defaults.send_once.avatar_bounds;
  const req=async(kind,data)=>api.invoke({kind,binding,activityKey:'test',actionName:'step-'+randomUUID(),args:[JSON.stringify({...data,...(kind==='dm_phone_step'?{observation_action:await observe()}:{})})]});
  const go=(op,bounds)=>req('dm_phone_step',{op,...(bounds?{bounds}:{})});
  const commit=()=>req('dm_commit_once',{send_bounds:button});
  state.direct=true;
  await go('open_target');await req('dm_phone_step',{op:'tap',control:'chat_entry',bounds:button});await req('dm_phone_step',{op:'tap',control:'editor',bounds:field});
  await assert.rejects(go('input'),/OPERATION/);
  for(const op of inputSteps)await go(op);await assert.rejects(commit,/DRAFT_RECIPIENT_REQUIRED/);
  await assert.rejects(req('dm_phone_step',{op:'send_once',bounds:button}),/OPERATION/);
  await req('dm_phone_step',{op:'tap',control:'avatar',bounds:avatar});
  if(fault==='wrong'){
   state.wrong=true;await assert.rejects(go('back'),/UNVERIFIED_IDENTITY/);
   await assert.rejects(commit);assert.equal(state.taps,0);assert.equal(state.burns,0);continue;
  }
  await go('back');state.throwAfterTap=fault==='lost';
  const expected=fault==='lost'?'unknown':'sent';
  assert.equal((await commit()).status,expected);
  assert.equal((await api.read({binding})).status,expected);
  await assert.rejects(commit,/ATTEMPT_EXISTS/);assert.equal(state.burns,1);assert.equal(state.taps,1);
 }
});

test('104 非发送动作必须携带 Agent 本 Activity 最新手机原件，缺失时不改变设备',async t=>{
 const f=fixture(t,createDmStepTools);
 await assert.rejects(f.api.invoke({kind:'dm_phone_step',binding:f.binding,activityKey:'test',actionName:'open',args:['{"op":"open_target"}']}),/OBSERVATION/);
 assert.equal(f.state.page,'home');
 assert.equal(f.state.burns,0);
});

test('104 拒绝旧树、别的 Activity、现场漂移及同一原件重复变更',async t=>{
 const f=fixture(t,createDmStepTools);
 const move=observation_action=>f.api.invoke({kind:'dm_phone_step',binding:f.binding,activityKey:'test',actionName:'open',args:[JSON.stringify({op:'open_target',observation_action})]});
 const old=await f.observe(),latest=await f.observe(),other=await f.observe('elsewhere');
 await assert.rejects(move(old),/OBSERVATION_NOT_LATEST/);await assert.rejects(move(other),/OBSERVATION_NOT_LATEST/);
 f.state.page='profile';await assert.rejects(move(latest),/OBSERVATION_TREE_CHANGED/);
 f.state.page='home';await move(latest);await assert.rejects(move(latest),/OBSERVATION_NOT_LATEST/);
 assert.equal(f.state.burns,0);
});

test('104 正文响应丢失后保留原输入法恢复通道，禁止重输或提交',async t=>{
 const {api,binding,state,observe,defaults}=fixture(t,createDmStepTools);
 const call=async(op,extra={})=>api.invoke({binding,kind:'dm_phone_step',activityKey:'test',actionName:'x-'+randomUUID(),
   args:[JSON.stringify({op,observation_action:await observe(),...extra})]});
 const commit=()=>api.invoke({binding,kind:'dm_commit_once',activityKey:'test',actionName:'commit',
   args:[JSON.stringify({send_bounds:defaults.send_once.send_bounds})]});
 state.direct=true;
 await call('open_target');await call('tap',{control:'chat_entry',bounds:defaults.open_menu.bounds});
 await call('tap',{control:'editor',bounds:defaults.type_message.bounds});
 for(const op of inputSteps.slice(0,6))await call(op);
 await assert.rejects(commit,/INPUT_RESTORE_REQUIRED/);
 await assert.rejects(call('input_insert',{text:'另一个正文'}),/SELECTION/);
 state.inputLost=true;
 await assert.rejects(call('input_insert'),/acknowledgement lost/);assert.equal(state.typed,true);
 await assert.rejects(call('input_insert'),/WRITE_ALREADY_ATTEMPTED/);
 await call('input_restore');assert.equal((await call('input_ime')).input_state,'restored');
 await assert.rejects(commit,/INPUT_RESULT_UNKNOWN/);await assert.rejects(call('input_focus'),/INPUT_RESULT_UNKNOWN/);
 assert.equal(state.burns,0);assert.equal(state.taps,0);
});

test('104 原 IME 已是 AdbIME 时，单次插入后以独立同 IME 读回解锁草稿，仍须单独核收件人',async t=>{
 for(const lost of [false,true]){
  const {api,binding,state,observe,defaults}=fixture(t,createDmStepTools);
  const step=async(op,extra={})=>api.invoke({binding,kind:'dm_phone_step',activityKey:'test',actionName:'x-'+randomUUID(),
    args:[JSON.stringify({op,observation_action:await observe(),...extra})]});
  const commit=()=>api.invoke({binding,kind:'dm_commit_once',activityKey:'test',actionName:'submit',
    args:[JSON.stringify({send_bounds:defaults.send_once.send_bounds})]});
  const adbIme='com.android.adbkeyboard/.AdbIME';
  state.direct=true;state.ime=adbIme;
  await step('open_target');await step('tap',{control:'chat_entry',bounds:defaults.open_menu.bounds});
  await step('tap',{control:'editor',bounds:defaults.type_message.bounds});
  for(const op of ['input_focus','input_ime','input_focus','input_ime'])await step(op);
  await assert.rejects(commit,/INPUT_RESTORE_REQUIRED/);
  state.inputLost=lost;
  if(lost)await assert.rejects(step('input_insert'),/acknowledgement lost/);else await step('input_insert');
  await assert.rejects(commit,/INPUT_RESTORE_REQUIRED/);
  state.ime='org.fixture.ime/.Other';await step('input_ime');await assert.rejects(commit,/INPUT_RESTORE_REQUIRED/);
  state.ime=adbIme;const readback=await step('input_ime');
  assert.equal(readback.ime_current,adbIme);assert.equal(readback.draft_ready,!lost);assert.equal(readback.input_state,undefined);
  if(lost){
    await assert.rejects(commit,/INPUT_RESULT_UNKNOWN/);await assert.rejects(step('input_insert'),/INPUT_RESULT_UNKNOWN/);
    assert.equal(state.burns,0);assert.equal(state.taps,0);
  }else{
    await assert.rejects(commit,/DRAFT_RECIPIENT_REQUIRED/);
    await step('tap',{control:'avatar',bounds:defaults.send_once.avatar_bounds});await step('back');
    assert.equal((await commit()).status,'sent');assert.equal(state.burns,1);assert.equal(state.taps,1);
  }
 }
});

test('只靠现场原件验证直接导航，头像与返回之间有额外动作时零发送',async t=>{
 const {recordPhoneEvent}=await import('../registered-phone-evidence.mjs');
 for(const fault of ['none','changed','wrong','lost','profile_image']){
  const {state,binding,api,order,observe,controller,pixels,dir}=fixture(t,createDmStepTools);
  const screenshot=dmAgentObserver(t,binding,order,dir,controller,'test','png');
  const senderAction=await screenshot();
  const {readPhoneArtifact}=await import('../registered-phone-evidence.mjs');
  const original=readPhoneArtifact({binding,activityKey:'test',actionName:senderAction,format:'png'});
  pixels.set('self',{image_action:senderAction,image_sha256:original.sha256,raw_object_fields:{dm_page:'self',douyin_id:'me'}});
  const record=(kind,args)=>{
    const event={binding,activityKey:'test',kind,args,actionName:randomUUID()};
    for(const stage of ['started','completed'])recordPhoneEvent({...event,stage});
  };
  state.page='chat'; const baseline=await observe();
  state.typed=true; const draft=await observe();
  record('phone_tap',['127','70']);state.page='probe';state.wrong=fault==='wrong';let recipient=await observe();
  if(fault==='profile_image'){
    const photo=await screenshot();
    const image=readPhoneArtifact({binding,activityKey:'test',actionName:photo,format:'png'});
    pixels.set('peer',{image_action:photo,image_sha256:image.sha256,raw_object_fields:{dm_page:'profile',douyin_id:'target'}});
    recipient={image:'peer'};
  }
  record('phone_back',[]);state.page='chat';
  if(fault==='changed')record('phone_tap',['10','10']);
  const returned=await observe();state.throwAfterTap=fault==='lost';
  const commit=()=>api.invoke({binding,activityKey:'test',actionName:'commit',kind:'dm_commit_once',args:[
    JSON.stringify({send_bounds:'[20,30][80,90]',observations:{sender:'self',baseline,draft,recipient,returned}})]});
  if(['changed','wrong'].includes(fault)){
    await assert.rejects(commit);assert.equal(state.burns,0);assert.equal(state.taps,0);
  }else{
    const result=await commit();assert.equal(result.status,fault==='lost'?'unknown':'sent');
    await assert.rejects(commit);assert.equal(state.burns,1);assert.equal(state.taps,1);
  }
 }
});
