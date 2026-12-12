import {chmodSync, existsSync} from 'node:fs';
import {execFile} from 'node:child_process';
import {isDeepStrictEqual, promisify} from 'node:util';
import {isAbsolute, join} from 'node:path';
import {homedir} from 'node:os';
import {adbOriginalScope, readAdbOriginalLease} from './native-adb-original.mjs';
import {nativeRecordingSource} from './native-recording-source.mjs';
import {verifyDirectMedia} from './native-recording-originals.mjs';
import {digest, durableFile, privateDirectory, readLocalFile} from './registered-phone-evidence.mjs';
import {exact, need} from './registered-activity/business-scope.mjs';
import {wavDuration} from './registered-activity/asr-tools.mjs';

const exec = promisify(execFile);
const namePattern = /^[a-z][a-z0-9_]{0,63}$/;
const sha = /^[a-f0-9]{64}$/;
const maxVideo = 32 * 1024 ** 2;
const maxAudio = 6 * 1024 ** 2;
const recorderStartupMs = 18_000;

export function isNativeRecording(grant) {
  return grant?.source==='managed_recording' || grant?.source==='agent_recording';
}

export function nativeAudioGrant(scope, name) {
  need(typeof name === 'string' && namePattern.test(name),'ASR_NAME');
  const settings = scope.resource.native_asr;
  const grants = settings && Object.hasOwn(settings, scope.workflow) && settings[scope.workflow];
  need(grants && Object.hasOwn(grants, name),'ASR_GRANT');
  const grant=grants[name];
  if (isNativeRecording(grant) && Object.hasOwn(grant,'activity_key')) {
    need(typeof grant.activity_key==='string' && namePattern.test(grant.activity_key)
      && scope.activities?.includes(grant.activity_key),'ASR_RECORDING_ACTIVITY');
  }
  return grant;
}

function managedRecordingDir(scope,principal,name,grant,create) {
  need(isNativeRecording(grant) && isAbsolute(grant.audio_dir??''),'ASR_RECORDING_GRANT');
  const identity=adbOriginalScope(scope.resource.context,principal);
  const root=privateDirectory(grant.audio_dir);
  const task=privateDirectory(join(root,identity.task_id),create);
  const run=privateDirectory(join(task,identity.run_id),create);
  return {identity,dir:privateDirectory(join(run,name),create)};
}

export async function readNativeAudioOriginal(scope,principal,name,grant,{verifyProof,readLease=readAdbOriginalLease}) {
  need(typeof verifyProof==='function','ASR_ORIGINAL_AUTHORITY');
  const {identity,dir}=managedRecordingDir(scope,principal,name,grant,false);
  const {manifest,proof}=JSON.parse(readLocalFile(join(dir,'recording.json'),8192));
  need(manifest && isDeepStrictEqual(manifest.identity,identity) && manifest.workflow===scope.workflow
    && manifest.resource===name && manifest.grant_sha256===digest(JSON.stringify(grant)) && sha.test(proof??'') && Number.isSafeInteger(manifest.seconds)
    && manifest.started_ms<manifest.finished_ms && manifest.finished_ms<=Date.now()
    && manifest.finished_ms<=scope.deadline,'ASR_RECORDING_SCOPE');
  if (grant.source==='agent_recording') need(manifest.source===grant.source &&
    manifest.witness_sha256===manifest.video_sha256,'ASR_WITNESS_MISMATCH');
  await verifyProof(digest(JSON.stringify(manifest)),proof);
  const assertDevice=async()=>need(isDeepStrictEqual(
    await readLease(scope.resource.context,principal,scope.deadline),manifest.lease),'ASR_RECORDING_LEASE_CHANGED');
  await assertDevice();
  const bytes=readLocalFile(join(dir,'audio.wav'),maxAudio);
  const video=readLocalFile(join(dir,'recording.mkv'),maxVideo);
  need(digest(bytes)===manifest.audio_sha256 && digest(video)===manifest.video_sha256,'ASR_ORIGINAL_CHANGED');
  return {artifact_id:name,sha256:manifest.audio_sha256,bytes,manifest,dir,assertDevice};
}

function remaining(deadline) {
  const budget=deadline-Date.now();
  need(budget>0,'ASR_RECORDING_DEADLINE');
  return budget;
}

async function physicalSerial(route,identity,deadline) {
  const {stdout}=await exec(route.env.ADB,['-P',String(identity.port),'-s',identity.serial,'shell','-T','getprop','ro.serialno'],{
    encoding:'utf8',timeout:Math.min(5000,remaining(deadline)),maxBuffer:4096,
  });
  need(stdout.trim()===identity.device,'ASR_RECORDING_DEVICE');
}

async function recordMedia({route,media,seconds,deadline,signal}) {
  await exec(route.command,[...route.args,'--time-limit='+seconds,'--record='+media],{
    env:{HOME:homedir(),PATH:'/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin',...route.env},
    signal,timeout:Math.min(seconds*1000+recorderStartupMs,remaining(deadline)),killSignal:'SIGKILL',maxBuffer:65536,
  });
}

async function extractAudio(media,audio,deadline) {
  const ffmpeg=process.env.DOUYIN_FFMPEG_BIN || (process.platform==='darwin'?'/opt/homebrew/bin/ffmpeg':'/usr/bin/ffmpeg');
  await exec(ffmpeg,['-nostdin','-v','error','-protocol_whitelist','file,pipe','-i',media,'-map','0:a:0',
    '-vn','-ac','1','-ar','16000','-c:a','pcm_s16le','-n',audio],{
    timeout:Math.min(12000,remaining(deadline)),maxBuffer:65536,
  });
}

