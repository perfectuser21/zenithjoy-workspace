import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import {verifyDirectMedia,verifyPlaybackObservation} from './native-recording-originals.mjs';
import { verifyQualificationDeviceBinding } from './qualification-artifacts.mjs';
import { reviewQualificationVisualOriginals } from './standalone-qualification-preparation.mjs';
import { qualificationBudget } from './registered-activity/qualification-budget.mjs';
import { readHiddenClockCycle, verifyRecordingFrames } from './native-playback-rail.mjs';
import { validatePlaybackCycle } from './registered-activity/video-coverage.mjs';
import { transcribeRecording } from './registered-activity/asr-source.mjs';
import { parseCompatibleTranscript } from './asr-protocol.mjs';
import { requireBusiness as need } from './native-business-task.mjs';

const execute=promisify(execFile);
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const visualArchive=fileURLToPath(new URL('./leadgen-foundation/sources/102.json',import.meta.url));
const ocr=fileURLToPath(new URL('../../scripts/phone-account-patrol/ocr.swift',import.meta.url));
const hex=/^[a-f\d]{64}$/;
export function originalsDirectory(owner) {
  for(const id of [owner.task_id,owner.run_id]) need(typeof id==='string' && /^[a-f\d-]{36}$/.test(id));
  const dir=path.join(os.homedir(),'.local/share/zenithjoy/native-business-evidence',owner.task_id,owner.run_id);
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  const st=fs.lstatSync(dir);
  need(st.isDirectory() && st.uid===process.getuid() && !(st.mode&0o077) && fs.realpathSync(dir)===dir);
  return dir;
}
function installedRecorder(ctx) {
  const runtime=path.join(os.homedir(),'.local/share/zenithjoy/scrcpy-sdk33-v3.3.4-header-flush-62cacd64');
  const verifier=fileURLToPath(new URL('./runtime/scrcpy-runtime.py',import.meta.url));
  need(sha(fs.readFileSync(ctx.python))===ctx.python_sha256,'QUALIFICATION_HOST_CHECKER_SOURCE');
  const result=spawnSync(ctx.python,['-I',verifier,'verify','--runtime-kind','sdk33','--runtime-root',runtime],
    {encoding:'utf8',timeout:10000,maxBuffer:65536});
  need(result.status===0,'QUALIFICATION_CAPTURE_TOOL_UNVERIFIED');
  return JSON.parse(result.stdout);
}
export function captureSource(ctx,verifyRuntime=installedRecorder) {
  const config=fs.readFileSync(ctx.adb_host_config);
  need(fs.realpathSync(ctx.adb_host_config)===ctx.adb_host_config && sha(config)===ctx.adb_host_config_sha256,
    'QUALIFICATION_ADB_HOST_UNVERIFIED');
  const policy=JSON.parse(config);
  need(policy.schema_version===2 && policy.host_id===ctx.host && /^tcp:127\.0\.0\.1:[1-9]\d{0,4}$/.test(policy.endpoint) &&
    Number(policy.endpoint.split(':').at(-1))<=65535 && fs.realpathSync(policy.adb_realpath)===policy.adb_realpath &&
    sha(fs.readFileSync(policy.adb_realpath))===policy.adb_sha256,'QUALIFICATION_ADB_HOST_UNVERIFIED');
  const runtime=verifyRuntime(ctx);
  need(runtime.verified===true && path.isAbsolute(runtime.client_path) && path.isAbsolute(runtime.server_path) &&
    path.isAbsolute(runtime.library_directory) && hex.test(runtime.client_sha256) && hex.test(runtime.server_sha256),
    'QUALIFICATION_CAPTURE_TOOL_UNVERIFIED');
  need(typeof ctx.adb_serial==='string' && /^[A-Za-z0-9_.:-]+$/.test(ctx.adb_serial),'QUALIFICATION_ADB_BINDING_MISMATCH');
  return {schema:'native-scrcpy/v1',command:runtime.client_path,sha256:runtime.client_sha256,
    server_sha256:runtime.server_sha256,args:['-s',ctx.adb_serial,'--force-adb-forward','--no-window','--no-playback',
      '--audio-source=playback','--audio-dup','--require-audio'],
    env:{ADB:policy.adb_realpath,ADB_SERVER_SOCKET:policy.endpoint,SCRCPY_SERVER_PATH:runtime.server_path,DYLD_LIBRARY_PATH:runtime.library_directory},
    import_manifest:'native/qualification-proof.json'};
}
function bytes(root,file,max=64*1024*1024) {
  need(typeof file==='string' && file.startsWith(root+'/') && fs.realpathSync(file)===file);
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  try {
    const st=fs.fstatSync(fd);
    need(st.isFile() && st.nlink===1 && st.uid===process.getuid() && !(st.mode&0o022) && st.size>0 && st.size<=max);
    const data=fs.readFileSync(fd);
    need(data.length===st.size);
    return data;
  } finally {fs.closeSync(fd);}
}
function validateReferences(root,node) {
  if(!node || typeof node!=='object') return;
  if(Object.hasOwn(node,'path')){
    need(hex.test(node.sha256) && sha(bytes(root,node.path))===node.sha256,'QUALIFICATION_ORIGINAL_CHANGED');
  }
  for(const child of Object.values(node))validateReferences(root,child);
}

