// Agent 选择当前控件与一次动作。授权、原单、设备和已核身份由宿主验证。
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {checkedObservation,collectVisual,guardedScreen,inspectVisual} from './managed-visual-ui.mjs';
import {need,selected,trustedDir,files,regular,write,artifact,readArtifact,readOrder,senderProof,
  readSendEvidence,scope,sha,deviceReads,commitPrepared} from './managed-send-evidence.mjs';

const buttons=new Set(['open_native','open_menu','enter_chat','check_recipient','focus_editor']);
const operations=new Set([...buttons,'open_target','return_to_chat','type_message']);
function selection(kind,args) {
  need(Array.isArray(args) && args.length===1 && typeof args[0]==='string' && Buffer.byteLength(args[0])<=360,'SELECTION');
  const input=JSON.parse(args[0]);
  need(input && Object.getPrototypeOf(input)===Object.prototype,'SELECTION');
  const commit=kind==='dm_commit_once';
  need(commit || kind==='dm_phone_step' && operations.has(input.op),'OPERATION');
  const keys=commit?['send_bounds']:buttons.has(input.op)?['op','bounds']:['op'];
  need(keys.every(key=>Object.hasOwn(input,key)) && Object.keys(input).every(k=>keys.includes(k)||k==='evidence_mode'),'SELECTION');
  const bounds=commit?input.send_bounds:input.bounds;
  if(commit||buttons.has(input.op))need(typeof bounds==='string' && /^\[\d{1,5},\d{1,5}\]\[\d{1,5},\d{1,5}\]$/.test(bounds),'BOUNDS');
  need(input.evidence_mode===undefined || ['tree_first','vision_only'].includes(input.evidence_mode),'OBSERVATION_MODE');
  return input;
}
export function createDmStepTools({session,prepared,reserve,pause=delay,observePixels=collectVisual,readImage=checkedObservation}) {
  async function invoke(request) {
    const {kind,binding,args}=request,input=selection(kind,args),op=input.op;
    const dir=files(binding),lock=path.join(dir,'active'),journal=path.join(dir,'step.json');
    fs.mkdirSync(lock,{mode:0o700});
    try {
      need(!fs.existsSync(path.join(dir,'attempt.json')),'ATTEMPT_EXISTS');
      const order=readOrder(await prepared(binding),binding);
      const key=sha(JSON.stringify([scope(binding),order]));
      const state=fs.existsSync(journal)?JSON.parse(regular(journal)):{phase:'new'};
      need(!state.key || state.key===key,'ORDER_CHANGED');
      const preferred=binding.business.observation_mode==='vision_only'?'vision_only':'tree_first';
      const mode=input.evidence_mode??state.mode??preferred,visual=mode==='vision_only';
      need(preferred!=='vision_only'||visual,'OBSERVATION_MODE');
      const save=(phase,extra={})=>{
        write(dir,'step.json',JSON.stringify({...state,...extra,phase,mode,key}),true);
        return {phase};
      };
      return await session(binding,async({controller,evidenceRoot,owner})=>{
        trustedDir(evidenceRoot);
        const {foreground,assertCurrent,snap,fields,check,tap}=deviceReads({
          binding,dir,request,visual,controller,evidenceRoot,order,observePixels,readImage
        });
        // 一次导航结果丢失时令旧身份交接失效，重新从批准的目标入口取证。
        async function move(phase,command,extra) {
          save('navigation_unconfirmed',{recipient:null,menu_profile:null});
          await command();
          return save(phase,extra);
        }
        if(op==='open_target'){
          let sender=state.sender;
          if(sender){
            if(sender.visual_action)inspectVisual('sender',fields(sender),null,order);
            else senderProof(regular(readArtifact(dir,sender)).toString(),order);
          }else if(visual){
            sender=await snap('sender');check('sender',sender);await assertCurrent(sender);
          }else{
            const id='dm-'+randomUUID(),raw=await controller(['account-current',id,'--verify-own-profile']);
            senderProof(raw,order);sender=artifact(dir,id+'.txt',raw);
          }
          return move('opened',()=>controller(['open-bound-profile',order.profile_url]),{
            sender,recipient:null,baseline:null,baseline_picture:null,menu_profile:null
          });
        }
        need(state.sender && state.phase!=='navigation_unconfirmed','SENDER_OR_NAVIGATION_UNCONFIRMED');
        if(op==='open_native'||op==='open_menu'||op==='enter_chat'){
          need(['opened','menu'].includes(state.phase),'PHASE');
          const role={open_native:'web',open_menu:'profile',enter_chat:'entry'}[op];
          const ref=await snap(role),control=check(role,ref);
          if(op==='enter_chat')need(control.target_verified || state.phase==='menu'&&state.menu_profile,'TARGET_PROFILE_REQUIRED');
          const point=selected(control,input.bounds,visual);
          return move({open_native:'opened',open_menu:'menu',enter_chat:'chat'}[op],()=>tap(point),{
            menu_profile:op==='open_menu'?ref:null,entry_verified:op==='enter_chat',recipient:null,baseline:null,baseline_picture:null
          });
        }
        let baseline=state.baseline;
        if(baseline && Boolean(baseline.visual_action)!==visual){
          need(visual && state.baseline_picture,'BASELINE_MODE_CHANGED');
          const image=state.baseline_picture;
          baseline=await snap('focus',{id:'dm-'+randomUUID(),file:readArtifact(dir,image),sha256:image.sha256});
          need(baseline.image_sha256===image.sha256,'BASELINE_PICTURE_CHANGED');
          check('focus',baseline);
        }
        if(op==='check_recipient'){
          const draft=state.phase==='typed';
          need(draft || ['opened','chat','empty_verified'].includes(state.phase),'PHASE');
          const role=draft?'avatar':'avatar_empty',ref=await snap(role);
          const point=selected(check(role,ref,baseline),input.bounds,visual);
          if(!draft){check('focus',ref,baseline);baseline=ref;}
          return move(draft?'draft_profile':'empty_profile',()=>tap(point),{baseline,recipient:null});
        }
        if(op==='return_to_chat'){
          const draft=state.phase==='draft_profile';
          need(draft || state.phase==='empty_profile','PHASE');
          const recipient=await snap('identity');
          check('identity',recipient);await assertCurrent(recipient);await foreground();
          return move(draft?'draft_verified':'empty_verified',()=>controller(['back']),{baseline,recipient});
        }
        if(op==='focus_editor'){
          const verified=state.phase==='empty_verified' && state.recipient || state.phase==='chat' && state.entry_verified;
          need(verified,'RECIPIENT_REQUIRED');
          const ref=await snap('focus'),point=selected(check('focus',ref,baseline),input.bounds,visual);
          let baselinePicture=null;
          if(!visual){
            const image=await guardedScreen(controller,evidenceRoot);
            baselinePicture=artifact(dir,image.id+'-empty.png',regular(image.file,24*1024**2));
            need(baselinePicture.sha256===image.sha256,'BASELINE_PICTURE_CHANGED');
          }
          return move('focused',()=>tap(point),{baseline:ref,baseline_picture:baselinePicture,entry_verified:true});
        }
        if(op==='type_message'){
          need(state.phase==='focused' && state.entry_verified,'EDITOR_OR_RECIPIENT_REQUIRED');
          const empty=await snap('focus');check('focus',empty,baseline);await assertCurrent(empty);await foreground();
          return move('typed',()=>controller(visual?['text-input-visual',order.message,'dm-'+randomUUID()]:
            ['text-input',order.message]),{baseline,recipient:null});
        }
        need(state.phase==='draft_verified' && state.recipient && Boolean(state.recipient.visual_action)===visual,'DRAFT_RECIPIENT_REQUIRED');
        const returned=await snap('ready');
        selected(check('ready',returned,baseline),input.send_bounds,visual);await assertCurrent(returned);
        return commitPrepared({binding,dir,request,owner,order,visual,returned,recipient:state.recipient,baseline,
          state,input,reserve,readImage,controller,evidenceRoot,foreground,snap,check,pause});
      });
    }finally{fs.rmdirSync(lock);}
  }
  return {invoke,read:request=>readSendEvidence(request,readImage)};
}
export async function invokeCapability(request) {
  const [{withPhoneSession},{readPreparedOrder,reserveSendOnce}]=await Promise.all([
    import('../registered-phone-tools.mjs'),import('./managed-order-tools.mjs')
  ]);
  return createDmStepTools({session:withPhoneSession,prepared:readPreparedOrder,reserve:reserveSendOnce}).invoke(request);
}
