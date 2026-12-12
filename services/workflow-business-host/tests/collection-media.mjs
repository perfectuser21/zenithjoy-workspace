import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';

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
