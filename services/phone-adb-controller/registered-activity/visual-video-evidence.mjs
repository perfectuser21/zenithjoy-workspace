// 只消费 Agent 主动取得的截图及独立读图回执。这里没有手机控制入口。
import {isDeepStrictEqual} from 'node:util';
import {hash,need,historyRows,original} from './douyin-observation.mjs';
import metrics from '../discovery-metrics.js';

export async function observe(ctx,name,action){
  const {readVisualObservation}=await import('./visual-observation.mjs');
  const img=await original(ctx,name,'png');
  const fact=await (ctx.readVisual??readVisualObservation)({binding:ctx.binding,activityKey:ctx.activityKey,actionName:action});
  need(fact.image_action===name&&fact.image_sha256===img.sha256&&fact.verifier?.role==='checker'
    &&fact.profile===img.profile&&fact.serial===img.serial,'VISUAL_IMAGE_BINDING');
  return fact;
}
export function pointInside(raw,point){
  const m=typeof raw==='string'&&raw.match(/^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$/);
  return !!m&&Number(point[0])>=Number(m[1])&&Number(point[0])<Number(m[3])
    &&Number(point[1])>=Number(m[2])&&Number(point[1])<Number(m[4]);
}
const urlPattern=/^https:\/\/(?:v\.douyin\.com\/[A-Za-z0-9_-]+\/?|www\.douyin\.com\/video\/\d{16,24})$/;
export async function visualVideoLink(ctx,link,{shareField='share_bounds',verifiedNavigation=new Set()}={}){
  const keys=['before','detail','share','panel','copy','field','paste','result'];
  need(link&&Object.keys(link).sort().join()===['observations',...keys].sort().join()
    &&link.observations&&Object.getPrototypeOf(link.observations)===Object.prototype,'VISUAL_LINK');
  const rows=historyRows(ctx),ix=keys.map(k=>rows.findIndex(r=>r.action_name===link[k]));
  need(ix.every((n,i)=>n>=0&&(!i||n>ix[i-1])),'VISUAL_LINK_ORDER');
  const [old,detail,share,panel,copy,field,paste,result]=ix;
  const kinds=['phone_screenshot','phone_screenshot','phone_tap','phone_screenshot','phone_tap','phone_screenshot','phone_paste','phone_screenshot'];
  need(ix.every((n,i)=>rows[n].kind===kinds[i])&&old>1&&rows[old-2].kind==='phone_screenshot'&&rows[old-1].kind==='phone_paste'&&share===detail+1
    &&panel===share+1&&copy===panel+1&&paste===field+1&&result===paste+1,'VISUAL_LINK_ACTIONS');
  const read=name=>observe(ctx,name,link.observations[name]);
  const seed=await read(rows[old-2].action_name);
  const baseline=await read(link.before),source=await read(link.detail),sheet=await read(link.panel);
  const blank=await read(link.field),filled=await read(link.result);
  need(pointInside(source.raw_object_fields[shareField],rows[share].args)&&pointInside(sheet.raw_object_fields.copy_bounds,rows[copy].args),'VISUAL_COPY');
  const quiet=new Set(['phone_back','phone_foreground','phone_screenshot','phone_open_app','phone_open_url','phone_record_start','phone_record_stop','phone_record_status','phone_record_audio','phone_record_frame']);
  for(const [from,to] of [[old,detail],[copy,field]]){
    for(let i=from+1;i<to;i++){
      if(quiet.has(rows[i].kind)||from===old&&verifiedNavigation.has(rows[i].action_name))continue;
      need(rows[i].kind==='phone_tap'&&rows[i-1].kind==='phone_screenshot','VISUAL_CLIPBOARD_CHANGED');
      const anchor=await read(rows[i-1].action_name);
      need([anchor.raw_object_fields.search_bounds,anchor.raw_object_fields.search_open_bounds].some(b=>pointInside(b,rows[i].args)),'VISUAL_CLIPBOARD_CHANGED');
    }
  }
  const raw=filled.raw_object_fields.search_value,before=baseline.raw_object_fields.search_value;
  need(typeof raw==='string'&&typeof before==='string'&&typeof blank.raw_object_fields.search_value==='string'&&!/https?:\/\//i.test(blank.raw_object_fields.search_value),'VISUAL_FIELD');
  need(typeof seed.raw_object_fields.search_value==='string'&&!/https?:\/\//i.test(seed.raw_object_fields.search_value)
    &&seed.raw_object_fields.search_value!==before,'VISUAL_BASELINE_PASTE_UNOBSERVED');
  const links=raw.match(/https?:\/\/[^\s]+/g);
  need(links?.length===1&&urlPattern.test(links[0])&&!before.includes(links[0]),'VISUAL_PASTED_LINK');
  return {url:links[0],detail:source,detail_digest:source.image_sha256,sequence:rows[result].sequence,detail_sequence:rows[detail].sequence,
    observed_at:rows[result].recorded_at,evidence_id:link.detail,copy_evidence:[baseline,sheet,blank,filled]};
}
export function visualMetrics(ctx,seen){
  const {binding,c}=ctx,{raw_object_fields:fields}=seen.detail;
  const raw=v=>v===null?'':v;
  need(typeof fields.title==='string'&&fields.title===ctx.input.title&&Object.hasOwn(fields,'likes_raw')&&Object.hasOwn(fields,'comment_count_raw'),'VISUAL_METRICS');
  const likes=metrics.parseCount(raw(fields.likes_raw)),comment_total=metrics.parseCount(raw(fields.comment_count_raw));
  const o={version:2,run:binding.run_id,run_id:binding.run_id,line_key:c.line,profile:c.profile,source_commit:c.source_commit,
    video_id:seen.id,video_url:seen.video_url,observed_at:seen.observed_at,evidence_id:seen.evidence_id,likes,comment_total,
    comment_tier:comment_total.value===null?'unknown':comment_total.value===0?'zero':comment_total.value<=100?'1_100':comment_total.value<=500?'101_500':'over_500',
    evidence:{kind:'verified_android_screenshot',sha256:seen.detail.image_sha256,detail:seen.detail,copy:seen.copy_evidence}};
  const observation={...o,digest:hash(JSON.stringify(o))};
  return {observation,validate(actual,scope){
    need(isDeepStrictEqual(actual,observation)&&Object.entries(scope).every(([k,v])=>observation[k]===v),'VISUAL_METRICS_SCOPE');
    return observation;
  }};
}