function describeOriginal({manifest,dir}) {
  return {audio_resource:manifest.resource,duration_seconds:manifest.duration_seconds,
    audio_sha256:manifest.audio_sha256,video_sha256:manifest.video_sha256,
    recording_path:join(dir,'recording.mkv'),audio_path:join(dir,'audio.wav')};
}

export function captureNativeAudio(scope,principal,input,options) {
  return acceptRecording(scope,principal,input,false,options);
}

export function witnessNativeAudio(scope,principal,input,options) {
  return acceptRecording(scope,principal,input,true,options);
}

async function observeWriter(options) {
  const {witnessRecording}=await import('./native-media-witness.mjs');
  return witnessRecording(options);
}

async function acceptRecording(scope,principal,input,observed,{
  witness=observeWriter,
  authorize,sealProof,verifyProof,record=recordMedia,extract=extractAudio,readLease=readAdbOriginalLease,
  recordingSource=nativeRecordingSource,checkDevice=physicalSerial,checkMedia=verifyDirectMedia,
}={}) {
  exact(input,['audio_resource','seconds']);
  need(typeof authorize==='function' && typeof sealProof==='function' && typeof verifyProof==='function','ASR_ORIGINAL_AUTHORITY');
  const {audio_resource:name,seconds}=input;
  const grant=nativeAudioGrant(scope,name);
  need(grant.source===(observed?'agent_recording':'managed_recording'),'ASR_RECORDING_MODE');
  need(Number.isSafeInteger(grant.max_seconds) && grant.max_seconds<=95
    && Number.isSafeInteger(seconds) && seconds>=1 && seconds<=grant.max_seconds,'ASR_RECORDING_LIMIT');
  await authorize();
  const {deadline,resource:{context}}=scope;
  const {identity,dir}=managedRecordingDir(scope,principal,name,grant,true);
  if (existsSync(join(dir,'recording.json'))) {
    const existing=await readNativeAudioOriginal(scope,principal,name,grant,{verifyProof,readLease});
    need(existing.manifest.seconds===seconds,'ASR_RECORDING_CONFLICT');
    await authorize();
    return describeOriginal(existing);
  }
  need(remaining(deadline)>(observed?seconds:seconds+5)*1000,'ASR_RECORDING_DEADLINE');
  const route=recordingSource(context);
  const lease=await readLease(context,principal,deadline);
  const check=async()=>{
    await authorize();
    need(isDeepStrictEqual(await readLease(context,principal,deadline),lease),'ASR_RECORDING_LEASE_CHANGED');
  };
  await checkDevice(route,identity,deadline);
  const started_ms=Date.now();
  const ready={started_ms,seconds};
  if (observed) {
    const {ADB,ADB_SERVER_SOCKET,SCRCPY_SERVER_PATH,DYLD_LIBRARY_PATH}=route.env??{};
    Object.assign(ready,{task_id:principal.task_id,run_id:principal.run_id,serial:identity.serial,
      client:route.command,client_sha256:route.sha256,env:{ADB,ADB_SERVER_SOCKET,SCRCPY_SERVER_PATH,DYLD_LIBRARY_PATH}});
  }
  const onReady=()=>durableFile(join(dir,'started'),Buffer.from(JSON.stringify(ready)));
  if (!observed) onReady();
  const media=join(dir,'recording.mkv'), audio=join(dir,'audio.wav');
  const controller=new AbortController();
  let timer,pending,finished=false;
  const watch=()=>{
    timer=setTimeout(()=>{
      pending=check().then(()=>{if(!finished)watch();},error=>controller.abort(error));
    },1800);
  };
  watch();
  let observation;
  try {
    const request={route,media,seconds,deadline,signal:controller.signal};
    if (observed) {
      observation=await witness({...request,startedMs:started_ms,onReady});
      need(observation?.sha256===digest(readLocalFile(media,maxVideo)),'ASR_WITNESS_MISMATCH');
    } else await record(request);
  }
  finally {
    finished=true;
    clearTimeout(timer);
    await pending;
  }
  if (controller.signal.aborted) throw controller.signal.reason;
  await check();
  await checkDevice(route,identity,deadline);
  await extract(media,audio,deadline);
  const original=readLocalFile(media,maxVideo),wav=readLocalFile(audio,maxAudio);
  if (observed) need(digest(original)===observation.sha256,'ASR_WITNESS_MISMATCH');
  const duration_seconds=wavDuration(wav);
  need(duration_seconds<=seconds+2 && duration_seconds>=Math.max(1,seconds-3),'ASR_RECORDING_DURATION');
  need(await checkMedia(media,audio,Math.max(1,seconds-3))===duration_seconds,'ASR_RECORDING_MEDIA_CHANGED');
  need(readLocalFile(media,maxVideo).equals(original) && readLocalFile(audio,maxAudio).equals(wav),'ASR_RECORDING_MEDIA_CHANGED');
  chmodSync(media,0o600);
  chmodSync(audio,0o600);
  await check();
  const finished_ms=Date.now();
  remaining(deadline);
  const manifest={identity,workflow:scope.workflow,resource:name,grant_sha256:digest(JSON.stringify(grant)),lease,started_ms,finished_ms,seconds,duration_seconds,
    ...(observed?{source:'agent_recording',witness_sha256:observation.sha256}:{}),
    audio_sha256:digest(wav),video_sha256:digest(original)};
  const proof=await sealProof(digest(JSON.stringify(manifest)));
  need(sha.test(proof??''),'ASR_ORIGINAL_AUTHORITY');
  durableFile(join(dir,'recording.json'),Buffer.from(JSON.stringify({manifest,proof})));
  return describeOriginal({manifest,dir});
}
