import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
const parser=fileURLToPath(new URL('./douyin-observation.py',import.meta.url));
const actions=/^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;
export const need=(value,reason)=>{if(!value)throw Error('ACTIVITY_EVIDENCE_'+reason);};
export const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
export function nativeField(xml,kind,params={}){
  const src=spawnSync('python3',['-I',parser],{input:JSON.stringify({xml,kind,...params}),encoding:'utf8',timeout:5000,maxBuffer:4*1024*1024});
  need(src.status===0,'NATIVE_'+kind.toUpperCase());return JSON.parse(src.stdout);
}
export async function original(ctx,name,format='xml'){
  need(actions.test(name)&&typeof name==='string','ACTION_NAME');
  const {binding,activityKey,readArtifact}=ctx;
  const r=await readArtifact({binding,activityKey,actionName:name,format});
  need(r?.task_id===binding.task_id&&r.run_id===binding.run_id&&r.activity_key===activityKey
    &&r.action_name===name&&r.format===format&&r.profile===binding.resource.context.profile
    &&r.serial===binding.resource.context.serial&&Buffer.isBuffer(r.bytes)&&hash(r.bytes)===r.sha256,'ARTIFACT');
  return format==='xml'?new TextDecoder('utf-8',{fatal:true}).decode(r.bytes):r;
}
export function historyRows(ctx){
 const {history,binding,activityKey}=ctx;
 need(Array.isArray(history)&&history.every(r=>r.task_id===binding.task_id&&r.run_id===binding.run_id
   &&r.profile===binding.resource.context.profile&&r.serial===binding.resource.context.serial&&r.activity_key===activityKey),'HISTORY_SCOPE');
 // 孤立 started 表示操作结果不明，不能跨越它建立身份证据。
 const rows=[];
 for(let i=0;i<history.length;i+=2){
   const a=history[i],b=history[i+1];
   need(a.stage==='started'&&b?.stage==='completed'&&a.action_name===b.action_name&&a.kind===b.kind
     &&JSON.stringify(a.args)===JSON.stringify(b.args)&&b.sequence===a.sequence+1,'HISTORY_INCOMPLETE');
   rows.push(b);
 }
 need(new Set(rows.map(r=>r.action_name)).size===rows.length
   &&rows.every((r,i)=>Number.isSafeInteger(r.sequence)&&(!i||rows[i-1].sequence<r.sequence)),'HISTORY_ORDER');
 return rows;
}
export async function verifyCopiedLink(ctx){
 const {link}=ctx;
 const names=['before','detail','share','panel','copy','field','paste','result'];
 need(link&&Object.keys(link).sort().join()===names.slice().sort().join()&&names.every(k=>typeof link[k]==='string'&&actions.test(link[k])),'LINK_FIELDS');
 const rows=historyRows(ctx);
 const indices=names.map(k=>rows.findIndex(row=>row.action_name===link[k]));
 need(indices.every((n,i)=>n>=0&&(!i||n>indices[i-1])),'LINK_ORDER');
 const [before,detail,share,panel,copy,field,paste,result]=indices;
 need(before>1&&rows[before-2].kind==='phone_tree'&&rows[before-1].kind==='phone_paste'&&rows[before].kind==='phone_tree'
   &&rows[detail].kind==='phone_tree'&&rows[share].kind==='phone_tap'&&rows[panel].kind==='phone_tree'
   &&rows[copy].kind==='phone_tap'&&rows[field].kind==='phone_tree'&&rows[paste].kind==='phone_paste'&&rows[result].kind==='phone_tree'
   &&share===detail+1&&panel===share+1&&copy===panel+1&&paste===field+1&&result===paste+1,'LINK_ACTIONS');
 const quiet=new Set(['phone_back','phone_tree','phone_screenshot','phone_foreground','phone_open_app']);
 for(let i=copy+1;i<field;i++){
   if(quiet.has(rows[i].kind))continue;
   need(rows[i].kind==='phone_tap'&&rows[i-1].kind==='phone_tree','COPY_CHANGED');
   nativeField(await original(ctx,rows[i-1].action_name),'scratch',{point:rows[i].args});
 }
 for(let i=before+1;i<detail;i++){
   if(['phone_back','phone_tree','phone_foreground','phone_screenshot','phone_open_url','phone_open_app','phone_swipe','phone_open_pasted_profile','phone_record_start','phone_record_stop','phone_record_status','phone_record_audio','phone_record_frame'].includes(rows[i].kind))continue;
   need(rows[i].kind==='phone_tap'&&rows[i-1].kind==='phone_tree','CLIPBOARD_CHANGED');
   nativeField(await original(ctx,rows[i-1].action_name),'non_copy_tap',{point:rows[i].args});
 }
 const beforeValue=nativeField(await original(ctx,link.before),'field'),freshDetail=await original(ctx,link.detail);
 const seed=nativeField(await original(ctx,rows[before-2].action_name),'field');
 need(!/https?:\/\//i.test(seed)&&seed!==beforeValue,'BASELINE_PASTE_UNOBSERVED');
 nativeField(freshDetail,ctx.profileIdentity?'profile_share':'share',{point:rows[share].args,identity:ctx.profileIdentity});
 nativeField(await original(ctx,link.panel),'copy',{point:rows[copy].args});
 const priorField=nativeField(await original(ctx,link.field),'field');
 need(!/https?:\/\//i.test(priorField),'FIELD_HAS_LINK');
 const after=nativeField(await original(ctx,link.result),'field');
 const match=after.match(/https?:\/\/[^\s]+/g);
 need(match?.length===1&&!beforeValue.includes(match[0])&&/^https:\/\/(?:v\.douyin\.com\/[A-Za-z0-9_-]+\/?|www\.douyin\.com\/video\/\d{16,24})$/.test(match[0]),'PASTED_LINK');
 return {url:match[0],detail:freshDetail,sequence:rows[result].sequence,detail_sequence:rows[detail].sequence,
   observed_at:rows[result].recorded_at,evidence_id:link.detail};
}