async function clocks(root,coverage,visual) {
  const frames=[],clockReadings=[];
  for(const panel of coverage.panels) {
    need(['A','B','C','D','E'].includes(panel.label));
    const file=path.resolve(root,panel.frame),png=bytes(root,file,3*1024*1024);
    need(sha(png)===panel.sha256 && png.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')));
    const {stdout}=await execute('/usr/bin/swift',[ocr,file],{timeout:12000,maxBuffer:1024*1024});
    const rows=JSON.parse(stdout).filter(r=>r.confidence>=.6).map(r=>r.text);
    const times=rows.flatMap(t=>[...t.matchAll(/\b(\d{1,3}:[0-5]\d)\s*[/／]\s*(\d{1,3}:[0-5]\d)\b/g)]);
    need(times.length<=1,'QUALIFICATION_NATIVE_CLOCK_AMBIGUOUS');
    clockReadings.push(times);
    const observation=visual.frames.find(f=>f.label===panel.label);
    frames.push({label:panel.label,pts_seconds:panel.pts_seconds,playback_elapsed:times[0]?.[1]??null,playback_total:times[0]?.[2]??null,
      frame_observation:observation?.text??null,playback_state:null,frame_sha256:panel.sha256});
  }
  return {frames,clockReadings};
}
export async function importOriginals({owner,ctx,frozen,video,accounts}) {
  const root=originalsDirectory(owner), manifestFile=path.join(root,'native','qualification-proof.json');
  const raw=bytes(root,manifestFile,512*1024),manifest=JSON.parse(raw);
  const runIdentity={workflow:'102',task_id:owner.task_id,run_id:owner.run_id,run_tag:owner.run_id};
  need(manifest.schema==='activity-evidence/v1' && Object.entries(runIdentity).every(([k,v])=>manifest.identity?.[k]===v));
  const evidence=manifest.qualification_evidence,spec=evidence?.[video],budget=qualificationBudget({scope:frozen.scope},video);
  need(spec && spec.expected_run===owner.run_id && spec.video_id===video && !spec.asr && spec.required_seconds>0 &&
    [owner.run_id,'registered-'+owner.run_id].includes(spec.local_owner) && (spec.capture_schema==='native-scrcpy/v1' || (spec.video_identity && spec.video_after && spec.video_identity.path!==spec.video_after.path)) && spec.recording && spec.coverage_json && spec.wav);
  validateReferences(root,evidence);
  const coverage=JSON.parse(bytes(root,spec.coverage_json.path,512*1024));
  const {recording,visual}=spec.capture_schema==='native-scrcpy/v1'
    ? await directOriginals({spec,ctx,owner,accounts,video,coverage,root,budget})
    : await historicalOriginals({spec,ctx,owner,accounts,video,root,budget,evidence,manifest,runIdentity});
  const {frames,clockReadings}=await clocks(root,coverage,visual);
  if(spec.capture_schema==='native-scrcpy/v1' && clockReadings.every(t=>t.length===1))
    await verifyRecordingFrames({spec,panels:coverage.panels,root});
  const duration=clockReadings.every(t=>t.length===1)?validatePlaybackCycle(frames,budget.duration):
    await readHiddenClockCycle({spec,panels:coverage.panels,root,anchor:spec.duration_anchor,times:clockReadings,frozenDuration:budget.duration});
  need(recording.audio_seconds>=duration && spec.required_seconds<=duration,'QUALIFICATION_FULL_CYCLE_INVALID');
  return {root,audioFile:spec.wav.path,audio_sha256:spec.wav.sha256,manifest_sha256:sha(raw),duration_seconds:recording.audio_seconds,
    video_id:video,run_id:owner.run_id,source_duration_seconds:duration,coverage:frames,visual_sha256:visual.sha256};
}
async function directOriginals({spec,ctx,owner,accounts,video,coverage,root,budget}) {
  const route=captureSource(ctx);
  need(typeof spec.evidence_id==='string' && spec.evidence_id.startsWith(owner.run_id+'-') &&
    spec.client_sha256===route.sha256 && spec.server_sha256===route.server_sha256,'QUALIFICATION_CAPTURE_RUNTIME_CHANGED');
  verifyQualificationDeviceBinding({context:ctx,spec,videoId:video,originRun:owner.run_id,platformAccounts:accounts},
    {ZJ_ADB_HOST_CONFIG:ctx.adb_host_config,DOUYIN_PHONE_REGISTRY:ctx.phone_registry});
  const names=['activity','window','audio','serial','sdk','uid'];
  for(const phase of ['before','after']){
    const assets=spec.observations?.[phase];
    const sample=Object.fromEntries(names.map(name=>{
      const ref=assets?.[name];
      need(ref && (phase==='before' || ref.path!==spec.observations.before[name].path),'QUALIFICATION_OBSERVATION_REQUIRED');
      return [name,bytes(root,ref.path,8*1024*1024).toString('utf8')];
    }));
    verifyPlaybackObservation(sample,video,ctx.serial);
  }
  const seconds=await verifyDirectMedia(spec.recording.path,spec.wav.path,spec.required_seconds);
  need(seconds<=Math.min(budget.captureMax,budget.asrMax) && coverage.recording?.sha256===spec.recording.sha256 &&
    coverage.sheet_sha256===spec.coverage_image?.sha256,'QUALIFICATION_RECORDING_INVALID');
  need(Array.isArray(coverage.panels) && coverage.panels.map(p=>p.label).join('')==='ABCDE' &&
    coverage.panels.every((p,i)=>Number.isFinite(p.pts_seconds) && p.pts_seconds>=0 && p.pts_seconds<seconds &&
      (!i||p.pts_seconds>coverage.panels[i-1].pts_seconds)), 'QUALIFICATION_COVERAGE_INCOMPLETE');
  const frames=spec.visual_observations;
  need(Array.isArray(frames) && frames.length>=1 && frames.length<=3 && new Set(frames.map(f=>f.label)).size===frames.length &&
    frames.every(f=>coverage.panels.some(p=>p.label===f.label) && typeof f.text==='string' && f.text.trim()===f.text &&
      f.text.length>0 && Buffer.byteLength(f.text)<=480),'QUALIFICATION_VISUAL_OBSERVATION_INVALID');
  return {recording:{audio_seconds:seconds},visual:{frames,sha256:sha(JSON.stringify([owner.task_id,owner.run_id,video,spec.coverage_json.sha256,frames]))}};
}

async function historicalOriginals({spec,ctx,owner,accounts,video,root,budget,evidence,manifest,runIdentity}) {
  const program=fileURLToPath(new URL('./qualification-artifacts.py',import.meta.url));
  need(sha(fs.readFileSync(program))==='4a524714a08a44ab683b88da2d3cf87859005d6784f53df49cefe7db531333d3' &&
    path.isAbsolute(ctx.python) && fs.realpathSync(ctx.python)===ctx.python &&
    sha(fs.readFileSync(ctx.python))===ctx.python_sha256,'QUALIFICATION_HOST_CHECKER_SOURCE');
  const check=identity=>{
    const exact={...spec,video_identity:identity};
    verifyQualificationDeviceBinding({context:ctx,spec:exact,videoId:video,originRun:owner.run_id,platformAccounts:accounts},
      {ZJ_ADB_HOST_CONFIG:ctx.adb_host_config,DOUYIN_PHONE_REGISTRY:ctx.phone_registry});
    const res=spawnSync(ctx.python,['-I',program],{input:JSON.stringify({kind:'recording',spec:exact}),encoding:'utf8',maxBuffer:1024*1024,timeout:20000});
    need(res.status===0,'QUALIFICATION_ORIGINAL_READER');
    return JSON.parse(res.stdout);
  };
  const recording=await check(spec.video_identity),after=await check(spec.video_after);
  for(const r of [recording,after])need(r.capture_or_valid_cache==='passed' && r.native_video_identity==='passed' &&
    r.audio_sha256===spec.wav.sha256 && r.audio_seconds>0 && r.audio_seconds<=Math.min(budget.captureMax,budget.asrMax),'QUALIFICATION_RECORDING_INVALID');
  const archive=fs.readFileSync(visualArchive);
  const entry=JSON.parse(archive).files['qualification/visual-evidence.mjs'];
  need(sha(entry.source)==='c9856cba758087d07bdc449544c3b74c76609a20757c58c13387d6eb0e9766b6');
  const {visual}=await reviewQualificationVisualOriginals({readFrozenFile:()=>archive,runDirectory:root,runIdentity,spec,manifest,evidence,
    videoId:video,audio:spec.wav.path,recording});
  return {recording,visual};
}
export async function verifiedTranscript({owner,ctx,frozen,original,client}) {
  const dir=path.join(original.root,'.business-asr');
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  need(fs.realpathSync(dir)===dir && !(fs.statSync(dir).mode&0o077));
  const receipt=path.join(dir,'response.json');
  const verify=data=>{
    need(data.audio_sha256===original.audio_sha256 && data.manifest_sha256===original.manifest_sha256 && data.run_id===owner.run_id &&
      data.provider?.http_status===200 && hex.test(data.provider.raw_sha256) && Number.isSafeInteger(data.provider.raw_bytes) && data.provider.raw_bytes>0 &&
      (!data.provider.body?.code || ['Success','SUCCESS'].includes(data.provider.body.code)));
    const text=parseCompatibleTranscript(data.provider.body);
    need(typeof text==='string' && text.trim() && Buffer.byteLength(text)<=256*1024);
    return {text,provider_receipt_sha256:sha(JSON.stringify(data.provider))};
  };
  const id=sha('native-asr/v1/'+owner.task_id+'/'+owner.run_id+'/'+original.video_id).slice(0,32);
  const audit=await client.query("SELECT detail FROM zenithjoy.db_audit WHERE id=$1 AND org_id=$2 AND member_id='native-collection-host' AND action='qualification_asr_original'",[id,owner.tenant_id]);
  if(fs.existsSync(receipt)){
    const raw=bytes(original.root,receipt,2*1024*1024);
    need(audit.rows.length===1 && audit.rows[0].detail?.receipt_sha256===sha(raw),'QUALIFICATION_PROVIDER_RECEIPT_UNBOUND');
    return verify(JSON.parse(raw));
  }
  need(!audit.rows.length,'QUALIFICATION_PROVIDER_ORIGINAL_MISSING');
  const mark=path.join(dir,'started');
  fs.writeFileSync(mark,original.audio_sha256,{mode:0o400,flag:'wx'});
  let response;
  const text=await transcribeRecording({binding:{deadline_ms:frozen.deadline,resource:{context:ctx}},
    scope:{task_id:owner.task_id,run_id:owner.run_id,owner:ctx.actor??owner.machine_id,action_id:'asr-'+original.audio_sha256,audio_sha256:original.audio_sha256,video_id:original.video_id},
    audioFile:original.audioFile,directory:dir,recordProvider:raw=>{if(raw.http_status===200)response=raw;}});
  const data={run_id:owner.run_id,audio_sha256:original.audio_sha256,manifest_sha256:original.manifest_sha256,provider:response};
  const checked=verify(data);
  need(checked.text===text);
  const raw=Buffer.from(JSON.stringify(data));
  fs.writeFileSync(receipt,raw,{mode:0o400,flag:'wx'});
  await client.query("INSERT INTO zenithjoy.db_audit(id,org_id,member_id,action,detail) VALUES($1,$2,'native-collection-host','qualification_asr_original',$3::jsonb)",
    [id,owner.tenant_id,JSON.stringify({task_id:owner.task_id,run_id:owner.run_id,video_id:original.video_id,receipt_sha256:sha(raw)})]);
  return checked;
}
