import {sign} from 'node:crypto';
import {hash,need,original} from './douyin-observation.mjs';
import {observe,pointInside,visualVideoLink} from './visual-video-evidence.mjs';
import proof from '../visual-recipient-proof.js';
import config from '../company-config-lib.js';
import {recipientKey} from './visual-recipient-key.mjs';

export async function visualComment(ctx,rows,id,videoLink){
  const {input}=ctx,refs=input.observations;
  need(refs&&Object.getPrototypeOf(refs)===Object.prototype,'VISUAL_REFERENCES');
  const shot=name=>observe(ctx,name,refs[name]);
  const idx=(name,kind)=>{const i=rows.findIndex(r=>r.action_name===name&&r.kind===kind);need(i>=0,'VISUAL_ACTION');return i;};
  const index=name=>idx(name,'phone_screenshot');
  const panelIndex=index(input.panel_action),profileIndex=index(input.profile_action);
  const panel=await shot(input.panel_action),profile=await shot(input.profile_action),returned=await shot(input.returned_action);
  for(const report of [panel,returned]){
    const v=report.raw_object_fields;
    need(v.comment_author==='commenter'&&v.body===input.body&&v.nickname===input.nickname&&v.comment_avatar_bounds
      &&(!report.row_point||pointInside(v.comment_row_bounds,report.row_point)),'VISUAL_COMMENT_ROW');
  }
  const uid=profile.raw_object_fields.douyin_id;
  need(typeof uid==='string'&&/^[a-zA-Z0-9_.-]{1,100}$/.test(uid)&&profile.raw_object_fields.personal_profile==='personal'
    &&profile.raw_object_fields.profile_nickname===input.nickname,'VISUAL_PROFILE');
  function tap(i,bounds){
    need(rows[i]?.kind==='phone_tap'&&pointInside(bounds,rows[i].args),'VISUAL_SELECTED_CONTROL');
    return rows[i].action_name;
  }
  const navigation=new Set();
  need(profileIndex===panelIndex+2,'VISUAL_PROFILE_ORDER');
  navigation.add(tap(panelIndex+1,panel.raw_object_fields.comment_avatar_bounds));
  const open=rows.findLastIndex((r,i)=>i<panelIndex&&r.kind==='phone_open_url');
  need(open>=0&&rows[open].args[0]==='https://www.douyin.com/video/'+id,'VISUAL_SOURCE');
  // 进入作品的评论面板后仅接受一条有图像依据的评论入口点击。可见评论由 Agent 选取。
  let entered=false;
  for(let i=open+1;i<panelIndex;i++){
    if(['phone_screenshot','phone_foreground'].includes(rows[i].kind))continue;
    if(entered&&rows[i].kind==='phone_swipe'&&rows[i-1].kind==='phone_screenshot'){
      const viewport=(await shot(rows[i-1].action_name)).raw_object_fields.comment_scroll_bounds;
      need(pointInside(viewport,rows[i].args.slice(0,2))&&pointInside(viewport,rows[i].args.slice(2,4)),'VISUAL_COMMENT_SCROLL');
      navigation.add(rows[i].action_name);continue;
    }
    need(!entered&&rows[i-1].kind==='phone_screenshot','VISUAL_SOURCE_CHANGED');
    navigation.add(tap(i,(await shot(rows[i-1].action_name)).raw_object_fields.comments_bounds));
    entered=true;
  }
  need(entered,'VISUAL_COMMENT_ENTRY');
  // 主页->更多->本人名片：每次真实控件由独立读图确认。分享和粘贴使用同一受管证明。
  const menu=index(input.profile_link.detail);
  need(menu===profileIndex+2,'VISUAL_PROFILE_MENU');
  navigation.add(tap(profileIndex+1,profile.raw_object_fields.profile_more_bounds));
  const card=await visualVideoLink(ctx,input.profile_link,{shareField:'profile_share_bounds',verifiedNavigation:navigation});
  const menuFields=card.detail.raw_object_fields;
  need(menuFields.douyin_id===uid&&menuFields.profile_nickname===input.nickname&&/^https:\/\/v\.douyin\.com\/[\w-]+\/$/.test(card.url),'VISUAL_PROFILE_CARD');
  const reopen=idx(input.reopen_action,'phone_open_pasted_profile'),reopenedIndex=index(input.reopened_profile_action),restoredIndex=index(input.returned_action);
  need(reopen>0&&rows[reopen-1].sequence===card.sequence&&rows[reopen].args.length===2
    &&rows[reopen].args[0]===input.profile_link.result&&rows[reopen].args[1]===input.profile_link.observations[input.profile_link.result]
    &&reopenedIndex===reopen+1&&restoredIndex>reopenedIndex,'VISUAL_REOPEN_ORDER');
  const reopened=await shot(input.reopened_profile_action);
  need(reopened.raw_object_fields.douyin_id===uid&&reopened.raw_object_fields.profile_nickname===input.nickname
    &&reopened.raw_object_fields.personal_profile==='personal','VISUAL_REOPEN_IDENTITY');
  const passive=new Set(['phone_screenshot','phone_foreground','phone_back']);
  need(rows.slice(reopenedIndex+1,restoredIndex).every(r=>passive.has(r.kind)),'VISUAL_RETURN_CHANGED');
  need(input.video_link.before===input.profile_link.result,'VISUAL_RETURN_BASELINE');
  const current=await videoLink(ctx,input.video_link,{verifiedNavigation:new Set([input.reopen_action])});
  const leave=rows.filter(r=>r.sequence>rows[restoredIndex].sequence&&r.sequence<current.detail_sequence);
  need(current.id===id&&current.detail_sequence>rows[restoredIndex].sequence&&leave.every(r=>passive.has(r.kind))
    &&leave.filter(r=>r.kind==='phone_back').length===1,'VISUAL_RETURN_VIDEO');
  const reports={panel,profile,reopened,returned,card:card.detail,video:current.detail};
  const observations=Object.fromEntries(Object.entries(reports).map(([k,r])=>[k,{action_name:r.action_name,image_action:r.image_action,
    image_sha256:r.image_sha256,receipt_sha256:r.verifier.receipt_sha256,thread_id:r.verifier.thread_id}]));
  const images={};
  for(const [k,r] of Object.entries({panel,profile,reopened,returned})){
    const png=await original(ctx,r.image_action,'png');need(png.bytes.length<=4*1024*1024,'ORIGINAL_IMAGE_SIZE');
    images[k]=png.bytes.toString('base64');
  }
  const fingerprint=hash(proof.canonical([ctx.binding.run_id,id,uid,input.body,observations,card.url]));
  const row={nickname:input.nickname,body:input.body};
  const restored={time:returned.raw_object_fields.comment_time??null,region:returned.raw_object_fields.comment_region??null};
  function recipient(account,target){
    const {key,publicKey}=(ctx.readRecipientKey??recipientKey)(ctx.binding);
    need(config.visualVerificationKey(account)===publicKey,'VISUAL_FROZEN_KEY');
    const material={version:2,status:'verified',receipt_id:fingerprint,scope:target,company_binding:account,
      profile_url:card.url,profile_ip:profile.raw_object_fields.profile_ip??null,region:restored.region,comment_time:restored.time,
      task_id:ctx.binding.task_id,activity_key:ctx.activityKey,observations,images,sha256:{profile:profile.image_sha256,returned:returned.image_sha256},
      evidence_actions:input,observed_at:current.observed_at};
    return {...material,signature:sign(null,Buffer.from(proof.canonical(material)),key).toString('base64')};
  }
  return {uid,row,restored,card,current,first:profileIndex,recipient};
}
