import {activityToolKinds} from './binding.mjs';
// 私信工具的像素证据适配器。独立读图者只看原图，永远收不到订单、预期正文或账号。
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {randomUUID} from 'node:crypto';
import {capturePhoneArtifact,recordPhoneEvent,readPhoneActivityHistory,readLocalFile,digest,name} from '../registered-phone-evidence.mjs';
import {invokeCapability as observe,readVisualObservation} from './visual-observation.mjs';

const pages={sender:'self',identity:'profile',profile:'profile',web:'web'};
const controls={web:'dm_native_bounds',profile:'dm_menu_bounds',focus:'dm_editor_bounds',ready:'dm_send_bounds',avatar:'dm_recipient_avatar_bounds'};
function need(ok,reason){if(!ok)throw Error('MANAGED_DM_VISUAL_'+reason);}
export function visualFields(mode){
 if(mode==='entry')return ['dm_page','douyin_id','dm_entry_bounds'];
 if(mode==='avatar_empty')return [...visualFields('focus'),'dm_recipient_avatar_bounds'];
 if(Object.hasOwn(pages,mode))return ['dm_page','douyin_id',...(controls[mode]?[controls[mode]]:[])];
 need(['focus','ready','after','avatar'].includes(mode),'MODE');
 return ['dm_page','dm_chat_title','dm_editor_value','dm_outgoing_messages','dm_risk',...(mode==='after'?[]:
   mode==='focus'?['dm_editor_bounds']:['dm_send_bounds','dm_recipient_avatar_bounds'])];
}
function control(bounds){
 const m=typeof bounds==='string'&&/^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$/.exec(bounds);
 need(m,'CONTROL');const [l,t,r,b]=m.slice(1).map(Number);need(l<r&&t<b,'CONTROL');
 return {bounds,point:[Math.floor((l+r)/2),Math.floor((t+b)/2)]};
}
export function inspectVisual(mode,f,baseline,order){
 if(mode==='entry'){
  need(f.dm_page==='menu'||(f.dm_page==='profile'&&f.douyin_id===order.target_douyin_id),'TARGET_PAGE');
  return {...control(f.dm_entry_bounds),target_verified:f.dm_page==='profile'};
 }
 if(Object.hasOwn(pages,mode)){
  need(f.dm_page===pages[mode],'PAGE');
  need(f.douyin_id===(mode==='sender'?order.sender_douyin_id:order.target_douyin_id),'ACCOUNT');
  return controls[mode]?control(f[controls[mode]]):{target_verified:true};
 }
 need(f.dm_page==='chat'&&typeof f.dm_chat_title==='string'&&f.dm_chat_title.trim()&&(!baseline||baseline.dm_chat_title===f.dm_chat_title),'CHAT');
 if(mode==='after'&&['restricted','rate_limited'].includes(f.dm_risk))return {status:f.dm_risk};
 need(f.dm_risk==='clear'&&typeof f.dm_outgoing_messages==='string','RISK');
 const bubbles=JSON.parse(f.dm_outgoing_messages);need(Array.isArray(bubbles)&&bubbles.every(x=>typeof x==='string'&&x.length),'BUBBLES');
 need(order.message!=='EMPTY_FIELD','EDITOR_AMBIGUOUS');
 const count=bubbles.filter(x=>x===order.message).length;
 if(mode==='after')return {status:count===1&&bubbles.at(-1)===order.message&&f.dm_editor_value==='EMPTY_FIELD'?'sent':'unknown'};
 need(count===0,'ALREADY_VISIBLE');
 need(f.dm_editor_value===(['focus','avatar_empty'].includes(mode)?'EMPTY_FIELD':order.message),'EDITOR');
 return control(f[mode==='avatar_empty'?'dm_recipient_avatar_bounds':controls[mode]]);
}
export function checkedObservation(binding,actionName,activityKey){
 const row=readVisualObservation({binding,activityKey:name(activityKey),actionName:name(actionName)});
 need(row.image_source.kind==='phone_screenshot','SOURCE');
 return row;
}
export async function guardedScreen(controller,evidenceRoot){
 const id='dm-'+randomUUID();await controller(['snapshot-evidence',id]);
 const file=path.join(evidenceRoot,id+'.png');
 return {id,file,sha256:digest(readLocalFile(file,24*1024**2))};
}
export async function collectVisual(request,host,mode,source){
 const {binding,identity,activityKey}=request;name(activityKey);
 const {id,file,sha256}=source??await guardedScreen(host.controller,host.evidenceRoot);
 const fields=visualFields(mode);
 // 同一运行重新拍下完全相同的画面时复用原有独立读图。发送结果与延后风险观察分别留取原件。
 if(mode!=='after'&&sha256){
  const history=readPhoneActivityHistory({binding,activityKey});
  for(const event of history.reverse()){
   if(event.kind!=='phone_screenshot'||event.stage!=='completed'||event.artifact?.sha256!==sha256||!event.action_name.startsWith('dm-'))continue;
   let previous;
   try{previous=checkedObservation(binding,event.action_name,activityKey);}catch(error){if(error.code==='ENOENT')continue;throw error;}
   if(fields.every(key=>Object.hasOwn(previous.raw_object_fields,key)))return {visual_action:event.action_name,image_sha256:sha256};
  }
 }
 const fact=capturePhoneArtifact({binding,activityKey,actionName:id,format:'png',file,cwd:path.join(binding.run_directory,'bundle')});
 recordPhoneEvent({binding,activityKey,actionName:id,kind:'phone_screenshot',args:[],artifact:fact,stage:'completed'});
 await observe({kind:'visual_observe',binding,identity,activityKey,actionName:id,args:[JSON.stringify({image_action:id,fields})]});
 return {visual_action:id,image_sha256:fact.sha256};
}
export async function admitVisualClaim(binding,observation,activityKey){
 need(typeof observation==='string','ADMISSION');
 const row=checkedObservation(binding,observation,activityKey);
 const sender=binding.resource.context.sender_id??binding.resource.context.account;
 need(typeof sender==='string'&&sender.length,'SENDER');
 inspectVisual('sender',row.raw_object_fields,null,{sender_douyin_id:sender});
 const manifestPath=path.join(binding.run_directory,'manifest.json');
 const manifest=JSON.parse(readLocalFile(manifestPath,4*1024**2));
 need(manifest.run.task_id===binding.task_id&&manifest.run.run_id===binding.run_id&&manifest.profile?.runtimeRoot,'MANIFEST');
 const kernel=await import(pathToFileURL(path.join(manifest.profile.runtimeRoot,'scripts/commander-workflow/host.mjs')));
 const loaded=kernel.loadCommanderManifest(manifestPath),activity=loaded.profile.skill_runtime.activities[name(activityKey)];
 const tools=activityToolKinds(loaded.profile,activityKey);
 need(loaded.revision===row.verifier.runtime_revision&&activity.checker.mode==='agent'&&
  ['visual_observe','phone_screenshot','order_claim','order_prepare'].every(k=>tools.includes(k)) &&
  (tools.includes('outward_send_once') ||
    tools.includes('dm_commit_once') && (tools.includes('dm_phone_step') || activity.native_adb?.access==='control') ||
    ['phone_guarded_navigate','phone_guarded_send'].every(k=>tools.includes(k))),'CAPABILITY');
 const {withPhoneSession}=await import('../registered-phone-tools.mjs');
 await withPhoneSession(binding,async host=>{
  need(await host.controller(['visual-input-available'])==='visual_input=available','INPUT_UNAVAILABLE');
  const foreground=await host.controller(['foreground']);
  need(/com\.ss\.android\.ugc\.aweme\//.test(foreground)&&!/[\r\n]/.test(foreground),'FOREGROUND');
  need((await guardedScreen(host.controller,host.evidenceRoot)).sha256===row.image_sha256,'SCREEN_CHANGED');
 });
}
