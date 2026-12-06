import fs from 'node:fs';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash} from 'node:crypto';
import {digest,name,need,readLocalFile,readPhoneActivityHistory,runRoot} from './registered-phone-evidence.mjs';

const exec=promisify(execFile);
export const captureId=(activity,action)=>'act-'+digest(name(activity)+'/'+name(action)).slice(0,48);
function original(binding,activityKey,action){
  const profile=name(binding.resource.context.profile),start=captureId(activityKey,action);
  const base=path.join(runRoot(binding),'capture','evidence',profile);
  const sdkText=readLocalFile(path.join(base,start+'.capture-sdk.txt'),16).toString('ascii').trim();
  need(/^\d{2}$/.test(sdkText),'RECORD_SDK');
  const sdk=Number(sdkText),format=sdk===31?'wav':'mkv';
  const file=path.join(base,start+'.rec.'+format);
  need(fs.realpathSync(file)===file,'RECORD_PATH');
  return {file,sdk,format};
}
export function summarizeMedia(raw){
  const duration=Number(raw.format?.duration);
  need(Number.isFinite(duration)&&duration>0&&duration<=400,'RECORD_DURATION');
  const facts={duration_seconds:duration,video:null,audio:null};
  const streamMap=new Map();
  for(const s of raw.streams??[]){
    need(['video','audio'].includes(s.codec_type)&&!facts[s.codec_type]&&typeof s.codec_name==='string'&&Number.isSafeInteger(s.index),'RECORD_STREAM');
    streamMap.set(s.index,s.codec_type);
    facts[s.codec_type]={codec:s.codec_name,frames:0,first_pts_seconds:null,last_pts_seconds:null};
  }
  for(const frame of raw.frames??[]){
    const kind=streamMap.get(frame.stream_index);
    const pts=Number(frame.best_effort_timestamp_time),stream=facts[kind];
    need(stream && frame.media_type===kind && typeof frame.best_effort_timestamp_time==='string' &&
      Number.isFinite(pts)&&pts>=0&&(stream.last_pts_seconds===null||pts>=stream.last_pts_seconds),'RECORD_PTS');
    stream.first_pts_seconds??=pts;stream.last_pts_seconds=pts;stream.frames++;
  }
  need(facts.audio?.frames>0 && (!facts.video||facts.video.frames>0),'RECORD_FRAMES');
  return facts;
}
export async function observePhoneRecording({binding,activityKey,startAction}){
  const {file,sdk,format}=original(binding,activityKey,startAction);
  const handle=await fs.promises.open(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try{
    const stat=await handle.stat();
    need(stat.isFile()&&stat.uid===process.getuid()&&stat.nlink===1&&!(stat.mode&0o022)&&stat.size>0&&stat.size<=2*1024**3,'RECORD_FILE');
    const sha=createHash('sha256');
    for await(const bytes of handle.createReadStream({autoClose:false}))sha.update(bytes);
    const budget=binding.cleanup_deadline_ms-Date.now();
    need(budget>0,'DEADLINE');
    const probe=fs.realpathSync('/opt/homebrew/bin/ffprobe');
    const {stdout}=await exec(probe,['-v','error','-protocol_whitelist','file','-show_format','-show_streams','-show_frames','-show_entries',
      'format=duration:stream=index,codec_type,codec_name:frame=media_type,stream_index,best_effort_timestamp_time','-of','json',file],
      {timeout:Math.min(budget,120000),maxBuffer:16*1024**2,env:{PATH:'/usr/bin:/bin',LANG:'C'}});
    const end=await handle.stat(),atPath=fs.lstatSync(file);
    need(stat.dev===atPath.dev&&stat.ino===atPath.ino&&stat.ctimeMs===end.ctimeMs&&stat.size===end.size,'RECORD_DRIFT');
    const media=summarizeMedia(JSON.parse(stdout));
    need(sdk!==31||(!media.video&&media.audio.codec==='pcm_s16le'),'RECORD_CAPTURE_MODE');
    return {task_id:binding.task_id,run_id:binding.run_id,activity_key:activityKey,start_action:startAction,
      profile:binding.resource.context.profile,serial:binding.resource.context.serial,
      media_sha256:sha.digest('hex'),bytes:stat.size,sdk,format,...media};
  }finally{await handle.close();}
}
export async function readPhoneRecording({binding,activityKey,startAction,stopAction}){
  const events=readPhoneActivityHistory({binding,activityKey}).filter(e=>e.stage==='completed');
  const start=events.find(e=>e.kind==='phone_record_start'&&e.action_name===startAction);
  const stop=events.find(e=>e.kind==='phone_record_stop'&&e.action_name===stopAction&&e.args[0]===startAction);
  need(start&&stop&&start.sequence<stop.sequence&&stop.artifact?.media_sha256,'RECORD_STOP_PROOF');
  const current=await observePhoneRecording({binding,activityKey,startAction});
  need(digest(JSON.stringify(current))===digest(JSON.stringify(stop.artifact)),'RECORD_DRIFT');
  return {...current,stop_action:stopAction};
}

export async function extractPhoneFrame({binding,activityKey,startAction,stopAction,index,destination}) {
  need(Number.isSafeInteger(index)&&index>=0&&index<100000,'RECORD_FRAME');
  const facts=await readPhoneRecording({binding,activityKey,startAction,stopAction});
  need(facts.video&&index<facts.video.frames,'VIDEO_FRAME_UNAVAILABLE');
  const {file}=original(binding,activityKey,startAction),stat=fs.lstatSync(file);
  const budget=binding.cleanup_deadline_ms-Date.now();
  need(budget>0,'DEADLINE');
  const binary=fs.realpathSync('/opt/homebrew/bin/ffmpeg');
  const {stderr}=await exec(binary,['-hide_banner','-loglevel','info','-nostdin','-n','-protocol_whitelist','file',
    '-i',file,'-map','0:v:0','-vf','select=eq(n\\,'+index+'),showinfo','-fps_mode','vfr','-frames:v','1','-update','1',destination],
    {timeout:Math.min(budget,120000),maxBuffer:1024*1024,env:{PATH:'/usr/bin:/bin',LANG:'C'}});
  const match=stderr.match(/\bn:\s*0\s+pts:\s*-?\d+\s+pts_time:\s*([\d.eE+-]+)/);
  const pts=Number(match?.[1]),after=fs.lstatSync(file);
  need(match && Number.isFinite(pts) && pts>=0&&after.ino===stat.ino&&after.dev===stat.dev&&after.ctimeMs===stat.ctimeMs,'RECORD_FRAME_PTS');
  return {start_action:startAction,stop_action:stopAction,media_sha256:facts.media_sha256,frame_index:index,pts_seconds:pts};
}
