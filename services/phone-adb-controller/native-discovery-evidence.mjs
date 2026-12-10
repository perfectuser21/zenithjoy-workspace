// 只读现场 Agent 已保存的原件与本轮业务字段。
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {exact,need,uuid} from './registered-activity/business-scope.mjs';
import {resolveCopiedShareLink} from './resolve-copied-share-link.mjs';
import metrics from './discovery-metrics.js';

const hex=data=>createHash('sha256').update(data).digest('hex');
export function discoveryDirectory(ctx,owner,create=false){
  need(uuid.test(owner.task_id)&&uuid.test(owner.run_id)&&typeof ctx.native_root==='string'&&path.isAbsolute(ctx.native_root),'SCREEN_ROOT');
  let dir=fs.realpathSync(ctx.native_root);
  for(const name of [owner.task_id,owner.run_id]){
    dir=path.join(dir,name);
    if(create)try {fs.mkdirSync(dir,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}
    const st=fs.lstatSync(dir);
    need(st.isDirectory()&&st.uid===process.getuid()&&!(st.mode&0o077)&&fs.realpathSync(dir)===dir,'SCREEN_DIRECTORY');
  }
  return dir;
}
function original(ctx,frozen,principal,ref) {
  exact(ref,['name','sha256']);
  need(typeof ref.name==='string'&&/^[\w-]{1,120}\.(xml|png)$/.test(ref.name)&&/^[a-f0-9]{64}$/.test(ref.sha256),'SCREEN_REF');
  const file=path.join(discoveryDirectory(ctx,principal),ref.name);
  need(fs.realpathSync(file)===file,'SCREEN_PATH');
  const fd=fs.openSync(file,fs.constants.O_NOFOLLOW|fs.constants.O_RDONLY|fs.constants.O_NONBLOCK);
  let bytes,st;
  try {
    st=fs.fstatSync(fd);
    need(st.isFile()&&st.nlink===1&&st.uid===process.getuid()&&!(st.mode&0o022)&&st.size>0&&st.size<=8*1024*1024,'SCREEN_FILE');
    bytes=fs.readFileSync(fd);
  } finally { fs.closeSync(fd); }
  need(hex(bytes)===ref.sha256&&st.mtimeMs<=Date.now()+1000&&st.mtimeMs<=frozen.deadline&&st.mtimeMs>=(frozen.started_at_ms??frozen.deadline-2400000),'SCREEN_STALE_OR_CHANGED');
  const isTree=ref.name.endsWith('.xml');
  if(isTree)need(bytes.length<=1024*1024&&bytes.includes('<hierarchy')&&!/<!DOCTYPE|<!ENTITY/i.test(bytes.toString()),'SCREEN_TREE');
  else need(bytes.length>=45&&bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))&&
    bytes.toString('ascii',12,16)==='IHDR'&&bytes.readUInt32BE(16)>0&&bytes.readUInt32BE(20)>0&&
    bytes.subarray(-12).equals(Buffer.from('0000000049454e44ae426082','hex')),'SCREEN_IMAGE');
  return {xml:isTree?bytes.toString('utf8'):null,sha:ref.sha256,date:st.mtime};
}
export function discoverySample(cards,business) {
  const legacy=Object.hasOwn(business,'max_candidates'),limit=legacy?business.max_candidates:business.max_attempts;
  need(legacy!==Object.hasOwn(business,'max_attempts')&&Number.isSafeInteger(limit)&&limit>=1&&limit<=100,'SAMPLE_LIMIT');
  need(Array.isArray(cards)&&cards.length>0&&cards.length<=100&&cards.every(s=>typeof s==='string'&&s.trim()&&s.length<=4000)&&(!legacy||cards.length<=limit),'FIRST_SCREEN_LIMIT');
  return cards.slice(0,limit);
}
function visibleMetric(raw){
  need(raw===null||typeof raw==='string'&&raw.length<=32,'METRICS_DISPLAY');
  return metrics.parseCount(raw??'');
}
export async function discoveryOriginals(ctx,frozen,owner,input) {
  exact(input,['first_screen','titles','attempts','keyword','search_filters']);
  need(input.keyword===frozen.business.keyword&&isDeepStrictEqual(input.search_filters,frozen.business.search_filters),'DISCOVERY_SEARCH_SCOPE');
  const first=original(ctx,frozen,owner,input.first_screen);
  const sample=discoverySample(input.titles,frozen.business);
  need(Array.isArray(input.attempts)&&input.attempts.length===sample.length,'ATTEMPT_COUNT');
  const result=[];
  let last=first.date.getTime();
  for(const [i,attempt] of input.attempts.entries()){
    exact(attempt,['detail','share','url','title','likes_raw','comment_total_raw']);
    const detail=original(ctx,frozen,owner,attempt.detail),share=original(ctx,frozen,owner,attempt.share);
    need(attempt.title===sample[i]&&detail.date.getTime()>=last&&share.date>=detail.date&&detail.sha!==share.sha,'SLOT_OR_ORDER');
    last=share.date.getTime();
    need(typeof attempt.url==='string','SHARE_LINK_UNKNOWN');
    if(share.xml)need(share.xml.includes(attempt.url),'SHARE_LINK_UNKNOWN');
    const url=attempt.url.startsWith('https://v.douyin.com/')?(await resolveCopiedShareLink(attempt.url)).resolved_url:attempt.url;
    const id=/^https:\/\/www\.douyin\.com\/video\/(\d{16,24})$/.exec(url)?.[1];
    need(id,'VIDEO_ID_UNKNOWN');
    const scope={run:owner.run_id,run_id:owner.run_id,profile:ctx.profile,source_commit:ctx.source_commit,
      line_key:ctx.line,video_id:id,video_url:url,observed_at:detail.date.toISOString(),evidence_id:owner.run_id+'-candidate'+(i+1)+'-link-t1'};
    let observation;
    if(detail.xml){
      observation=metrics.buildObservation({...scope,xml:detail.xml});
      need(observation.likes.raw===(attempt.likes_raw??'')&&observation.comment_total.raw===(attempt.comment_total_raw??''),'METRICS_DISPLAY');
    }else{
      const likes=visibleMetric(attempt.likes_raw),comment_total=visibleMetric(attempt.comment_total_raw),n=comment_total.value;
      const fact={version:2,...scope,likes,comment_total,comment_tier:n===null?'unknown':n===0?'zero':n<=100?'1_100':n<=500?'101_500':'over_500',evidence:{kind:'agent_observed_android_screenshot',sha256:detail.sha}};
      observation={...fact,digest:hex(JSON.stringify(fact))};
    }
    result.push({video:{videoId:id,videoUrl:url,title:attempt.title,keyword:frozen.business.keyword,metrics:observation},detail:detail.sha,share:share.sha});
  }
  return {first:first.sha,rows:result};
}
