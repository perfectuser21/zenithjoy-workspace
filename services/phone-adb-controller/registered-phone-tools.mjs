import {checkRecordingGrant} from './registered-activity/qualification-budget.mjs';
import path from 'node:path';
import {captureId,extractPhoneFrame,observePhoneRecording,readPhoneRecording} from './registered-phone-recording.mjs';
import {approvedDraftText,capturePhoneArtifact,digest,name,need,readLocalFile,readPhoneArtifact,readPhoneActivityHistory,recordPhoneEvent,serializePhone,withEpochPreflightObservation} from './registered-phone-evidence.mjs';
import {acquirePhoneLease,inspectCentralLease,inspectLease,phoneHost,preparePhoneEpoch,releasePhoneLease,requirePhoneLease} from './registered-phone-lease.mjs';

import {inputCommand,inputResult,isPhoneInput,openPhoneInputs,planPhoneInput} from './registered-phone-input.mjs';

const noArgs = {phone_foreground:['foreground'],
  phone_paste:['paste'],phone_back:['back'],
  phone_return_safe_desktop:['home-once']};
const androidBounds=/^\[\d{1,5},\d{1,5}\]\[\d{1,5},\d{1,5}\]$/;
const decimal = v => typeof v==='string' && /^(?:0|[1-9][0-9]{0,4})$/.test(v);

function boundAndroidPackage(binding,error) {
  const pkg=binding?.resource?.context?.android_package;
  need(typeof pkg==='string'&&pkg.length<=255&&/^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/.test(pkg),error);
  return pkg;
}

export function phoneCommand(kind,args,evidenceId,recordId,binding) {
  need(Array.isArray(args)&&args.every(v=>typeof v==='string'&&!v.includes('\0')),'ARGS');
  if(isPhoneInput(kind))return inputCommand({kind,args,evidenceId,state:recordId,
    packageName:boundAndroidPackage(binding,'TEXT_PACKAGE'),approve:values=>requireApprovedText(binding,values,true)});
  if(Object.hasOwn(noArgs,kind)){
    need(args.length===0,'ARGS');return {argv:noArgs[kind]};
  }
  if(kind==='phone_screenshot'||kind==='phone_tree'){
    need(args.length===0,'ARGS'); name(evidenceId);
    const tree=kind==='phone_tree';
    return {argv:[tree?'ui-tree-once':'snapshot-evidence',evidenceId],format:tree?'xml':'png',stem:evidenceId};
  }
  if(kind==='phone_tap'||kind==='phone_swipe'){
    const tap=kind==='phone_tap';
    need(args.length===(tap?2:5)&&args.every(decimal)&&(tap||(Number(args[4])>0&&Number(args[4])<=5000)),'COORDINATES');
    return {argv:[tap?'tap':'swipe',...args]};
  }
  if(kind==='phone_open_self'){
    need(args.length===2&&androidBounds.test(args[1])&&name(recordId),'SELF_TAB_SCOPE');
    return {argv:['open-self-tab',recordId,evidenceId,args[1]]};
  }
  if(kind==='phone_open_pasted_profile'){
    need(args.length===1 && typeof recordId==='string' && /^https:\/\/(?:www\.douyin\.com\/user\/[\w-]{1,180}|v\.douyin\.com\/[\w-]{1,80}\/?)$/.test(recordId),'OBSERVED_URL');
    return {argv:['open-bound-profile',recordId]};
  }
  if(kind==='phone_open_url'){
    need(args.length===1&&/^https:\/\/www\.douyin\.com\/video\/\d{12,24}$/.test(args[0]),'URL');
    return {argv:['open-bound-video-url',args[0]]};
  }
  if(kind==='phone_close_app'||kind==='phone_open_app'){
    need(args.length===0,'ARGS');
    const action=kind==='phone_open_app'?'open-bound-app':'close-bound-app';
    return {argv:[action,boundAndroidPackage(binding,'APP_PACKAGE')]};
  }
  if(kind==='phone_text'){
    const pkg=boundAndroidPackage(binding,'TEXT_PACKAGE');
    requireApprovedText(binding,args);
    return {argv:['text-input-focused',pkg,args[0],name(evidenceId)]};
  }
  if(kind==='phone_record_start'){
    need(args.length>=1&&args.length<=2&&decimal(args[0])&&Number(args[0])>=5&&Number(args[0])<=320 &&
      (args.length===1||/^\d{12,24}$/.test(args[1])),'RECORD_SCOPE');
    return {argv:['record-bound-start',boundAndroidPackage(binding,'APP_PACKAGE'),name(evidenceId),args[0]]};
  }
  if(kind==='phone_record_status'&&!args.length){
    return {argv:['record-bound-observe',boundAndroidPackage(binding,'APP_PACKAGE'),name(evidenceId)]};
  }
  if(['phone_record_status','phone_record_stop','phone_record_audio'].includes(kind)){
    need(args.length===1 && name(recordId),'RECORD_SCOPE');
    if(kind==='phone_record_status')return {argv:['record-status',recordId]};
    if(kind==='phone_record_stop')return {argv:['record-bound-stop',boundAndroidPackage(binding,'APP_PACKAGE'),recordId]};
    return {argv:['record-extract-audio',recordId],format:'wav',stem:recordId+'.16k'};
  }
  throw Error('REGISTERED_PHONE_CAPABILITY');
}

