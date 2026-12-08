import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash,randomUUID} from 'node:crypto';
import {createSendTools} from '../registered-activity/managed-send-once.mjs';

import {dmAgentObserver,inputSteps,simulateOrderInput} from './helpers/dm-agent-observation.mjs';
import {createDmStepTools} from '../registered-activity/managed-dm-step.mjs';

const sha=x=>createHash('sha256').update(x).digest('hex');
const fixture=p=>fs.readFileSync(new URL('./fixtures/managed-dm-visual/'+p+'.png',import.meta.url));
const field='[10,230][330,280]',send='[345,232][420,275]',avatar='[10,10][48,48]';
const more='[14,126][82,160]',entry='[14,99][242,134]';
const empty={dm_page:'chat',dm_chat_title:'Test Contact',dm_editor_value:'EMPTY_FIELD',dm_outgoing_messages:'[]',dm_risk:'clear',dm_editor_bounds:field,dm_recipient_avatar_bounds:avatar};
const body='Approved test note';
const screens={
 self:{dm_page:'self',douyin_id:'sender.user'},profile:{dm_page:'profile',douyin_id:'receiver.user',dm_menu_bounds:more},
 direct:{dm_page:'profile',douyin_id:'receiver.user',dm_entry_bounds:entry},
 wrong:{dm_page:'profile',douyin_id:'different.user',dm_menu_bounds:more},menu:{dm_page:'menu',dm_entry_bounds:entry},
 chat:empty,typed:{...empty,dm_editor_value:body,dm_send_bounds:send,dm_recipient_avatar_bounds:avatar},
 sent:{...empty,dm_outgoing_messages:JSON.stringify([body])}
};
// 离线构造受控设备与视觉回执。只有精确匹配的独立 PNG 样张才能提供字段。
const readings=new Map(Object.entries(screens).map(([key,fields])=>[sha(fixture(key)),fields]));
function setup(t,factory=createSendTools){
 const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'visual-104-')));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const binding={run_directory:dir,run_id:'run',task_id:'task',deadline_ms:Date.now()+90000,
  resource:{context:{android_package:'com.ss.android.ugc.aweme',profile:'test',serial:'demo'}},business:{observation_mode:'vision_only',scope:{record_id:'record'}}};
 const order={task_id:'task',run_id:'run',record_id:'record',sender_douyin_id:'sender.user',target_douyin_id:'receiver.user',
  profile_url:'https://www.douyin.com/user/receiver',message:body,message_sha256:sha(body),nonce:'only-once',expires_at:binding.deadline_ms};
 const state={page:'self',burns:0,taps:0,commands:[]},records=new Map();
 const options={open_menu:{bounds:more},enter_chat:{bounds:entry},type_message:{bounds:field},send_once:{avatar_bounds:avatar,send_bounds:send}};
 const shot=(id,page=state.page)=>fs.writeFileSync(path.join(dir,id+'.png'),fixture(page),{mode:0o600});
 async function controller(argv,opt){
  const [cmd,x,y,id]=argv;state.commands.push(cmd);
  const ime=simulateOrderInput(argv,state,order,()=>{state.page='typed';});if(ime!==null)return ime;
  if(cmd==='foreground')return 'foreground=mCurrentFocus=Window{abc u0 com.ss.android.ugc.aweme/.MainActivity}';
  if(cmd==='snapshot-evidence'){shot(x);return '';}
  if(cmd==='open-bound-profile'){assert.equal(x,order.profile_url);state.page=state.start??'profile';return '';}
  if(cmd==='back'){assert.equal(state.page,'profile');state.page=state.returnTo??'typed';return '';}
  if(cmd==='tap'){
   if(state.page==='profile')state.page='menu';else if(['menu','direct'].includes(state.page))state.page='chat';
   else if((state.page==='chat'||state.page==='typed')&&Number(x)===29){state.returnTo=state.page;state.page=state.wrong?'wrong':'profile';}
   return '';
  }
  if(cmd==='text-input-visual'){assert.equal(x,body);assert.equal(state.page,'chat');state.page='typed';return '';}
  assert.equal(cmd,'tap-evidence','禁止访问控件树或自选命令');
  assert.deepEqual(argv.slice(4),['800','--outward','dm']);
  assert.equal(state.burns,1);assert.equal(opt.outwardScreenSha256,sha(fixture('typed')));
  assert.equal(opt.outwardDeadlineMs,order.expires_at);
  if(state.drift)throw Error('OUTWARD_SCREEN_CHANGED');
  state.taps++;shot(id+'-before');state.page='sent';shot(id);
  if(state.lost)throw Error('timeout');
  const common={schema:'outward_ledger_v1',run_id:'run',lock_owner:'run',action:'dm',command:cmd,
   after_evidence_id:id,at_epoch_ms:Date.now()};
  const rows=[{...common,event:'attempt',seq:1,action_seq:1,profile:'test',serial:'demo',before_evidence_id:id+'-before',
   allow_repeat:false,x:Number(x),y:Number(y)},{...common,event:'result',seq:2,attempt_seq:1,tapped:'yes',tap_rc:0,evidence:'ok'}];
  fs.writeFileSync(path.join(dir,'run-outward-ledger.jsonl'),rows.map(v=>JSON.stringify(v)).join('\n'),{mode:0o600});
  return 'outward=ok action=dm run_id=run tapped=yes evidence=ok before_evidence_id='+id+'-before after_evidence_id='+id+' action_seq=1';
 }
 const api=factory({session:async(b,f)=>f({controller,owner:'run',evidenceRoot:dir}),prepared:async()=>order,
  reserve:async()=>{state.burns++;assert.equal(state.burns,1);return {...order,reserved:true};},pause:async()=>{},
  observePixels:async(_r,_h,_m,source)=>{
   const id=source?.id??randomUUID();if(!source)shot(id);const hash=sha(fs.readFileSync(source?.file??path.join(dir,id+'.png')));
   const fields=readings.get(hash);assert.ok(fields);
   const observed=state.overlap&&state.page==='typed'?{...fields,dm_recipient_avatar_bounds:send}:fields;
   records.set(id,{raw_object_fields:observed,image_sha256:hash});
   return {visual_action:id,image_sha256:hash};
  },readImage:(b,id,activityKey)=>{assert.equal(activityKey,'registered_contact');return records.get(id);}});
 const call=(k,selection=options[k])=>api.invoke({kind:'outward_send_once',binding,activityKey:'registered_contact',actionName:k,args:selection?[JSON.stringify(selection)]:[]});
 const stage=async()=>{for(const key of ['open_target','open_menu','enter_chat','type_message'])await call(key);};
 const observe=factory===createDmStepTools?dmAgentObserver(t,binding,order,dir,controller,'registered_contact','png'):null;
 return {state,api,call,stage,binding,order,observe};
}
test('视觉路径只运行屏幕、点击与编辑操作，已发从同轮证据独立读回',async t=>{
 const f=setup(t);await f.stage();assert.equal((await f.call('send_once')).status,'sent');
 assert.equal((await f.api.read({binding:f.binding})).status,'sent');assert.equal(f.state.taps,1);
 await assert.rejects(f.call('send_once'));assert.equal(f.state.taps,1);
});
test('同名错号、过期、最后一张图变化与点击后超时均不能重发',async t=>{
 for(const fault of ['wrong','expired','drift','lost']){
  const f=setup(t);await f.stage();f.state[fault]=true;
  if(fault==='expired')f.order.expires_at=Date.now()-1;
  if(fault==='wrong'||fault==='expired'){
   await assert.rejects(f.call('send_once'));assert.equal(f.state.burns,0);assert.equal(f.state.taps,0);
  }else{
   assert.equal((await f.call('send_once')).status,'unknown');
   assert.equal((await f.api.read({binding:f.binding})).status,'unknown');await assert.rejects(f.call('send_once'));
   assert.equal(f.state.burns,1);assert.equal(f.state.taps,fault==='lost'?1:0);
  }
 }
});

