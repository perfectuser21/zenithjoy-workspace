import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {digest,durableFile,name,privateDirectory,readLocalFile,readPhoneActivityHistory,readPhoneArtifact,runRoot} from '../registered-phone-evidence.mjs';
import {qualificationBudget} from './qualification-budget.mjs';
import {transcribeRecording} from './asr-source.mjs';
import {parseCompatibleTranscript} from '../asr-protocol.mjs';

const maxProof=4*1024**2;
function need(condition,reason){if(!condition)throw Error('REGISTERED_ASR_'+reason);}
function exact(input,keys){
  need(input && Object.getPrototypeOf(input)===Object.prototype && Object.keys(input).length===keys.length
    && keys.every(k=>Object.hasOwn(input,k)),'INPUT');
}
function dir(binding,activityKey){
  return privateDirectory(path.join(runRoot(binding),name(activityKey),'.asr'),true);
}
function read(file){return JSON.parse(readLocalFile(file,maxProof));}
export function publishAsrReceipt(file,object){
  const data=Buffer.from(JSON.stringify(object));need(data.length<=maxProof,'RECEIPT_SIZE');
  const temp=path.join(path.dirname(file),'.new-'+randomUUID());
  durableFile(temp,data);
  try{
    try{fs.linkSync(temp,file);}catch(e){if(e.code!=='EEXIST')throw e;}
  }finally{fs.unlinkSync(temp);}
  const fd=fs.openSync(path.dirname(file),'r');try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  need(readLocalFile(file,maxProof).equals(data),'RECEIPT_CONFLICT');
}
export function wavDuration(bytes,maximum=185){
  need(bytes.length>=44 && bytes.readUInt32LE(4)+8===bytes.length,'WAV_LENGTH');
  let size,format=false;
  for(let i=12;i<bytes.length;){
    need(i+8<=bytes.length,'WAV_CHUNK');
    const n=bytes.readUInt32LE(i+4),tag=bytes.toString('ascii',i,i+4),start=i+8;
    i=start+n+(n%2);need(i<=bytes.length,'WAV_CHUNK');
    if(tag==='fmt '){
      need(!format && n>=16 && bytes.readUInt16LE(start)===1 && bytes.readUInt16LE(start+2)===1
        && bytes.readUInt32LE(start+4)===16000 && bytes.readUInt32LE(start+8)===32000
        && bytes.readUInt16LE(start+12)===2 && bytes.readUInt16LE(start+14)===16,'WAV_FORMAT');format=true;
    }
    if(tag==='data'){need(size===undefined && n%2===0,'WAV_DATA');size=n;}
  }
  need(format && size>=32000 && size<=maximum*32000,'WAV_DURATION');
  return size/32000;
}
function audioLimit(binding){
  const business=binding.business;
  if(!Object.hasOwn(business?.scope??{},'qualification_input'))return;
  const ids=business.scope.video_ids;
  need(Array.isArray(ids)&&ids.length===1,'VIDEO_SCOPE');
  const {captureMax,asrMax}=qualificationBudget(business,ids[0]);
  return Math.min(captureMax,asrMax);
}
export function readPhoneAudioOriginal(binding,activityKey,audioAction){
  const fact=readPhoneArtifact({binding,activityKey,actionName:name(audioAction),format:'wav'});
  const history=readPhoneActivityHistory({binding,activityKey});
  const events=history.filter(e=>e.kind==='phone_record_audio'
    && e.stage==='completed' && e.action_name===audioAction && e.artifact?.sha256===fact.sha256);
  need(events.length===1,'RECORDING_UNCONFIRMED');
  return {fact,event:events[0],history};
}
function original(binding,activityKey,audioAction){
  const {fact,event,history}=readPhoneAudioOriginal(binding,activityKey,audioAction);
  if(Object.hasOwn(binding.business?.scope??{},'qualification_input')){
    const videoId=binding.business.scope.qualification_input.video_id;
    const starts=history.filter(e=>e.kind==='phone_record_start'&&e.stage==='completed');
    need(starts.length===1&&starts[0].action_name===event.args[0]&&starts[0].args[1]===videoId&&starts[0].sequence<event.sequence,'RECORDING_TARGET');
    need(history.some(e=>e.kind==='phone_record_stop'&&e.stage==='completed'&&e.args[0]===starts[0].action_name
      &&e.sequence>starts[0].sequence&&e.sequence<event.sequence),'RECORDING_STOP');
  }
  return fact;
}
export function validateProviderReceipt(raw){
  need(raw?.http_status===200 && /^[a-f0-9]{64}$/.test(raw.raw_sha256??'') && Number.isSafeInteger(raw.raw_bytes)
    && raw.raw_bytes>0 && (!raw.body?.code||['Success','SUCCESS'].includes(raw.body.code)),'PROVIDER');
  const text=parseCompatibleTranscript(raw.body);
  need(text && Buffer.byteLength(text)<=256*1024,'TRANSCRIPT');
  return {text,provider_sha256:raw.raw_sha256,provider_bytes:raw.raw_bytes,request_id:raw.request_id??null};
}
export function readTranscription({binding,activityKey,actionName}){
  const root=dir(binding,activityKey),claim=read(path.join(root,name(actionName)+'.json'));
  const audio=original(binding,activityKey,claim.audio_action);
  const directory=privateDirectory(path.join(root,'audio-'+digest(claim.audio_action)));
  const result=read(path.join(directory,'result.json'));
  const raw=read(path.join(directory,'provider.json')),provider=validateProviderReceipt(raw);
  need(result.task_id===binding.task_id && result.run_id===binding.run_id && result.activity_key===activityKey &&
    result.profile===audio.profile && result.serial===audio.serial && result.audio_action===audio.action_name &&
    result.audio_sha256===audio.sha256 && result.duration_seconds===wavDuration(audio.bytes,audioLimit(binding)) &&
    result.text===provider.text && result.provider_bytes===provider.provider_bytes && result.request_id===provider.request_id &&
    result.provider_sha256===provider.provider_sha256 &&
    result.provider_receipt_sha256===digest(JSON.stringify(raw)),'RECEIPT_DRIFT');
  return {...result,action_name:actionName};
}
export function createAsrTools({transcribe=transcribeRecording}={}){
  async function invokeCapability({kind,actionName,args,binding,activityKey,identity}){
    need(kind==='asr_transcribe' && identity?.task_id===binding.task_id && identity.run_id===binding.run_id,'IDENTITY');
    need(Number.isSafeInteger(binding.deadline_ms) && binding.deadline_ms>Date.now(),'DEADLINE');
    name(actionName);need(Array.isArray(args) && args.length===1 && typeof args[0]==='string' && args[0].length<=256,'INPUT');
    const input=JSON.parse(args[0]);exact(input,['audio_action']);
    const maximum=audioLimit(binding);
    const fact=original(binding,activityKey,input.audio_action),seconds=wavDuration(fact.bytes,maximum);
    const ids=binding.business?.scope?.video_ids;
    need(Array.isArray(ids)&&ids.length===1&&/^\d{16,24}$/.test(ids[0]),'VIDEO_SCOPE');
    const root=dir(binding,activityKey),directory=privateDirectory(path.join(root,'audio-'+digest(input.audio_action)),true);
    publishAsrReceipt(path.join(root,actionName+'.json'),{audio_action:input.audio_action});
    if(fs.existsSync(path.join(directory,'result.json')))return readTranscription({binding,activityKey,actionName});
    const providerFile=path.join(directory,'provider.json');
    const scope={task_id:binding.task_id,run_id:binding.run_id,owner:binding.resource.context.actor,
      action_id:'asr-'+digest(activityKey+'\n'+input.audio_action),audio_sha256:fact.sha256,video_id:ids[0]};
    const audioFile=path.join(runRoot(binding),name(activityKey),name(input.audio_action)+'.wav');
    if(maximum!==undefined){
      publishAsrReceipt(path.join(root,'.qualification-audio.json'),{audio_action:input.audio_action,audio_sha256:fact.sha256});
      if(!fs.existsSync(providerFile)){
        // 无供应商回执时，网络结果未知也不能再花一次派单额度。
        try{durableFile(path.join(root,'.qualification-asr-started'),Buffer.from(scope.action_id));}
        catch(error){if(error.code!=='EEXIST')throw error;need(false,'ATTEMPT_ALREADY_RESERVED');}
      }
    }
    const text=maximum!==undefined&&fs.existsSync(providerFile)?validateProviderReceipt(read(providerFile)).text:
      await transcribe({binding,scope,audioFile,directory,recordProvider:raw=>{
      if(raw.http_status!==200)return;
      validateProviderReceipt(raw);
      // 重放会省略最初的网络计时/请求 ID；沿用已落盘的同一份供应商响应。
      if(fs.existsSync(providerFile)){need(read(providerFile).raw_sha256===raw.raw_sha256,'PROVIDER_DRIFT');return;}
      publishAsrReceipt(providerFile,raw);
    }});
    const raw=read(providerFile),provider=validateProviderReceipt(raw);
    need(text===provider.text,'PROVIDER_TRANSCRIPT');
    publishAsrReceipt(path.join(directory,'result.json'),{...provider,task_id:fact.task_id,run_id:fact.run_id,profile:fact.profile,serial:fact.serial,
      activity_key:activityKey,audio_action:input.audio_action,audio_sha256:fact.sha256,duration_seconds:seconds,
      provider_receipt_sha256:digest(JSON.stringify(raw))});
    return readTranscription({binding,activityKey,actionName});
  }
  async function readFact({kind,args,identity,binding,activityKey}){
    try{
      need(kind==='asr.receipt' && identity?.task_id===binding.task_id && identity.run_id===binding.run_id,'FACT_IDENTITY');
      exact(args,['action_name']);
      return {status:'available',source:'registered-asr-provider',facts:readTranscription({binding,activityKey,actionName:args.action_name})};
    }catch{return {status:'unavailable',source:'registered-asr-provider',reason:'ASR_RECEIPT_UNAVAILABLE'};}
  }
  return {invokeCapability,readFact};
}
export const {invokeCapability,readFact}=createAsrTools();
