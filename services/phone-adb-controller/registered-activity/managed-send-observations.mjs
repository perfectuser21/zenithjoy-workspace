// 从本单设备日志核对 Agent 已完成的导航。此处不执行手机动作。
import {randomUUID} from 'node:crypto';
import {name,readPhoneActivityHistory,readPhoneArtifact} from '../registered-phone-evidence.mjs';
import {artifact,inspect,readArtifact,need} from './managed-send-evidence.mjs';
import {inspectVisual} from './managed-visual-ui.mjs';

export function verifySendObservations({request,order,dir,visual,readImage}){
  const ids=JSON.parse(request.args[0]).observations;
  need(ids && Object.keys(ids).sort().join(',')==='baseline,draft,recipient,returned,sender','OBSERVATION_FIELDS');
  const history=readPhoneActivityHistory(request);
  function observation(id,pixels){
    name(id);
    const format=pixels?'png':'xml',kind=pixels?'phone_screenshot':'phone_tree';
    const row=pixels?readImage(request.binding,id,request.activityKey):null;
    const actionName=pixels?row.image_action:id;
    const matches=history.filter(e=>e.stage==='completed'&&e.kind===kind&&e.action_name===actionName);
    need(matches.length===1,'OBSERVATION_HISTORY');
    const original=readPhoneArtifact({...request,actionName,format});
    need(matches[0].artifact?.sha256===original.sha256 && (!pixels||row.image_sha256===original.sha256),'OBSERVATION_SOURCE');
    const ref=pixels?{visual_action:id,image_sha256:original.sha256}:artifact(dir,randomUUID()+'.xml',original.bytes);
    return {ref,sequence:matches[0].sequence,fields:row?.raw_object_fields};
  }
  const sender=observation(ids.sender,true);
  inspectVisual('sender',sender.fields,null,order);
  function load(value,preferPixels){
    if(typeof value==='string')return observation(value,preferPixels);
    need(value && Object.keys(value).length===1 && (typeof value.tree==='string'||typeof value.image==='string'),'OBSERVATION_FIELDS');
    return observation(value.image??value.tree,value.image!==undefined);
  }
  const draft=load(ids.draft,visual),identity=load(ids.recipient,visual),returned=load(ids.returned,visual);
  need(Boolean(returned.ref.visual_action)===visual,'OBSERVATION_FINAL_MODE');
  const bases=new Map();
  if(typeof ids.baseline==='object' && ids.baseline!==null && Object.keys(ids.baseline).sort().join(',')==='image,tree'){
    bases.set(false,observation(ids.baseline.tree,false));
    bases.set(true,observation(ids.baseline.image,true));
    const seq=[...bases.values()].map(v=>v.sequence).sort((a,b)=>a-b);
    need(!history.some(e=>seq[0]<e.sequence && e.sequence<seq[1] && !['phone_tree','phone_screenshot'].includes(e.kind)),'BASELINE_CHANGED');
  }else{
    const base=load(ids.baseline,visual);
    bases.set(Boolean(base.ref.visual_action),base);
  }
  const base=bases.get(visual),draftBase=bases.get(Boolean(draft.ref.visual_action));
  need(base&&draftBase,'BASELINE_REQUIRED');
  need([...bases.values()].every(b=>sender.sequence<b.sequence && b.sequence<draft.sequence) &&
    draft.sequence<identity.sequence && identity.sequence<returned.sequence,'OBSERVATION_ORDER');
  function verify(mode,row,baseline){
    return row.ref.visual_action?inspectVisual(mode,row.fields,baseline?.fields,order):
      inspect(mode,readArtifact(dir,row.ref),baseline&&readArtifact(dir,baseline.ref),order);
  }
  for(const row of bases.values())verify('focus',row);
  const avatar=verify('avatar',draft,draftBase),button=verify('ready',draft,draftBase);
  verify('identity',identity);
  verify('ready',returned,base);
  const controls=history.filter(e=>e.sequence>draft.sequence&&!['phone_tree','phone_screenshot'].includes(e.kind));
  function oneMove(events,kind){
    need(events.length===2 && events[0].stage==='started' && events[1].stage==='completed' &&
      events.every(e=>e.kind===kind && e.action_name===events[0].action_name &&
        JSON.stringify(e.args)===JSON.stringify(events[0].args)),'OBSERVATION_TRANSITION');
    return events[0].args;
  }
  const [x,y]=oneMove(controls.filter(e=>e.sequence<identity.sequence),'phone_tap').map(Number);
  const inside=bounds=>{
    const [l,t,r,b]=bounds.match(/\d+/g).map(Number);
    return x>=l&&x<r&&y>=t&&y<b;
  };
  need(inside(avatar.bounds)&&!inside(button.bounds),'AVATAR_TRANSITION');
  oneMove(controls.filter(e=>e.sequence>identity.sequence&&e.sequence<returned.sequence),'phone_back');
  need(controls.every(e=>e.sequence<returned.sequence),'OBSERVATION_STALE');
  return {sender:sender.ref,baseline:base.ref,recipient:identity.ref,returned:returned.ref};
}