test('纯视觉按实际页面直接进私聊，或先核现有会话的稳定抖音号',async t=>{
 const profile=setup(t);profile.state.start='direct';await profile.call('open_target');
 await profile.call('enter_chat');await profile.call('type_message');assert.equal(profile.state.page,'typed');
 for(const wrong of [true,false]){
  const f=setup(t);f.state.start='chat';f.state.wrong=wrong;await f.call('open_target');
  const args={bounds:field};
  if(wrong){await assert.rejects(f.call('type_message',args));assert.equal(f.state.commands.includes('text-input-visual'),false);}
  else{await f.call('type_message',args);assert.equal((await f.call('send_once')).status,'sent');}
 }
});

test('tree-first may use visual navigation while the separate send grant keeps one outward attempt',async t=>{
 const {api,binding,state}=setup(t);
 binding.business.observation_mode='tree_first';
 const request=(kind,actionName,selection)=>api.invoke({kind,binding,activityKey:'registered_contact',actionName,
  args:selection?[JSON.stringify(selection)]:[]});
 const navigate=(actionName,fields={})=>request('phone_guarded_navigate',actionName,{...fields,evidence_mode:'vision_only'});
 await assert.rejects(navigate('send_once',{avatar_bounds:avatar,send_bounds:send}),/MANAGED_DM_OPERATION/);
 await assert.rejects(request('phone_guarded_send','open_target',{evidence_mode:'vision_only'}),/MANAGED_DM_OPERATION/);
 await navigate('open_target');
 await navigate('open_menu',{bounds:more});
 await navigate('enter_chat',{bounds:entry});
 await navigate('type_message',{bounds:field});
 assert.equal(state.burns,0);
 const args={avatar_bounds:avatar,send_bounds:send,evidence_mode:'vision_only'};
 assert.equal((await request('phone_guarded_send','send_once',args)).status,'sent');
 assert.equal((await api.read({binding})).status,'sent');
 await assert.rejects(request('phone_guarded_send','send_once-2',args),/MANAGED_DM_ATTEMPT_EXISTS/);
 assert.equal(state.taps,1);
});

