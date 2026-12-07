import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {checkedObservation,collectVisual,guardedScreen,inspectVisual} from './managed-visual-ui.mjs';
import {need,selected,trustedDir,files,regular,write,artifact,readArtifact,readOrder,senderProof,readSendEvidence as read,scope,sha,deviceReads,commitPrepared} from './managed-send-evidence.mjs';
const actions=['observe','open_target','open_native','open_menu','enter_chat','type_message','send_once'];
function selection(action,args,split) {
  const keys=['observe','open_target'].includes(action)?[]:action==='send_once'?['avatar_bounds','send_bounds']:['bounds'];
  need(Array.isArray(args) && (split && !keys.length ? args.length<=1 : args.length===(keys.length?1:0)),'SELECTION');
  if(!args.length)return {};
  need(typeof args[0]==='string' && args[0].length<=240,'SELECTION_SIZE');
  const input=JSON.parse(args[0]);
  const modes=['tree_first','vision_only'];
  need(input && Object.getPrototypeOf(input)===Object.prototype && Object.keys(input).every(k=>
    keys.includes(k) || split && k==='evidence_mode' && modes.includes(input[k])) &&
    keys.every(k=>typeof input[k]==='string' && /^\[\d{1,5},\d{1,5}\]\[\d{1,5},\d{1,5}\]$/.test(input[k])),'SELECTION');
  return input;
}
export function createSendTools({session,prepared,reserve,pause=delay,observePixels=collectVisual,readImage=checkedObservation}) {
  async function invoke(request) {
    const {binding,kind,actionName:receiptName,args}=request;
    const split=kind!=='outward_send_once';
    // Kernel 以完整动作名寻址回执；新观察/已证未执行的选择须用独立序号。
    const actionName=typeof receiptName==='string'?receiptName.replace(/-(?:[2-9]|[1-9][0-9]{1,2})$/,''):'';
    need(actions.includes(actionName) && (!split ||
      kind==='phone_guarded_navigate' && actionName!=='send_once' ||
      kind==='phone_guarded_send' && actionName==='send_once'),'OPERATION');
    const input=selection(actionName,args,split);
    const dir=files(binding),stateFile=path.join(dir,'navigation.json'),lock=path.join(dir,'active');
    fs.mkdirSync(lock,{mode:0o700});
    try{
      const state=fs.existsSync(stateFile)?JSON.parse(regular(stateFile)):{phase:'new'};
      if(actionName==='observe')return {phase:state.phase,attempt_protected:fs.existsSync(path.join(dir,'attempt.json')),
        observation:'新观察可用 observe-2；只有已证未触机的导航可重新选节点并使用新动作名；未知发送只读独立证据。'};
      need(!fs.existsSync(path.join(dir,'attempt.json')),'ATTEMPT_EXISTS');
      const preferred=binding.business.observation_mode==='vision_only'?'vision_only':'tree_first';
      const mode=split?(input.evidence_mode??state.mode??preferred):preferred;
      need(preferred!=='vision_only'||mode==='vision_only','OBSERVATION_MODE');
      const switchToPixels=split && actionName==='send_once' && mode==='vision_only' &&
        state.mode==='tree_first' && Boolean(state.baseline_picture);
      need(actionName!=='send_once'||!state.mode||state.mode===mode||switchToPixels,'DRAFT_MODE_CHANGED');
      const visual=mode==='vision_only';
      const order=readOrder(await prepared(binding),binding);
      const key=sha(JSON.stringify([scope(binding),order]));
      need(!state.key || state.key===key,'ORDER_CHANGED');
      const save=(phase,extra={})=>{
        write(dir,'navigation.json',JSON.stringify({...state,...extra,key,phase,mode}),true);
        return {phase};
      };
      return await session(binding,async({controller,evidenceRoot,owner})=>{
        trustedDir(evidenceRoot);
        const {foreground,assertCurrent,snap,fields,check,tap}=deviceReads({binding,dir,request,visual,controller,evidenceRoot,observePixels,readImage,order});
        if(actionName==='open_target'){
          const id='dm-'+randomUUID();
          let sender=state.sender;
          if(sender){
            if(sender.visual_action)inspectVisual('sender',fields(sender),null,order);
            else senderProof(regular(readArtifact(dir,sender)).toString(),order);
          }else if(visual){
            sender=await snap('sender');check('sender',sender);await assertCurrent(sender);
          }else{
            const output=await controller(['account-current',id,'--verify-own-profile']);
            senderProof(output,order);sender=artifact(dir,id+'.txt',output);
          }
          await controller(['open-bound-profile',order.profile_url]);
          return save('opened',{sender,baseline:null,menu_profile:null});
        }
        need(state.sender,'SENDER_REQUIRED');
        if(actionName==='open_native'||actionName==='open_menu'){
          const mode=actionName==='open_native'?'web':'profile',ref=await snap(mode);
          await tap(selected(check(mode,ref),input.bounds,visual));
          return save(actionName==='open_native'?'opened':'menu',{baseline:null,menu_profile:actionName==='open_menu'?ref:null});
        }
        if(actionName==='enter_chat'){
          const entry=check('entry',await snap('entry'));
          need(entry.target_verified||state.menu_profile,'TARGET_PROFILE_REQUIRED');
          await tap(selected(entry,input.bounds,visual));await pause(900);
          const baseline=await snap('focus');check('focus',baseline);
          return save('chat',{baseline,menu_profile:null});
        }
        if(actionName==='type_message'){
          let baseline=state.mode===mode || !state.mode ? state.baseline : null;
          if(!baseline){
            const current=await snap('avatar_empty');
            const field=check('focus',current);
            selected(field,input.bounds,visual);
            await tap(check('avatar_empty',current).point);
            await pause(900);
            const recipient=await snap('identity');check('identity',recipient);
            await controller(['back']);await pause(900);
            baseline=await snap('focus');check('focus',baseline,current);
          }
          let baselinePicture=null;
          if(split&&!visual){
            await foreground();
            const original=await guardedScreen(controller,evidenceRoot);
            baselinePicture=artifact(dir,original.id+'-empty.png',regular(original.file,24*1024**2));
            need(original.sha256===baselinePicture.sha256,'BASELINE_PICTURE_CHANGED');
          }
          await tap(selected(check('focus',await snap('focus'),baseline),input.bounds,visual));
          await controller(visual?['text-input-visual',order.message,'dm-'+randomUUID()]:['text-input',order.message]);
          check('ready',await snap('ready'),baseline);
          return save('typed',{baseline,baseline_picture:baselinePicture});
        }
        need(state.phase==='typed','PHASE');
        let baseline=state.baseline;
        if(switchToPixels){
          const file=readArtifact(dir,state.baseline_picture);
          baseline=await snap('focus',{id:'dm-'+randomUUID(),file,sha256:state.baseline_picture.sha256});
          need(baseline.image_sha256===state.baseline_picture.sha256,'BASELINE_PICTURE_CHANGED');
          check('focus',baseline);
        }
        // 聊天 XML 里没有收件人稳定号。临发时从该聊天的头像回到原生主页，核对号码后原路返回。
        const fromChat=await snap('ready');
        selected(check('ready',fromChat,baseline),input.send_bounds,visual);
        await tap(selected(check('avatar',fromChat,baseline),input.avatar_bounds,visual));
        await pause(900);
        const recipient=await snap('identity');check('identity',recipient);
        await controller(['back']);await pause(900);
        const returned=await snap('ready');
        selected(check('ready',returned,baseline),input.send_bounds,visual);
        await assertCurrent(returned);
        return commitPrepared({binding,dir,request,owner,order,visual,returned,recipient,baseline,state,input,reserve,readImage,controller,evidenceRoot,foreground,snap,check,pause});
      });
    }finally{fs.rmdirSync(lock);}
  }
  return {invoke,read:request=>read(request,readImage)};
}
async function production(){
  const [{withPhoneSession},{readPreparedOrder,reserveSendOnce}]=await Promise.all([
    import('../registered-phone-tools.mjs'),import('./managed-order-tools.mjs')]);
  return createSendTools({session:withPhoneSession,prepared:readPreparedOrder,reserve:reserveSendOnce});
}
export async function invokeCapability(request){return (await production()).invoke(request);}
export const readSendEvidence=read;
export {readFact} from './managed-send-evidence.mjs';
