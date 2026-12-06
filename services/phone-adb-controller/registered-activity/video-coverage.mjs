// 仅核对提交者选择的五个真实原帧，不选择关键帧，也不代做业务判定。
import {need,original} from './douyin-observation.mjs';
import {qualificationBudget} from './qualification-budget.mjs';
import {exact} from './business-scope.mjs';
const labels=['A','B','C','D','E'];
export function qualificationSourceDuration(business,videoId){
  return qualificationBudget(business,videoId).duration;
}
function clock(seconds){
  if(typeof seconds!=='string'||!/^\d{1,3}:[0-5]\d(?::[0-5]\d)?$/.test(seconds))return null;
  return seconds.split(':').reduce((n,v)=>n*60+Number(v),0);
}
export function validatePlaybackCycle(frames,sourceDuration){
  need(frames.length===5&&frames.every((f,i)=>f.label===labels[i]&&Number.isFinite(f.pts_seconds)
    &&f.pts_seconds>=0&&(!i||frames[i-1].pts_seconds<f.pts_seconds)),'COVERAGE_FRAME_ORDER');
  const totals=frames.map(f=>clock(f.playback_total)),elapsed=frames.map(f=>clock(f.playback_elapsed));
  const t=totals[0];
  // 原生计时器以整秒显示，最后一帧允许一秒的显示误差。
  need(t>1&&totals.every(n=>n===t)&&elapsed.every(n=>n!==null&&n>=0&&n<=t),'COVERAGE_VISIBLE_CLOCK');
  if(sourceDuration!==undefined){
    // 原生播放器只显示整数秒，兼容冻结输入的非整数秒显示精度。
    need(t===Math.floor(sourceDuration)||t===Math.ceil(sourceDuration),'COVERAGE_SOURCE_DURATION');
  }
  const [zero,begin,mid,end,replay]=elapsed;
  need(zero<=1&&begin>=zero&&begin<mid&&mid<end&&end>=t-1
    &&Math.abs(mid-t/2)<=Math.abs(begin-t/2)&&Math.abs(mid-t/2)<=Math.abs(end-t/2)
    &&(replay<=1||frames[4].playback_state==='ended'&&replay>=t-1),'COVERAGE_FULL_CYCLE');
  const observations=frames.filter(f=>typeof f.frame_observation==='string'&&f.frame_observation.trim());
  need(observations.length>=1&&observations.length<=3,'COVERAGE_FRAME_OBSERVATIONS');
  return t;
}
export function verifiedSourceDuration({observed,frozen,captureMax,requested,mediaSeconds,audioSeconds}){
  need(Number.isInteger(captureMax)&&captureMax>0&&captureMax<=300&&Number.isInteger(requested)
    &&requested>0&&requested<=captureMax,'COVERAGE_CAPTURE_LIMIT');
  need(Number.isInteger(observed)&&observed>1&&observed<=captureMax,'COVERAGE_VISIBLE_CLOCK');
  const duration=frozen??observed;
  need(Number.isFinite(duration)&&duration>0&&(observed===Math.floor(duration)||observed===Math.ceil(duration)),'COVERAGE_SOURCE_DURATION');
  need([mediaSeconds,audioSeconds].every(n=>Number.isFinite(n)&&n>=duration&&n<=captureMax)
    &&requested>=duration,'RECORDING_COVERAGE');
  return duration;
}
export async function readCoverage(ctx,rows,recording,sourceDuration){
  const {binding,activityKey,input}=ctx,items=input.coverage;
  need(recording.video?.frames>=5&&Array.isArray(items)&&items.length===5,'SYNCHRONIZED_VIDEO_FRAMES_REQUIRED');
  const {readVisualObservation}=await import('./visual-observation.mjs');
  const frames=[];
  for(const [i,item] of items.entries()){
    exact(item,['label','frame_action','observation_action']);
    const row=rows.find(r=>r.action_name===item.frame_action&&r.kind==='phone_record_frame'),a=row?.artifact;
    need(item.label===labels[i]&&a?.start_action===recording.start_action&&a.stop_action===recording.stop_action
      &&a.media_sha256===recording.media_sha256&&Number.isSafeInteger(a.frame_index)&&a.frame_index>=0
      &&a.frame_index<recording.video.frames&&(!i||a.frame_index>frames[i-1].frame_index),'COVERAGE_RECORDING_SCOPE');
    const png=await original(ctx,item.frame_action,'png'),obs=readVisualObservation({binding,activityKey,actionName:item.observation_action});
    need(a.sha256===png.sha256&&obs.image_action===item.frame_action&&obs.image_sha256===png.sha256&&obs.verifier?.role==='checker','COVERAGE_FRAME_BINDING');
    const {playback_elapsed,playback_total,playback_state,frame_observation}=obs.raw_object_fields;
    frames.push({...item,sha256:png.sha256,frame_index:a.frame_index,pts_seconds:a.pts_seconds,playback_elapsed,playback_total,
      playback_state:playback_state??null,frame_observation:frame_observation??null,verifier:obs.verifier});
  }
  return {frames,observed:validatePlaybackCycle(frames,sourceDuration)};
}