test('每次 Agent 请求至多一次手机动作，最终提交仅点击已核对的发送键',async t=>{
 const {api,binding,state,observe}=setup(t,createDmStepTools);
 const invoke=async(kind,actionName,selection={})=>{
  const from=state.commands.length;
  const result=await api.invoke({kind,actionName:actionName+'-'+randomUUID(),binding,activityKey:'registered_contact',
   args:[JSON.stringify({...selection,...(kind==='dm_phone_step'?{observation_action:await observe()}:{}),evidence_mode:'vision_only'})]});
  const mutations=state.commands.slice(from).filter(cmd=>['back','tap','input-ime-enable','input-ime-switch','input-editor-insert','input-ime-restore','open-bound-profile','tap-evidence'].includes(cmd));
  assert.ok(mutations.length<=1,JSON.stringify({actionName,mutations}));
  return {result,mutations};
 };
 const steps=[
  ['open_target',{},'open-bound-profile'],['tap',{control:'menu',bounds:more},'tap'],['tap',{control:'chat_entry',bounds:entry},'tap'],
  ['tap',{control:'avatar',bounds:avatar},'tap'],['back',{},'back'],['tap',{control:'editor',bounds:field},'tap'],
  ...inputSteps.map(op=>[op,{},{input_enable:'input-ime-enable',input_switch:'input-ime-switch',input_restore:'input-ime-restore',input_insert:'input-editor-insert'}[op]]),['tap',{control:'avatar',bounds:avatar},'tap'],['back',{},'back']
 ];
 for (const [op,selection,cmd] of steps){
  const {mutations}=await invoke('dm_phone_step',op,{...selection,op});
  assert.deepEqual(mutations,cmd?[cmd]:[]);
 }
 const {result,mutations}=await invoke('dm_commit_once','submit',{send_bounds:send});
 assert.deepEqual(mutations,['tap-evidence']);assert.equal(result.status,'sent');
 await assert.rejects(invoke('dm_commit_once','submit_again',{send_bounds:send}));assert.equal(state.taps,1);
});

test('Agent 从当前目标主页直接选择私信入口，未知或伪装的发送坐标均不可作为导航',async t=>{
 const {api,binding,state,observe}=setup(t,createDmStepTools);
 const nav=async fields=>api.invoke({kind:'dm_phone_step',binding,activityKey:'registered_contact',actionName:'step-'+randomUUID(),args:[JSON.stringify({observation_action:await observe(),...fields})]});
 state.start='direct';await nav({op:'open_target'});
 await assert.rejects(nav({op:'tap',control:'send',bounds:send}));
 await assert.rejects(nav({op:'tap',control:'chat_entry',bounds:send}));
 await nav({op:'tap',control:'chat_entry',bounds:entry});assert.equal(state.page,'chat');
 await assert.rejects(nav({op:'input',message:'other'}));
 await nav({op:'tap',control:'editor',bounds:field});
 for(const op of inputSteps)await nav({op});assert.equal(state.page,'typed');
 state.overlap=true;const entered=state.commands.length;
 await assert.rejects(nav({op:'tap',control:'avatar',bounds:send}),/OUTWARD_CONTROL_OVERLAP/);
 assert.equal(state.commands.slice(entered).includes('tap'),false);
 assert.equal(state.burns,0);assert.equal(state.taps,0);
});

test('104 视觉导航拒绝已变化的原始屏幕；旧图原封不动时也不能重复执行',async t=>{
 const {api,binding,state,observe}=setup(t,createDmStepTools);
 const act=async image=>api.invoke({kind:'dm_phone_step',binding,activityKey:'registered_contact',actionName:'x-'+randomUUID(),
   args:[JSON.stringify({op:'open_target',evidence_mode:'vision_only',observation_action:image})]});
 const current=await observe();
 state.page='wrong';await assert.rejects(act(current),/OBSERVATION_SCREEN_CHANGED/);
 assert.ok(!state.commands.includes('open-bound-profile'));
 state.page='self';await act(current);state.page='self';await assert.rejects(act(current),/OBSERVATION_NOT_LATEST/);
 assert.equal(state.commands.filter(c=>c==='open-bound-profile').length,1);assert.equal(state.burns,0);
});
