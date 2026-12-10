import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';

test('从连续音视频解码真实五帧和邻帧，拒绝替换锚点、原件与音轨',async t=>{
  const fs=await import('node:fs/promises'),os=await import('node:os'),path=await import('node:path');
  const {createHash}=await import('node:crypto');
  const {readHiddenClockCycle}=await import('../../phone-adb-controller/native-playback-rail.mjs');
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'native-rail-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  await fs.mkdir(path.join(root,'receipts'));
  const ff=process.env.DOUYIN_FFMPEG_BIN||'ffmpeg';
  const command=(args,extra={})=>{const r=spawnSync(ff,['-v','error','-y',...args],{...extra});assert.ifError(r.error);assert.equal(r.status,0,String(r.stderr));};
  const file=path.join(root,'track.mkv'),wav=path.join(root,'audio.wav');
  const frames=Buffer.alloc(36*160*64);
  for(let i=0;i<36;i++){
    const pos=Math.round((i/4%8)/8*160);
    for(let y=0;y<64;y++)for(let x=0;x<160;x++)frames[(i*64+y)*160+x]=y===55?(x<pos?225:43):((x+y+i*8)%220);
  }
  command(['-f','rawvideo','-pix_fmt','gray','-s','160x64','-r','4','-i','pipe:0','-f','lavfi','-i','sine=frequency=480:sample_rate=16000',
    '-t','9','-c:v','ffv1','-c:a','pcm_s16le',file],{input:frames});
  command(['-i',file,'-vn','-ac','1','-ar','16000',wav]);
  const sha=async f=>createHash('sha256').update(await fs.readFile(f)).digest('hex');
  const panels=[];
  for(const [i,pts_seconds] of [0,1,4,7.75,8.25].entries()){
    const frame='receipts/'+i+'.png';
    command(['-ss',String(pts_seconds),'-i',file,'-frames:v','1',path.join(root,frame)]);
    panels.push({pts_seconds,frame,sha256:await sha(path.join(root,frame))});
  }
  const spec={video_id:'7000000000000000001',recording:{path:file,sha256:await sha(file)},wav:{path:wav}};
  const anchor={video_id:spec.video_id,recording_sha256:spec.recording.sha256,frame_sha256:panels[0].sha256,rail:{x:0,y:55,w:160}};
  const request={spec,panels,root,anchor,times:[[['','0:00','0:08']],[],[],[],[]],frozenDuration:8};
  assert.equal(await readHiddenClockCycle(request),8);
  await assert.rejects(readHiddenClockCycle({...request,anchor:{...anchor,rail:{x:1,y:55,w:160}}}),/COVERAGE_NATIVE_RAIL/);
  for(const bad of [{video_id:'7000000000000000002'},{frame_sha256:'f'.repeat(64)}]){
    await assert.rejects(readHiddenClockCycle({...request,anchor:{...anchor,...bad}}),/COVERAGE_NATIVE_ANCHOR/);
  }
  await assert.rejects(readHiddenClockCycle({...request,frozenDuration:9}),/COVERAGE_DURATION_CONFLICT/);
  await fs.copyFile(path.join(root,panels[1].frame),path.join(root,panels[2].frame));
  await assert.rejects(readHiddenClockCycle(request),/COVERAGE_FRAME_MEDIA_MISMATCH/);
  await fs.unlink(wav);
  await assert.rejects(readHiddenClockCycle(request));
});

test('直连录音以原始设备观测核实同片与独占播放音轨',async()=>{
  const {verifyPlaybackObservation}=await import('../../phone-adb-controller/native-recording-originals.mjs');
  const vid='7000000000000000001',pkg='com.ss.android.ugc.aweme';
  const player='AudioPlaybackConfiguration type:android.media.AudioTrack u/pid:10012/203 state:started usage=USAGE_MEDIA mutedState:none FormatInfo';
  const sample={activity:"feed_param=FeedParam{aid='"+vid+"'}",window:'mCurrentFocus=Window{a u0 '+pkg+'/.detail.ui.DetailActivity}',
    audio:'PlaybackActivityMonitor dump time: now\n  players:\n'+player+'\nEvents log: players',uid:'package:'+pkg+' uid:10012',sdk:'34',serial:'physical'};
  verifyPlaybackObservation(sample,vid,'physical');
  for(const changed of [{uid:sample.uid+'\npackage:foreign uid:10012'},{serial:'wrong'},{activity:sample.activity.replace(vid,'7000000000000000002')},
    {audio:sample.audio.replace(player,player+'\n'+player)}])assert.throws(()=>verifyPlaybackObservation({...sample,...changed},vid,'physical'));
});

test('直录 MKV 的 Opus 音轨须与 16k 单声道 WAV 逐样本相符',async t=>{
  const fs=await import('node:fs/promises'),os=await import('node:os'),path=await import('node:path');
  const {verifyDirectMedia}=await import('../../phone-adb-controller/native-recording-originals.mjs');
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'native-audio-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const mkv=path.join(dir,'raw.mkv'),wav=path.join(dir,'audio.wav'),wrong=path.join(dir,'other.wav');
  const ff=process.env.DOUYIN_FFMPEG_BIN||'ffmpeg';
  const run=args=>{const r=spawnSync(ff,['-v','error','-nostdin',...args]);assert.equal(r.status,0,String(r.stderr));};
  run(['-f','lavfi','-i','color=size=32x32:rate=5','-f','lavfi','-i','sine=frequency=700:sample_rate=48000',
    '-t','2','-c:v','ffv1','-c:a','libopus',mkv]);
  run(['-i',mkv,'-vn','-ac','1','-ar','16000',wav]);
  assert.ok(await verifyDirectMedia(mkv,wav,1)>=1);
  await assert.rejects(verifyDirectMedia(mkv,wav,40),/AUDIO_MISMATCH/);
  run(['-f','lavfi','-i','sine=frequency=701:sample_rate=16000','-t','2',wrong]);
  await assert.rejects(verifyDirectMedia(mkv,wrong,1),/AUDIO_MISMATCH/);
});
