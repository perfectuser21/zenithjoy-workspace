import {verifySendObservations} from './managed-send-observations.mjs';
// Agent 选择当前控件与一次动作。授权、原单、设备和已核身份由宿主验证。
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {dmInput,editOrderDraft} from './managed-dm-input.mjs';
import {name,readPhoneActivityHistory,readPhoneArtifact} from '../registered-phone-evidence.mjs';
import {checkedObservation,collectVisual,guardedScreen,inspectVisual} from './managed-visual-ui.mjs';
import {need,selected,trustedDir,files,regular,write,artifact,readArtifact,readOrder,senderProof,
  readSendEvidence,scope,sha,deviceReads,commitPrepared} from './managed-send-evidence.mjs';

const controls=new Set(['native_link','menu','chat_entry','avatar','editor']);
const operations=new Set(['open_target','tap','back']);
function selection(kind,args) {
  need(Array.isArray(args) && args.length===1 && typeof args[0]==='string' && Buffer.byteLength(args[0])<=(kind==='dm_commit_once'?1200:360),'SELECTION');
  const input=JSON.parse(args[0]);
  need(input && Object.getPrototypeOf(input)===Object.prototype,'SELECTION');
  const commit=kind==='dm_commit_once';
  need(commit || kind==='dm_phone_step' && (operations.has(input.op)||dmInput(input.op)),'OPERATION');
  if(input.op==='tap')need(controls.has(input.control),'CONTROL');
  const keys=commit?['send_bounds']:input.op==='tap'?['op','control','bounds']:['op'];
  if(commit && input.observations!==undefined)keys.push('observations');
  if(!commit){
    need(typeof input.observation_action==='string','OBSERVATION_REQUIRED');
    name(input.observation_action);keys.push('observation_action');
  }
  need(keys.every(key=>Object.hasOwn(input,key)) && Object.keys(input).every(k=>keys.includes(k)||k==='evidence_mode'),'SELECTION');
  const bounds=commit?input.send_bounds:input.bounds;
  if(commit||input.op==='tap')need(typeof bounds==='string' && /^\[\d{1,5},\d{1,5}\]\[\d{1,5},\d{1,5}\]$/.test(bounds),'BOUNDS');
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
      const key=sha(JSON.stringify([scope(binding),order,request.activityKey]));
      const state=fs.existsSync(journal)?JSON.parse(regular(journal)):{};
      need(!state.key || state.key===key,'ORDER_CHANGED');
      need(!state.input_unknown,'INPUT_RESULT_UNKNOWN');
      need(!state.input_session || dmInput(op),'INPUT_RESTORE_REQUIRED');
      const preferred=binding.business.observation_mode==='vision_only'?'vision_only':'tree_first';
      const mode=input.evidence_mode??state.mode??preferred,visual=mode==='vision_only';
      need(preferred!=='vision_only'||visual,'OBSERVATION_MODE');
      let observationSequence=state.observation_sequence??0;
      const save=proof=>{
        // 独立视觉验收可能在原图后又留取读回；这些动作前的图也随本次变更一起消费。
        const seen=readPhoneActivityHistory(request).at(-1)?.sequence??0;
        observationSequence=Math.max(observationSequence,seen);
        write(dir,'step.json',JSON.stringify({key,mode,sender:state.sender,observation_sequence:observationSequence,...proof}),true);
      };
      return await session(binding,async({controller,evidenceRoot,owner})=>{
        trustedDir(evidenceRoot);
        const {foreground,assertCurrent,snap:liveSnap,fields,check,tap}=deviceReads({
          binding,dir,request,visual,controller,evidenceRoot,order,observePixels,readImage
        });
        if(input.observations){
          const proof=verifySendObservations({request,order,dir,visual,readImage,check});
          const returned=await liveSnap('ready');
          need((returned.sha256??returned.image_sha256)===(proof.returned.sha256??proof.returned.image_sha256),'RETURNED_SCREEN_CHANGED');
          selected(check('ready',returned,proof.baseline),input.send_bounds,visual);
          await assertCurrent(returned);
          return commitPrepared({binding,dir,request,owner,order,visual,returned,recipient:proof.recipient,baseline:proof.baseline,
            state:{sender:proof.sender},input,reserve,readImage,controller,evidenceRoot,foreground,snap:liveSnap,check,pause});
        }
        let source,currentTree;
        if(op){
          const last=readPhoneActivityHistory(request).at(-1);
          need(last?.kind===(visual?'phone_screenshot':'phone_tree') && last.stage==='completed'
            && last.action_name===input.observation_action && last.sequence>observationSequence,'OBSERVATION_NOT_LATEST');
          const original=readPhoneArtifact({...request,actionName:last.action_name,format:visual?'png':'xml'});
          need(original.sha256===last.artifact?.sha256,'OBSERVATION_ORIGINAL_CHANGED');
          if(visual){
            await foreground();source=await guardedScreen(controller,evidenceRoot);
            need(source.sha256===original.sha256,'OBSERVATION_SCREEN_CHANGED');
          }else{
            currentTree=await liveSnap('current');
            need(currentTree.sha256===original.sha256,'OBSERVATION_TREE_CHANGED');
          }
          observationSequence=last.sequence;
        }
        const snap=(role,archive)=>archive?liveSnap(role,archive):currentTree??liveSnap(role,source);
        // 每次变更先撤销上一次页面的临时证明，保留已绑定的发件人和永久发送占位。
        async function move(command,proof={}) {
          save({});
          await command();
          save(proof);
          return {executed:op,control:input.control??null};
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
          return move(()=>controller(['open-bound-profile',order.profile_url]),{sender});
        }
        need(state.sender,'SENDER_REQUIRED');
        const role={native_link:'web',menu:'profile',chat_entry:'entry'}[input.control];
        if(role){
          const ref=await snap(role),control=check(role,ref);
          if(role==='entry')need(control.target_verified || state.menu_profile,'TARGET_PROFILE_REQUIRED');
          const point=selected(control,input.bounds,visual);
          return move(()=>tap(point),{menu_profile:role==='profile'?ref:null,entry_verified:role==='entry'});
        }
        if(op==='back' && !state.avatar_probe){
          await foreground();
          return move(()=>controller(['back']));
        }
        let baseline=state.baseline;
        if(baseline && Boolean(baseline.visual_action)!==visual){
          need(visual && state.baseline_picture,'BASELINE_MODE_CHANGED');
          const image=state.baseline_picture;
          baseline=await snap('focus',{id:'dm-'+randomUUID(),file:readArtifact(dir,image),sha256:image.sha256});
          need(baseline.image_sha256===image.sha256,'BASELINE_PICTURE_CHANGED');
          check('focus',baseline);
        }
        if(input.control==='avatar'){
          const role=state.draft?'avatar':'avatar_empty',ref=await snap(role);
          const point=selected(check(role,ref,baseline),input.bounds,visual);
          if(state.draft){
            const [left,top,right,bottom]=check('ready',ref,baseline).bounds.match(/\d+/g).map(Number);
            need(point[0]<left || point[0]>=right || point[1]<top || point[1]>=bottom,'OUTWARD_CONTROL_OVERLAP');
          }else{
            check('focus',ref,baseline);
            baseline=ref;
          }
          return move(()=>tap(point),{avatar_probe:true,draft:!!state.draft,baseline,baseline_picture:state.baseline_picture});
        }
        if(op==='back'){
          const recipient=await snap('identity');
          check('identity',recipient);await assertCurrent(recipient);await foreground();
          return move(()=>controller(['back']),{baseline,baseline_picture:state.baseline_picture,
            entry_verified:!state.draft,draft_recipient:state.draft?recipient:null,draft:!!state.draft});
        }
        if(input.control==='editor'){
          need(state.entry_verified,'RECIPIENT_REQUIRED');
          const ref=await snap('focus'),point=selected(check('focus',ref,baseline),input.bounds,visual);
          let baselinePicture=null;
          if(!visual){
            const image=await guardedScreen(controller,evidenceRoot);
            baselinePicture=artifact(dir,image.id+'-empty.png',regular(image.file,24*1024**2));
            need(baselinePicture.sha256===image.sha256,'BASELINE_PICTURE_CHANGED');
          }
          return move(()=>tap(point),{baseline:ref,baseline_picture:baselinePicture,editor_verified:true});
        }
        if(dmInput(op)){
          return editOrderDraft({request,op,order,state:{...state,baseline},controller,save,checkEmpty:async()=>{
            const empty=await snap('focus');check('focus',empty,baseline);await assertCurrent(empty);await foreground();
          }});
        }
        need(state.draft_recipient && Boolean(state.draft_recipient.visual_action)===visual,'DRAFT_RECIPIENT_REQUIRED');
        const returned=await snap('ready');
        selected(check('ready',returned,baseline),input.send_bounds,visual);await assertCurrent(returned);
        return commitPrepared({binding,dir,request,owner,order,visual,returned,recipient:state.draft_recipient,baseline,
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
