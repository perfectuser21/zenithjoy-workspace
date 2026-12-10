// 在数字时码隐藏、原生进度条仍可辨时，从同一录像逐帧读进度。
// PTS 只定位画面；播放位置从画面像素单独得到。
import { execFile } from 'node:child_process';
import { open } from 'node:fs/promises';
import { promisify } from 'node:util';
import { requireBusiness as need } from './native-business-task.mjs';
const execute=promisify(execFile);
const width=160;
const rate=4;
const ffmpeg=process.env.DOUYIN_FFMPEG_BIN || (process.platform==='darwin'?'/opt/homebrew/bin/ffmpeg':'/usr/bin/ffmpeg');

export function verifyContinuousRail(track,pts,duration){
  need(Number.isInteger(duration) && duration>1 && duration<=300 && pts.length===5 &&
    pts.every((p,i)=>Number.isFinite(p) && p>=0 && (!i||p>pts[i-1])),'COVERAGE_ANCHOR_DURATION');
  const indexes=pts.map(p=>Math.round(p*rate));
  const [start,begin,middle,end,replay]=indexes;
  need(start<begin && begin<middle && middle<end && end<replay && replay<track.length,'COVERAGE_NATIVE_NEIGHBORS');
  const values=track.slice(start,replay+1);
  need(values.every(v=>typeof v==='number' && Number.isFinite(v) && v>=0 && v<=1),'COVERAGE_RAIL_UNREADABLE');
  const transitions=values.flatMap((v,i)=>i && values[i-1]>.9 && v<.1?[i]:[]);
  need(transitions.length===1,'COVERAGE_LOOP_UNVERIFIED');
  const boundary=start+transitions[0];
  need(end<boundary && boundary<=replay && track[start]*duration<=1 && track[replay]*duration<=1 &&
    track[end]*duration>=duration-1 && track[begin]<track[middle] && track[middle]<track[end] &&
    Math.abs(track[middle]-.5)<=.2,'COVERAGE_LOOP_BOUNDARY');
  let previous=track[start]*duration,origin=previous;
  for(let i=start+1;i<=replay;i++){
    const value=(track[i]+(i>=boundary?1:0))*duration;
    const tolerance=Math.max(.09,2*duration/width);
    need(value+tolerance>=previous && value-previous<=1/rate+tolerance &&
      Math.abs(value-origin-(i-start)/rate)<=Math.max(.4,tolerance), 'COVERAGE_PLAYBACK_DISCONTINUITY');
    previous=value;
  }
  return duration;
}

function railPosition(row,from,to){
  // 仅接受从左到右、同一亮度的已播段，以及同一较暗亮度的待播段。
  if(from-to<36)return null;
  const firstDark=row.findIndex(v=>v<(from+to)/2);
  const split=firstDark===-1?width:firstDark;
  if(!row.every((v,i)=>Math.abs(v-(i<split?from:to))<=22))return null;
  return split/width;
}

async function decode(args,limit){
  const result=await execute(ffmpeg,['-v','error','-protocol_whitelist','file,pipe',...args,'-threads','1','-f','rawvideo','pipe:1'],
    {encoding:'buffer',maxBuffer:limit,timeout:30000});
  return result.stdout;
}

export async function readHiddenClockCycle({spec,panels,root,anchor,times,frozenDuration}){
  need(anchor?.video_id===spec.video_id && anchor.recording_sha256===spec.recording.sha256 &&
    anchor.frame_sha256===panels[0].sha256 && times[0]?.length===1 &&
    ['0:00','00:00'].includes(times[0][0][1]),'COVERAGE_NATIVE_ANCHOR');
  const [minutes,seconds]=times[0][0][2].split(':').map(Number),duration=minutes*60+seconds;
  need(!frozenDuration || [Math.floor(frozenDuration),Math.ceil(frozenDuration)].includes(duration),'COVERAGE_DURATION_CONFLICT');
  const {x,y,w}=anchor.rail??{};
  need([x,y,w].every(Number.isSafeInteger) && x>=0 && y>=0 && w>=160,'COVERAGE_NATIVE_RAIL');
  const audio=async(file,select)=>execute(ffmpeg,['-v','error','-protocol_whitelist','file,pipe','-i',file,...select,
    '-ac','1','-ar','16000','-f','s16le','pipe:1'],{encoding:'buffer',maxBuffer:10*1024*1024,timeout:30000});
  const [recorded,wav]=await Promise.all([audio(spec.recording.path,['-map','0:a:0']),audio(spec.wav.path,[])]);
  need(recorded.stdout.length>=duration*32000 && recorded.stdout.equals(wav.stdout),'COVERAGE_AUDIO_MEDIA_MISMATCH');
  await verifyRecordingFrames({spec,panels,root});
  const data=await decode(['-i',spec.recording.path,'-t',String(panels[4].pts_seconds+1),'-an','-vf',
    'fps=4,format=gray,crop='+w+':1:'+x+':'+y+',scale=160:1:flags=area'],width*rate*302);
  need(data.length%width===0);
  const middle=Math.round(panels[2].pts_seconds*rate)*width;
  const from=data[middle],to=data[middle+width-1];
  const track=Array.from({length:data.length/width},(_,i)=>railPosition(data.subarray(i*width,(i+1)*width),from,to));
  return verifyContinuousRail(track,panels.map(p=>p.pts_seconds),duration);
}

export async function verifyRecordingFrames({spec,panels,root}) {
  const reference=(file,pts,format)=>decode([...(pts===null?[]:['-ss',String(pts)]),'-i',file,
    '-frames:v','1','-vf','format='+format+',scale=64:64:flags=area,format=gray'],4096);
  for(const panel of panels){
    need(/^receipts\/[A-Za-z0-9_.-]+\.png$/.test(panel.frame) && Number.isFinite(panel.pts_seconds) && panel.pts_seconds>=0);
    const file=root+'/'+panel.frame;
    const image=await open(file,'r');
    const header=Buffer.alloc(25);
    try {
      const {bytesRead}=await image.read(header,0,header.length,0);
      need(bytesRead===header.length && header.readBigUInt64BE(0)===0x89504e470d0a1a0an &&
        header.readUInt32BE(8)===13 && header.toString('ascii',12,16)==='IHDR','COVERAGE_FRAME_MEDIA_MISMATCH');
    } finally {await image.close();}
    // 先按原 PNG 的色深展开录像和引用帧，再以相同路径缩放并计算灰度。
    const format=header[24]===16?'rgb48be':'rgb24';
    const [original,cited]=await Promise.all([reference(spec.recording.path,panel.pts_seconds,format),reference(file,null,format)]);
    need(original.length===4096 && cited.length===4096 && original.reduce((d,v,i)=>d+Math.abs(v-cited[i]),0)/4096<1.5,'COVERAGE_FRAME_MEDIA_MISMATCH');
  }
}