export async function withPhoneSession(binding,callback) {
  return await serializePhone(binding,async()=>{
    const host=phoneHost(binding);
    await requirePhoneLease(binding,host);
    return await callback(host);
  });
}
const invocationKind=kind=>isPhoneInput(kind)||Object.hasOwn(noArgs,kind)||['phone_preflight','phone_release','phone_screenshot','phone_tree',
  'phone_tap','phone_swipe','phone_text','phone_close_app','phone_open_app','phone_open_url','phone_open_pasted_profile','phone_open_self','phone_record_start','phone_record_status','phone_record_stop','phone_record_audio','phone_record_frame'].includes(kind);
function describeCapture(fact,binding) {
  if(fact.format==='png') return {artifact:fact,image_ref:{path:fact.path,sha256:fact.sha256,mime_type:'image/png'}};
  if(fact.format==='wav')return {artifact:fact};
  const {bytes}=readPhoneArtifact({binding,activityKey:fact.activity_key,actionName:fact.action_name,format:'xml'});
  const xml=bytes.toString('utf8');
  // 原件完整；返回有文字、交互行为或语义标注的可见控件，保留坐标。
  const nodes=[];let used=0,count=0;
  for(const [tag]of xml.matchAll(/<node\b[^>]*>/g)){
    const attributes=Object.fromEntries([...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map(([,key,val])=>[key,val]));
    if(!(attributes.text||attributes['content-desc']||attributes.clickable==='true'||attributes.scrollable==='true'||attributes.focused==='true'))continue;
    count++;
    const summary=Object.fromEntries(['text','content-desc','resource-id','class','bounds','clickable','scrollable','focused','package'].filter(k=>attributes[k]&&attributes[k]!=='false').map(k=>[k,attributes[k]]));
    const size=Buffer.byteLength(JSON.stringify(summary))+1;
    if(used+size<=20000){nodes.push(summary);used+=size;}
  }
  return {artifact:fact,nodes,returned_nodes:nodes.length,matching_nodes:count};
}

function readTreePage({binding,activityKey,identity,args}) {
  need(identity.activity_key===activityKey,'IDENTITY');
  need(Date.now()<binding.deadline_ms,'DEADLINE');
  need((args.length===2 || args.length===3) && args.slice(1).every(v=>/^(0|[1-9]\d{0,7})$/.test(v)),'TREE_PAGE_ARGS');
  const source=name(args[0]),offset=Number(args[1]),limit=Number(args[2]??4096);
  need(limit>=4 && limit<=4096,'TREE_PAGE_LIMIT');
  const origin=readPhoneActivityHistory({binding,activityKey}).find(event=>
    event.action_name===source && event.kind==='phone_tree' && event.stage==='completed' && event.args.length===0);
  need(origin?.artifact?.format==='xml','TREE_PAGE_SOURCE');
  const {bytes,sha256}=readPhoneArtifact({binding,activityKey,actionName:source,format:'xml'});
  need(origin.artifact.sha256===sha256,'TREE_PAGE_SOURCE');
  const boundary=index=>index===bytes.length || (bytes[index]&0xc0)!==0x80;
  need(offset<=bytes.length && boundary(offset),'TREE_PAGE_OFFSET');
  let end=Math.min(offset+limit,bytes.length);
  while(!boundary(end))end--;
  return {snapshot_action:source,snapshot_sha256:sha256,total_bytes:bytes.length,offset,
    text:bytes.toString('utf8',offset,end),next_offset:end<bytes.length?end:null};
}
export function pastedProfileLink(bytes){
  const inputs=[];
  const xml=bytes.toString('utf8');
  for(const [tag]of xml.matchAll(/<node\b[^>]*>/g)){
    const a=Object.fromEntries([...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map(([,k,v])=>[k,v]));
    if(a.focused==='true'&&a.class==='android.widget.EditText'&&a.package==='com.ss.android.ugc.aweme')inputs.push(a.text??'');
  }
  need(inputs.length===1,'PASTED_INPUT');
  const urls=[...inputs[0].matchAll(/https?:\/\/[^\s<>，。！？「」【】]+/g)].map(([v])=>v);
  need(urls.length===1&&/^https:\/\/(?:www\.douyin\.com\/user\/[\w-]{1,180}|v\.douyin\.com\/[\w-]{1,80}\/?)$/.test(urls[0]),'OBSERVED_URL');
  return urls[0];
}
export function phoneActionUsesVision(kind,args,visionOnly) {
  const scopedOpen=kind==='phone_open_pasted_profile'||(kind==='phone_open_self'&&!androidBounds.test(args[1]));
  return visionOnly || (args.length===2 && (scopedOpen || (kind==='phone_text' && args[1]==='vision_only')));
}
function previousPhoneAction(prior) {
  return prior.findLast(event=>!['phone_tree','phone_screenshot','phone_foreground'].includes(event.kind));
}
function requireApprovedText(binding,args,allowPrepared=false){
  const configured=binding.resource.phone_text_fields;
  const fields=Array.isArray(configured)&&configured.every(k=>/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(k))?configured:[];
  need(args.length===1 && typeof args[0]==='string' && args[0].length>0 && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(args[0]) && Buffer.byteLength(args[0])<=6000 &&
    (fields.some(k=>Object.hasOwn(binding.business??{},k) && typeof binding.business[k]==='string'&&binding.business[k]===args[0]) ||
    allowPrepared&&approvedDraftText(binding,args[0])),'TEXT_SCOPE');
}
export function visionInput(binding,args,prior){
  requireApprovedText(binding,args);
  const latest=prior.at(-1),tap=previousPhoneAction(prior);
  need(latest?.stage==='completed'&&latest.kind==='phone_screenshot'&&tap?.stage==='completed'&&tap.kind==='phone_tap','VISUAL_INPUT_REQUIRES_FOCUSED_SCREEN');
  return latest.action_name;
}
export async function invokeCapability(request) {
  const {kind,identity,binding,actionName,activityKey,args,cwd}=request;
  need(identity?.task_id===binding.task_id && identity?.run_id===binding.run_id && invocationKind(kind),'IDENTITY');
  name(activityKey);name(actionName);
  need(Array.isArray(args)&&args.every(x=>typeof x==='string'),'ARGS');
  const event={binding,activityKey,actionName,kind,args};
  const visionOnly=binding.business?.observation_mode==='vision_only';
  if(visionOnly)need(kind!=='phone_tree','VISION_ONLY_TREE_FORBIDDEN');
  const visual=phoneActionUsesVision(kind,args,visionOnly);
  return await serializePhone(binding,async()=>{
    if(kind==='phone_tree' && args.length>0)return readTreePage(request);
    const epoch=kind==='phone_preflight'?await preparePhoneEpoch(binding):undefined;
    const prior=readPhoneActivityHistory({binding,activityKey});
    need(!prior.some(e=>e.action_name===actionName),'ACTION_REUSED');
    const input=isPhoneInput(kind)?planPhoneInput({kind,args,actionName,binding,activityKey,prior}):undefined;
    if(input?.query)return input.query;
    const host=phoneHost(binding,{ordinaryActivity:true}),eid=captureId(activityKey,actionName);
    let command;
    if(input){
      event.args=input.eventArgs;
      command=phoneCommand(kind,args,eid,input.state,binding);
    }else if(kind==='phone_preflight'||kind==='phone_release'){
      need(args.length===0,'ARGS');
      if(kind==='phone_release')need(openPhoneInputs({binding,activityKey,prior}).length===0,'INPUT_RESTORE_REQUIRED');
    }
    else if(kind==='phone_open_self'&&visual){
      const {visualSelfCommand}=await import('./registered-activity/visual-self-tab.mjs');
      command=visualSelfCommand(request,prior,eid);
    }else if(kind==='phone_record_frame'){
      need(args.length===3&&args.slice(0,2).every(name)&&decimal(args[2]),'RECORD_FRAME');
    }else {
      if(kind==='phone_open_url')need(typeof args[0]==='string'&&binding.business?.scope?.video_ids?.includes(args[0].split('/').at(-1)),'URL_SCOPE');
      const record=kind==='phone_record_status'?args.length>0:['phone_record_stop','phone_record_audio'].includes(kind);
      if(record)need(prior.some(e=>e.kind==='phone_record_start'&&e.stage==='completed'&&e.action_name===args[0]),'RECORD_BINDING');
      if(kind==='phone_record_start'&&args.length===2)need(binding.business?.scope?.video_ids?.includes(args[1]),'RECORD_TARGET');
      if(kind==='phone_record_start')checkRecordingGrant(binding.business,args,prior);
      let reference=record?captureId(activityKey,args[0]):undefined;
      if(kind==='phone_open_self'){
        need(args.length===2 && androidBounds.test(args[1]) && prior.at(-1)?.stage==='completed' && prior.at(-1)?.kind==='phone_tree' && prior.at(-1)?.action_name===args[0],'SELF_TAB_HISTORY');
        const proof=readPhoneArtifact({binding,activityKey,actionName:args[0],format:'xml'});
        reference=captureId(activityKey,args[0]);
        const captured=path.join(host.evidenceRoot,reference+'.xml');
        need(digest(readLocalFile(captured,8*1024**2))===proof.sha256,'SELF_TAB_CAPTURE');
      }
      if(kind==='phone_open_pasted_profile'&&visual){
        const paste=previousPhoneAction(prior);
        need(args.length===2&&prior.at(-1)?.stage==='completed'&&prior.at(-1).kind==='phone_screenshot'
          &&prior.at(-1).action_name===args[0]&&paste?.stage==='completed'&&paste.kind==='phone_paste','PASTE_HISTORY');
        const {readVisualObservation}=await import('./registered-activity/visual-observation.mjs');
        const obs=readVisualObservation({binding,activityKey,actionName:args[1]});
        const urls=obs.raw_object_fields.search_value?.match(/https?:\/\/[^\s]+/g);
        need(obs.image_action===args[0]&&obs.image_sha256===prior.at(-1).artifact?.sha256
          &&urls?.length===1&&/^https:\/\/v\.douyin\.com\/[A-Za-z0-9_-]+\/$/.test(urls[0]),'OBSERVED_URL');
        reference=urls[0];
      }else if(kind==='phone_open_pasted_profile'){
        need(args.length===1 && prior.at(-1)?.stage==='completed' && prior.at(-1)?.kind==='phone_tree' &&
          prior.at(-1)?.action_name===args[0] && prior.at(-3)?.stage==='completed' && prior.at(-3)?.kind==='phone_paste','PASTE_HISTORY');
        const {bytes}=readPhoneArtifact({binding,activityKey,actionName:args[0],format:'xml'});
        reference=pastedProfileLink(bytes);
      }
      if(kind==='phone_text'&&visual){
        const textArgs=args[1]==='vision_only'?args.slice(0,1):args;
        need(args.length<=2,'ARGS');
        const source=visionInput(binding,textArgs,prior);
        readPhoneArtifact({binding,activityKey,actionName:source,format:'png'});
        command=phoneCommand(kind,textArgs,eid,undefined,binding);
      }else{
        command=phoneCommand(kind,visual&&kind==='phone_open_pasted_profile'?args.slice(0,1):args,eid,reference,binding);
      }
    }
    if(!input)recordPhoneEvent({...event,stage:'started'});
    let result;
    if(kind==='phone_preflight'){
      await acquirePhoneLease(binding,host);
      const preflight=()=>host.controller(['preflight']);
      const {output,route}=epoch?await withEpochPreflightObservation(binding,epoch,preflight,{single:true}):{output:await preflight()};
      const state=Object.fromEntries(output.split('\n').filter(line=>line.includes('=')).map(line=>[line.slice(0,line.indexOf('=')),line.slice(line.indexOf('=')+1)]));
      need(state.profile===host.context.profile && state.state==='device' && [host.context.serial,host.context.adb_serial].includes(state.serial),'PREFLIGHT_TARGET');
      if(epoch){
        need(state.hardware_serial===route.hardware_serial,'PREFLIGHT_TARGET');
        await requirePhoneLease(binding);
        need(Date.now()<binding.deadline_ms,'DEADLINE');
      }
      result={task_id:binding.task_id,run_id:binding.run_id,device:{...state,...route},owner:host.owner};
    }else if(kind==='phone_release'){
      result={lease:await releasePhoneLease(binding,host)};
    }else if(kind==='phone_record_frame'){
      const destination=path.join(host.evidenceRoot,eid+'.png');
      const frame=await extractPhoneFrame({binding,activityKey,startAction:args[0],stopAction:args[1],index:Number(args[2]),destination});
      const artifact=capturePhoneArtifact({binding,activityKey,actionName,format:'png',file:destination,cwd});
      result=describeCapture({...artifact,...frame},binding);
    }else{
      await requirePhoneLease(binding,input?.isCleanup?undefined:host);
      if(input)recordPhoneEvent({...event,stage:'started'});
      const output=input?.isCleanup?await host.call(command.argv,true,true):await host.controller(command.argv);
      if(input){
        const part=inputResult(kind,input,output);
        recordPhoneEvent({...event,stage:'completed',artifact:part});
        return {device:host.context.profile,action_name:actionName,...part};
      }
      if(kind==='phone_open_app')need(output==='open_app=app_foreground','APP_FOREGROUND');
      if(kind==='phone_record_stop'){
        const artifact=await observePhoneRecording({binding,activityKey,startAction:args[0]});
        result={artifact,observation:output.slice(0,10000)};
      }else if(command.format){
        const file=path.join(host.evidenceRoot,command.stem+'.'+command.format);
        const fact=capturePhoneArtifact({binding,activityKey,actionName,format:command.format,cwd,file});
        result=describeCapture(fact,binding);
      }else{
        result={device:host.context.profile,action_name:actionName,observation:output.slice(0,12000)};
      }
    }
    recordPhoneEvent({...event,stage:'completed',artifact:result.artifact});
    return result;
  });
}
export async function readFact({kind,args,binding,activityKey,identity}) {
  const source=kind==='brain.device_lock'?'brain:device-locks':'registered-device-controller';
  try{
    need(identity?.task_id===binding.task_id && identity?.run_id===binding.run_id,'IDENTITY');
    if(kind==='brain.device_lock'){
      need(args&&typeof args==='object'&&!Array.isArray(args)&&Object.keys(args).length===0,'ARGS');
      need(identity.activity===activityKey,'FACT_SCOPE');
      return {status:'available',source,facts:await inspectCentralLease(binding,activityKey)};
    }
    if(kind==='phone_lease'){
      need(args&&Object.keys(args).length===0,'ARGS');
      return {status:'available',source,facts:await inspectLease(binding)};
    }
    if(kind==='phone_recording'){
      need(args?.activity_key===undefined||args.activity_key===activityKey,'FACT_SCOPE');
      need(args&&Object.keys(args).every(k=>['start_action','stop_action','activity_key'].includes(k)),'ARGS');
      return {status:'available',source,facts:await readPhoneRecording({binding,activityKey:args.activity_key??activityKey,startAction:args.start_action,stopAction:args.stop_action})};
    }
    need(args?.activity_key===undefined||args.activity_key===activityKey,'FACT_SCOPE');
    need(kind==='phone_artifact'&&args&&Object.keys(args).every(k=>['action_name','format','activity_key'].includes(k)),'FACT');
    const {bytes,...fact}=readPhoneArtifact({binding,activityKey:args.activity_key??activityKey,actionName:args.action_name,format:args.format});
    const pathRef=path.join('registered-evidence',binding.run_id,fact.activity_key,name(fact.action_name)+'.'+fact.format);
    return {status:'available',source,facts:{...fact,path:pathRef,...(fact.format==='xml'?{text:bytes.toString('utf8').slice(0,16000)}:{})}};
  }catch(error){return {status:'unavailable',source,reason:error.code==='ENOENT'?'original_missing':String(error.message).slice(0,140)};}
}
