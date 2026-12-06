import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {digest,durableFile,name,privateDirectory,readLocalFile,readPhoneActivityHistory,readPhoneArtifact,runRoot} from '../registered-phone-evidence.mjs';
import {verifyVisualFields,descriptions} from './visual-checker.mjs';

const hash=/^[a-f0-9]{64}$/;
const uuid=/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const limit=256*1024;
function need(value,reason){if(!value)throw Error('REGISTERED_VISUAL_'+reason);}
function keys(value,expected){
  return value && Object.getPrototypeOf(value)===Object.prototype && isDeepStrictEqual(Object.keys(value).sort(),[...expected].sort());
}
function fieldsOf(fields){
  need(Array.isArray(fields)&&fields.length>0&&new Set(fields).size===fields.length&&fields.every(k=>typeof k==='string'&&Object.hasOwn(descriptions,k)),'FIELDS');
  return [...fields].sort();
}
function original(binding,activityKey,actionName){
  const image=readPhoneArtifact({binding,activityKey,actionName,format:'png'});
  need(image.bytes.readUInt32BE(16)>0&&image.bytes.readUInt32BE(20)>0,'IMAGE_DIMENSIONS');
  const events=readPhoneActivityHistory({binding,activityKey}).filter(e=>['phone_screenshot','phone_record_frame'].includes(e.kind)&&e.stage==='completed'&&e.action_name===actionName);
  need(events.length===1&&image.size<=4*1024**2,'IMAGE_SOURCE');
  const {kind,artifact}=events[0];
  need(artifact?.sha256===image.sha256&&artifact.action_name===image.action_name&&artifact.format==='png','IMAGE_SOURCE');
  if(kind==='phone_record_frame'){
    const {start_action,stop_action,media_sha256,frame_index,pts_seconds}=artifact;
    need(hash.test(media_sha256)&&Number.isSafeInteger(frame_index)&&frame_index>=0&&Number.isFinite(pts_seconds)&&pts_seconds>=0,'FRAME_SOURCE');
    image.image_source={kind,start_action:name(start_action),stop_action:name(stop_action),media_sha256,frame_index,pts_seconds};
  }else image.image_source={kind};
  return image;
}
function root(binding,activityKey){
  return privateDirectory(path.join(runRoot(binding),name(activityKey),'.observations'),true);
}
function read(file){return JSON.parse(readLocalFile(file,limit));}
function publish(file,value){
  const bytes=Buffer.from(JSON.stringify(value));need(bytes.length<=limit,'RECEIPT_SIZE');
  const temp=path.join(path.dirname(file),'.partial-'+randomUUID());
  durableFile(temp,bytes);
  try{try{fs.linkSync(temp,file);}catch(e){if(e.code!=='EEXIST')throw e;}}
  finally{fs.unlinkSync(temp);}
  const fd=fs.openSync(path.dirname(file),'r');try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  need(isDeepStrictEqual(read(file),value),'ACTION_CONFLICT');
}
function validate(report,image,fields,nonce){
  need(report.nonce===nonce && uuid.test(nonce)&&uuid.test(report.thread_id)&&report.image_sha256===image.sha256&&
    [report.model_output_sha256,report.image_receipt_sha256,report.runtime_revision].every(v=>typeof v==='string'&&hash.test(v)),'CHECKER_BINDING');
  need(keys(report.raw_object_fields,fields)&&Object.values(report.raw_object_fields).every(v=>v===null||
    typeof v==='string'&&v.trim().length>0&&Buffer.byteLength(v)<=8192),'CHECKER_FIELDS');
  const observed=report.raw_object_fields;
  for(const field of ['playback_elapsed','playback_total']){
    if(observed[field]!=null)need(/^(?:\d{1,3}:[0-5]\d|\d{1,3}:[0-5]\d:[0-5]\d)$/.test(observed[field]),'PLAYBACK_TIME');
  }
  if(observed.playback_state!=null)need(['ended','playing'].includes(observed.playback_state),'PLAYBACK_STATE');
  if(observed.frame_observation!=null)need([...observed.frame_observation].length<=160,'FRAME_DESCRIPTION');
  for(const field of fields.filter(k=>k.endsWith('_bounds'))){
    const value=report.raw_object_fields[field];if(value===null)continue;
    const match=/^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$/.exec(value);
    need(match,'CHECKER_BOUNDS');
    const [x1,y1,x2,y2]=match.slice(1).map(Number);
    need(x1<x2&&y1<y2&&x2<=image.bytes.readUInt32BE(16)&&y2<=image.bytes.readUInt32BE(20),'CHECKER_BOUNDS');
  }
}
function verifyOriginalReceipts(directory,checker,image){
  const work=privateDirectory(path.join(directory,checker.nonce,'worker'));
  const output=readLocalFile(path.join(work,'proposal.json'),512*1024);
  need(digest(output)===checker.model_output_sha256,'CHECKER_OUTPUT_DRIFT');
  const value=JSON.parse(output),thread=read(path.join(work,'thread.json'));
  need(thread.thread_id===checker.thread_id&&thread.run_id===image.run_id&&value.identity?.task_id===image.task_id&&
    value.identity.run_id===image.run_id&&value.identity.activity===image.activity_key&&value.nonce===checker.nonce&&
    value.outcome==='passed'&&value.checks?.length===1&&value.checks[0].status==='passed'&&
    isDeepStrictEqual(JSON.parse(value.output_json),checker.raw_object_fields),'CHECKER_OUTPUT_BINDING');
  const source=value.checks[0].evidence?.[0]?.source;
  need(typeof source==='string'&&path.dirname(source)===path.join(work,'evidence-reads')&&
    /^[a-f0-9-]{36}\.json$/.test(path.basename(source)),'IMAGE_RECEIPT_PATH');
  const bytes=readLocalFile(source,32768),receipt=JSON.parse(bytes);
  need(digest(bytes)===checker.image_receipt_sha256&&receipt.evidence_ref===source&&receipt.nonce===checker.nonce&&
    receipt.status==='available'&&receipt.path==='evidence/screen.png'&&receipt.sha256===image.sha256&&
    receipt.bytes===image.size&&receipt.mime_type==='image/png'&&receipt.image_returned===true,'IMAGE_RECEIPT_DRIFT');
}
export function readVisualObservation({binding,activityKey,actionName}){
  const directory=privateDirectory(path.join(root(binding,activityKey),name(actionName)));
  const input=read(path.join(directory,'input.json')),image=original(binding,activityKey,name(input.image_action));
  const fields=fieldsOf(input.fields);
  const file=path.join(directory,'receipt.json'),bytes=readLocalFile(file,limit),report=JSON.parse(bytes);
  const id={task_id:image.task_id,run_id:image.run_id,activity_key:activityKey,action_name:actionName,image_action:image.action_name,
    image_sha256:image.sha256,profile:image.profile,serial:image.serial,...(input.row_point?{row_point:input.row_point}:{})};
  need(isDeepStrictEqual(report.identity,id),'IDENTITY');
  validate(report.checker,image,fields,report.nonce);
  verifyOriginalReceipts(directory,report.checker,image);
  const {thread_id,nonce,model_output_sha256,image_receipt_sha256,runtime_revision}=report.checker;
  need(isDeepStrictEqual(report.image_source??{kind:'phone_screenshot'},image.image_source),'IMAGE_ORIGIN_DRIFT');
  return {...id,image_source:image.image_source,raw_object_fields:report.checker.raw_object_fields,
    verifier:{role:'checker',thread_id,nonce,model_output_sha256,image_receipt_sha256,runtime_revision,receipt_sha256:digest(bytes)}};
}
export function createVisualTools({verify=verifyVisualFields}={}){
  async function invokeCapability({kind,binding,identity,activityKey,actionName,args}){
    need(kind==='visual_observe'&&binding.task_id===identity?.task_id&&binding.run_id===identity?.run_id,'IDENTITY');
    need(Number.isSafeInteger(binding.deadline_ms)&&binding.deadline_ms>Date.now(),'DEADLINE');
    need(Array.isArray(args)&&args.length===1&&typeof args[0]==='string'&&args[0].length<=1024,'INPUT');
    const input=JSON.parse(args[0]);need(keys(input,['image_action','fields'])||keys(input,['image_action','fields','row_point']),'INPUT');
    const fields=fieldsOf(input.fields),image=original(binding,activityKey,name(input.image_action));
    const rowPoint=input.row_point;
    if(rowPoint!==undefined)need(fields.includes('comment_row_bounds')&&Array.isArray(rowPoint)&&rowPoint.length===2
      &&rowPoint.every((v,i)=>Number.isInteger(v)&&v>=0&&v<image.bytes.readUInt32BE(i===0?16:20)),'ROW_POINT');
    const selection=rowPoint?{row_point:rowPoint}:{};
    const directory=privateDirectory(path.join(root(binding,activityKey),name(actionName)),true);
    publish(path.join(directory,'input.json'),{image_action:input.image_action,fields,...selection});
    const result=path.join(directory,'receipt.json');
    const readback=()=>readVisualObservation({binding,activityKey,actionName});
    if(fs.existsSync(result))return readback();
    const nonce=randomUUID(),lock=path.join(directory,'active');
    durableFile(lock,nonce);
    try{
      if(fs.existsSync(result))return readback();
      const checker=await verify({binding,callerIdentity:identity,activityKey,image,fields,nonce,directory,rowPoint});
      validate(checker,image,fields,nonce);
      verifyOriginalReceipts(directory,checker,image);
      const proofIdentity={task_id:image.task_id,run_id:image.run_id,activity_key:activityKey,action_name:actionName,
        image_action:input.image_action,image_sha256:image.sha256,profile:image.profile,serial:image.serial,...selection};
      publish(result,{identity:proofIdentity,nonce,checker,image_source:image.image_source});return readback();
    }finally{fs.unlinkSync(lock);}
  }
  async function readFact({kind,args,identity,binding,activityKey}){
    try{
      need(kind==='vision.receipt'&&identity?.task_id===binding.task_id&&identity.run_id===binding.run_id&&keys(args,['action_name']),'FACT');
      return {status:'available',source:'registered-visual-checker',facts:readVisualObservation({binding,activityKey,actionName:args.action_name})};
    }catch{return {status:'unavailable',source:'registered-visual-checker',reason:'visual_receipt_unavailable'};}
  }
  return {invokeCapability,readFact};
}
export const {invokeCapability,readFact}=createVisualTools();
