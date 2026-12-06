import {name,need,readPhoneArtifact} from '../registered-phone-evidence.mjs';
import {readVisualObservation} from './visual-observation.mjs';

export function selfTabCommand(image,row,evidenceId){
 need(row.image_source.kind==='phone_screenshot'&&row.image_action===image.action_name&&row.image_sha256===image.sha256,'SELF_TAB_SOURCE');
 const match=/^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$/.exec(row.raw_object_fields.dm_self_tab_bounds??'');
 need(match,'SELF_TAB_UNVERIFIED');
 const [l,t,r,b]=match.slice(1).map(Number),w=image.bytes.readUInt32BE(16),h=image.bytes.readUInt32BE(20);
 need(l<r&&t<b&&r<=w&&b<=h&&t>=h*0.75&&r-l<=w/3,'SELF_TAB_POSITION');
 return {argv:['open-self-tab-visual',name(evidenceId),image.sha256,String(Math.floor((l+r)/2)),String(Math.floor((t+b)/2))]};
}
export function visualSelfCommand({binding,activityKey,args},prior,eid){
 name(activityKey);
 need(args.length===2&&prior.at(-1)?.kind==='phone_screenshot'&&prior.at(-1)?.stage==='completed'&&
  prior.at(-1)?.action_name===args[0],'SELF_TAB_HISTORY');
 const image=readPhoneArtifact({binding,activityKey,actionName:name(args[0]),format:'png'});
 const row=readVisualObservation({binding,activityKey,actionName:name(args[1])});
 return selfTabCommand(image,row,eid);
}
