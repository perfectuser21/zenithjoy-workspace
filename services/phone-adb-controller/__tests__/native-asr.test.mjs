import assert from 'node:assert/strict';
import {createHash, createHmac, randomUUID} from 'node:crypto';
import {existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {execFileSync, spawn} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
import {capturePhoneArtifact, recordPhoneEvent} from '../registered-phone-evidence.mjs';
import test from 'node:test';
import {runBusinessRequest} from '../native-business-dispatch.mjs';
import {sealNativeAudio, verifyNativeAudio, verifyOwnerConnection} from '../native-business-task.mjs';
import {captureNativeAudio} from '../native-audio-original.mjs';
import {transcribeNativeAudio} from '../native-asr.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
function fixture(t, workflow) {
  const root = realpathSync(mkdtempSync(join(tmpdir(),'native-asr-')));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  const audioDir=join(root,'audio'), receiptDir=join(root,'receipts');
  for (const dir of [audioDir,receiptDir]) mkdirSync(dir,{mode:0o700});
  const principal={task_id:randomUUID(),run_id:randomUUID(),tenant_id:randomUUID(),machine_id:'fixture-mac'};
  const id='audio-'+randomUUID();
  const wav=Buffer.alloc(32044);
  wav.write('RIFF'); wav.writeUInt32LE(32036,4); wav.write('WAVEfmt ',8);
  wav.writeUInt32LE(16,16); wav.writeUInt16LE(1,20); wav.writeUInt16LE(1,22);
  wav.writeUInt32LE(16000,24); wav.writeUInt32LE(32000,28); wav.writeUInt16LE(2,32);
  wav.writeUInt16LE(16,34); wav.write('data',36); wav.writeUInt32LE(32000,40);
  wav.writeUInt32LE(workflow.length,44);
  const sha256=hash(wav);
  writeFileSync(join(audioDir,id+'.wav'),wav,{mode:0o600});
  writeFileSync(join(audioDir,id+'.json'),JSON.stringify({...principal,workflow,artifact_id:id,sha256}),{mode:0o600});
  const scope={workflow,deadline:Date.now()+20000,business:{scope:{audio_resources:{speech:{artifact_id:id,sha256}}}},
    resource:{context:{actor:'fixture-owner'},native_asr:{[workflow]:{speech:{audio_dir:audioDir,receipt_dir:receiptDir}}}}};
  return {scope,principal,sha256};
}

test('two unrelated Workflows transcribe only their authorized WAV and replay the verified receipt', async t => {
  for (const workflow of ['asset_notes','meeting_summary']) {
    const {scope,principal,sha256}=fixture(t,workflow);
    let uploads=0;
    const transcribe=async ({audioFile,scope:request,recordProvider,authorize})=>{
      await authorize();
      assert.equal(hash(readFileSync(audioFile)),sha256);
      assert.equal(request.audio_sha256,sha256);
      uploads++;
      recordProvider({http_status:200,raw_sha256:'a'.repeat(64),raw_bytes:150,body:{output:{text:workflow}}});
      return workflow;
    };
    const call=input=>runBusinessRequest({principal,request:{operation:'asr',input}},{
      live:async()=>{},readScope:async(owner,mode)=>{
        assert.equal(owner,principal);
        assert.equal(mode.managedAsr,true);
        return scope;
      }, transcribeAudio:(bound,owner,body,options)=>transcribeNativeAudio(bound,owner,body,{transcribe,...options}),
    });
    const input={audio_resource:'speech'};
    const result=await call(input);
    assert.deepEqual(await call(input),result);
    assert.equal(result.text,workflow);
    assert.equal(result.audio_sha256,sha256);
    assert.equal(result.run_id,principal.run_id);
    assert.equal(uploads,1);
  }
});

test('the audio gate rejects unbound files, wrong identities, changed audio, replay after loss and privilege injection', async t => {
  const {scope,principal}=fixture(t,'meeting_summary');
  let provider=0;
  const invoke=(s=scope,p=principal,i={audio_resource:'speech'},authorize=async()=>{})=>
    transcribeNativeAudio(s,p,i,{authorize,transcribe:async()=>{provider++;throw Error('unknown');}});
  for (const field of ['run_id','task_id','tenant_id','machine_id']) {
    await assert.rejects(invoke(scope,{...principal,[field]:randomUUID()}),/ASR_OWNER/);
  }
  await assert.rejects(invoke(scope,principal,{audio_resource:'speech',url:'https://example.invalid/test.wav'}),/INPUT_FIELDS/);
  await assert.rejects(invoke(scope,principal,{audio_resource:'../../etc/passwd'}),/ASR_NAME/);
  await assert.rejects(invoke({...scope,workflow:'other'}),/ASR_GRANT/);
  await assert.rejects(invoke({...scope,deadline:Date.now()-1}),/ASR_DEADLINE/);
  await assert.rejects(invoke(scope,principal,undefined,async()=>{throw Error('revoked');}),/revoked/);
  const wrong=structuredClone(scope);
  wrong.business.scope.audio_resources.speech.sha256='0'.repeat(64);
  await assert.rejects(invoke(wrong),/ASR_OWNER/);
  assert.equal(provider,0);
  await assert.rejects(invoke(),/unknown/);
  await assert.rejects(invoke(),/ASR_ATTEMPT_RESERVED/);
  assert.equal(provider,1);
});


test('native ASR consumes an original completed by the existing recording producer', async t => {
  const {scope,principal,sha256}=fixture(t,'warehouse_voice_note');
  const config=scope.resource.native_asr[scope.workflow].speech;
  const input={audio_resource:'speech'};
  const original=scope.business.scope.audio_resources.speech;
  const priorHome=process.env.HOME;
  process.env.HOME=config.receipt_dir;
  t.after(()=>{process.env.HOME=priorHome;});
  scope.resource.context.profile='fixture-profile';
  scope.resource.context.serial='fixture-serial';
  const activityKey='capture_note', actionName='extract-original';
  scope.activities=[activityKey];
  scope.resource.native_asr[scope.workflow].speech={
    receipt_dir:config.receipt_dir, recording_activity:activityKey, recording_action:actionName,
  };
  scope.business.scope.audio_resources.speech={recording_action:actionName};
  const binding={...principal,resource:scope.resource};
  const artifact=capturePhoneArtifact({binding,activityKey,actionName,format:'wav',
    file:join(config.audio_dir,original.artifact_id+'.wav'),cwd:config.receipt_dir});
  let calls=0;
  const transcribe=async ({scope:bound,recordProvider})=>{
    calls++;
    assert.equal(bound.audio_sha256,sha256);
    recordProvider({http_status:200,raw_sha256:'a'.repeat(64),raw_bytes:150,body:{output:{text:'warehouse voice note'}}});
    return 'warehouse voice note';
  };
  const run=()=>transcribeNativeAudio(scope,principal,input,{authorize:async()=>{},transcribe});
  await assert.rejects(run(),/RECORDING_UNCONFIRMED/);
  recordPhoneEvent({binding,activityKey,actionName,kind:'phone_record_audio',args:['session'],stage:'completed',artifact});
  assert.equal((await run()).audio_sha256,sha256);
  assert.equal(calls,1);
  scope.activities=[];
  await assert.rejects(run(),/ASR_RECORDING_SCOPE/);
  assert.equal(calls,1);
});

test('authorizes a same-run managed recording that did not exist when the task was frozen',async t=>{
  const {scope,principal}=fixture(t,'meeting_summary');
  scope.business={};
  scope.resource.native_asr.meeting_summary.speech={
    source:'managed_recording',max_seconds:45,
    audio_dir:scope.resource.native_asr.meeting_summary.speech.audio_dir,
    receipt_dir:scope.resource.native_asr.meeting_summary.speech.receipt_dir,
  };
  const deps={live:async()=>{},readScope:async()=>scope,handlers:new Map(),
    recordAudio:async(bound,owner,request,{authorize})=>{
      assert.equal(bound,scope);
      assert.equal(owner,principal);
      assert.deepEqual(request,{audio_resource:'speech',seconds:41});
      await authorize();
      return {reference:'sealed-audio'};
    },
  };
  assert.deepEqual(await runBusinessRequest({principal,request:{operation:'capture_audio_original',
    input:{audio_resource:'speech',seconds:41}}},deps),{reference:'sealed-audio'});
});

function managedFixture(t) {
  const {scope,principal}=fixture(t,'meeting_summary');
  const old=scope.resource.native_asr.meeting_summary.speech;
  scope.activities=['record_meeting'];
  scope.resource.native_asr.meeting_summary.speech={
    source:'managed_recording',activity_key:'record_meeting',max_seconds:45,audio_dir:old.audio_dir,receipt_dir:old.receipt_dir,
  };
  const wav=join(old.audio_dir,scope.business.scope.audio_resources.speech.artifact_id+'.wav');
  scope.business={};
  const adb=join(old.audio_dir,'adb.json');
  const doc=JSON.stringify({transport:'tcp',endpoint:'tcp:127.0.0.1:5045'});
  writeFileSync(adb,doc,{mode:0o600});
  Object.assign(scope.resource.context,{adb_host_config:adb,adb_host_config_sha256:hash(doc),
    tenant_id:principal.tenant_id,serial:'fixture-device',adb_serial:'fixture:15555'});
  delete scope.resource.context.actor;
  return {scope,principal,wav};
}

test('managed capture allows a 12 second cold start before the recording clock begins',async t=>{
  const {scope,principal,wav}=managedFixture(t);
  scope.deadline=Date.now()+30000;
  const slowRecorder=`
    const [limit,output]=process.argv.slice(1);
    const seconds=Number(limit.slice('--time-limit='.length));
    setTimeout(()=>require('node:fs').writeFileSync(output.slice('--record='.length),'finished'),12000+1000*seconds);
  `;
  const original=await captureNativeAudio(scope,principal,{audio_resource:'speech',seconds:1},{
    authorize:async()=>{},sealProof:async digest=>hash(digest),verifyProof:async()=>{},
    readLease:async()=>({owner:principal.run_id}),checkDevice:async()=>{},
    recordingSource:()=>({command:process.execPath,args:['-e',slowRecorder,'--']}),
    extract:async(media,audio)=>writeFileSync(audio,readFileSync(wav)),checkMedia:async()=>1,
  });
  assert.equal(readFileSync(original.recording_path,'utf8'),'finished');
  assert.equal(original.duration_seconds,1);
});

test('managed capture seals genuine local video and audio before an explicit ASR request',async t=>{
  const {scope,principal}=managedFixture(t);
  let recordings=0,uploads=0,ownsLease=true,ownerActive=true;
  const secret=randomUUID();
  const sealProof=async digest=>createHmac('sha256',secret).update(digest).digest('hex');
  const verifyProof=async(digest,signature)=>assert.equal(signature,await sealProof(digest),'untrusted audio proof');
  const authorize=async()=>{if(!ownerActive)throw Error('owner revoked');};
  const readLease=async()=>ownsLease?{generation:'3',owner:principal.run_id}:{generation:'4',owner:'foreign'};
  const ffmpeg=process.env.DOUYIN_FFMPEG_BIN || (process.platform==='darwin'?'/opt/homebrew/bin/ffmpeg':'/usr/bin/ffmpeg');
  const record=async ({media})=>{
    recordings++;
    execFileSync(ffmpeg,['-nostdin','-v','error','-f','lavfi','-i','color=c=blue:s=64x64:r=12',
      '-f','lavfi','-i','sine=frequency=440:sample_rate=48000','-t','2','-c:v','libx264','-c:a','libopus',media]);
  };
  const capture=input=>captureNativeAudio(scope,principal,input,{
    authorize,sealProof,verifyProof,readLease,record,recordingSource:()=>({}),checkDevice:async()=>{},
  });
  const transcribe=async ({audioFile,scope:providerScope,recordProvider})=>{
    uploads++;
    assert.equal(providerScope.owner,principal.machine_id);
    assert.equal(hash(readFileSync(audioFile)),providerScope.audio_sha256);
    recordProvider({http_status:200,raw_sha256:'b'.repeat(64),raw_bytes:120,body:{output:{text:'isolated audio'}}});
    return 'isolated audio';
  };
  const asr=(owner=principal,input={audio_resource:'speech'})=>transcribeNativeAudio(scope,owner,input,{
    authorize,verifyProof,readLease,transcribe,
  });
  const captureRequest={audio_resource:'speech',seconds:2};
  await assert.rejects(asr());
  await assert.rejects(capture({...captureRequest,source:'/tmp/other.wav'}));
  await assert.rejects(capture({...captureRequest,seconds:46}),/ASR_RECORDING_LIMIT/);
  const deadline=scope.deadline;
  scope.deadline=Date.now()+1000;
  await assert.rejects(capture(captureRequest),/ASR_RECORDING_DEADLINE/);
  assert.equal(recordings,0);
  scope.deadline=deadline;
  const original=await capture(captureRequest);
  assert.equal(original.duration_seconds,2);
  assert.equal(original.audio_sha256,hash(readFileSync(original.audio_path)));
  assert.equal(original.video_sha256,hash(readFileSync(original.recording_path)));
  assert.equal(uploads,0);
  assert.deepEqual(await capture(captureRequest),original);
  assert.equal(recordings,1);
  await assert.rejects(asr({...principal,run_id:randomUUID()}));
  await assert.rejects(asr(principal,{audio_resource:'speech',path:original.audio_path}));
  ownsLease=false;
  await assert.rejects(asr(),/ASR_RECORDING_LEASE_CHANGED/);
  ownsLease=true;
  ownerActive=false;
  await assert.rejects(asr(),/owner revoked/);
  ownerActive=true;
  assert.equal(uploads,0);
  const result=await asr();
  assert.equal(result.text,'isolated audio');
  assert.equal(result.audio_sha256,original.audio_sha256);
  assert.equal(result.audio_action,'speech');
  assert.match(result.action_name,/^asr-[a-f0-9]{64}$/);
  assert.equal(result.activity_key,'record_meeting');
  scope.activities=[];
  await assert.rejects(asr(),/ASR_RECORDING_ACTIVITY/);
  scope.activities=['record_meeting'];
  assert.deepEqual(await asr(),result);
  assert.equal(uploads,1);
  const configured=scope.resource.native_asr.meeting_summary;
  configured.speech.max_seconds=40;
  await assert.rejects(asr(),/ASR_RECORDING_SCOPE/);
  configured.speech.max_seconds=45;
  configured.interrupted={...configured.speech};
  let sealed=false;
  await assert.rejects(captureNativeAudio(scope,principal,{audio_resource:'interrupted',seconds:2},{
    authorize,sealProof:async()=>{sealed=true;},verifyProof,readLease,
    record:async({media})=>{await record({media});ownsLease=false;},
    recordingSource:()=>({}),checkDevice:async()=>{},
  }),/ASR_RECORDING_LEASE_CHANGED/);
  ownsLease=true;
  assert.equal(sealed,false);
  await assert.rejects(asr(principal,{audio_resource:'interrupted'}));
  assert.equal(uploads,1);
  writeFileSync(original.audio_path,Buffer.from('changed'));
  await assert.rejects(asr(),/ASR_ORIGINAL_CHANGED/);
  assert.equal(uploads,1);
});


test('the actual Node and Python guard exchange a signed audio proof over an inherited fd',async t=>{
  const host=fileURLToPath(new URL('../../workflow-business-host/',import.meta.url));
  const python=`
import os, socket
from audio_proof import audio_proof_reply
with socket.socket(fileno=3) as guard, guard.makefile('rb') as read:
    key = os.urandom(32)
    principal = {"task_id":"fixture-task","run_id":"fixture-run","tenant_id":"fixture-tenant","machine_id":"fixture-mac"}
    while line := read.readline(160):
        if line == b'check\\n':
            guard.sendall(b'yes\\n')
            continue
        op = 'capture_audio_original' if line.startswith(b'seal-audio ') else 'asr'
        reply = audio_proof_reply(line, op, principal, key)
        if reply is None:
            break
        for index in range(0, len(reply), 8):
            guard.sendall(reply[index:index + 8])
`;
  const child=spawn('python3',['-c',python],{cwd:host,stdio:['ignore','ignore','inherit','pipe']});
  t.after(()=>child.kill());
  const exited=once(child,'exit');
  const guard=child.stdio[3],digest='c'.repeat(64);
  await verifyOwnerConnection(guard);
  const proof=await sealNativeAudio(guard,digest);
  assert.match(proof,/^[a-f0-9]{64}$/);
  await verifyNativeAudio(guard,digest,proof);
  await assert.rejects(verifyNativeAudio(guard,'d'.repeat(64),proof),/OWNER_REVOKED/);
  assert.deepEqual(await exited,[0,null]);
});

test('现场录制由 Agent 启动，独立核对原件后仅向原运行交付转写凭据',async t=>{
  const {scope,principal}=managedFixture(t);
  const grant=scope.resource.native_asr.meeting_summary.speech;
  grant.source='agent_recording';
  const input={audio_resource:'speech',seconds:2};
  const key=randomUUID();
  const proof=value=>createHmac('sha256',key).update(value).digest('hex');
  let witnessed=0;
  const deps={
    authorize:async()=>{},readLease:async()=>({generation:1}),checkDevice:async()=>{},
    sealProof:async value=>proof(value),verifyProof:async(value,tag)=>assert.equal(tag,proof(value)),
    recordingSource:()=>({}),record:async()=>assert.fail('服务不可代启录制器'),
    witness:async({media,onReady})=>{
      const marker=join(media,'..','started');
      assert.equal(existsSync(marker),false,'不得提前通知 Agent');
      onReady();
      assert.equal(JSON.parse(readFileSync(marker)).run_id,principal.run_id);
      witnessed++;
      execFileSync(process.env.DOUYIN_FFMPEG_BIN||'ffmpeg',['-v','error','-f','lavfi','-i','color=c=blue:s=64x64:r=12',
        '-f','lavfi','-i','sine=frequency=440:sample_rate=48000','-t','2','-c:v','libx264','-c:a','libopus',media]);
      return {sha256:hash(readFileSync(media)),samples:4};
    }
  };
  const dispatch=(operation,body)=>runBusinessRequest({principal,request:{operation,input:body}},{
    live:async()=>{},readScope:async()=>scope,
    recordAudio:()=>assert.fail('禁止回退'),
    witnessAudio:(s,p,i,opts)=>witnessNativeAudio(s,p,i,{...deps,...opts})
  });
  const {witnessNativeAudio}=await import('../native-audio-original.mjs');
  const {operations}=await dispatch('describe',{});
  assert.equal(operations.capture_audio_original,undefined);
  assert.deepEqual(operations.asr.audio_resources,['speech']);
  const location=operations.witness_audio_original.audio_resources[0].recording_path;
  assert.equal(location,join(grant.audio_dir,principal.task_id,principal.run_id,'speech','recording.mkv'));
  await assert.rejects(captureNativeAudio(scope,principal,input,deps),/ASR_RECORDING_MODE/);
  await assert.rejects(dispatch('witness_audio_original',{...input,path:'other.mkv'}),/INPUT_FIELDS/);
  const original=await dispatch('witness_audio_original',input);
  assert.equal(original.recording_path,location);
  assert.deepEqual(await dispatch('witness_audio_original',input),original);
  assert.equal(witnessed,1);
  const transcribe=async ({recordProvider})=>{
    recordProvider({http_status:200,raw_sha256:'b'.repeat(64),raw_bytes:150,body:{output:{text:'isolated speech'}}});
    return 'isolated speech';
  };
  const transcript=await transcribeNativeAudio(scope,principal,{audio_resource:'speech'},{...deps,transcribe});
  assert.equal(transcript.audio_action,'speech');
  assert.equal(transcript.activity_key,'record_meeting');
  assert.equal(transcript.audio_sha256,original.audio_sha256);
  assert.match(transcript.action_name,/^asr-/);
  await assert.rejects(transcribeNativeAudio(scope,{...principal,run_id:randomUUID()},{audio_resource:'speech'},{...deps,transcribe}));
  writeFileSync(location,'different');
  await assert.rejects(dispatch('witness_audio_original',input),/ASR_ORIGINAL_CHANGED/);
});

test('现场录制原件与独立观察摘要不符时禁止出具凭据',async t=>{
  const {scope,principal}=managedFixture(t);
  scope.resource.native_asr.meeting_summary.speech.source='agent_recording';
  const {witnessNativeAudio}=await import('../native-audio-original.mjs');
  await assert.rejects(witnessNativeAudio(scope,principal,{audio_resource:'speech',seconds:2},{
    authorize:async()=>{},readLease:async()=>({generation:1}),checkDevice:async()=>{},recordingSource:()=>({}),
    sealProof:async()=>assert.fail('不得签章'),verifyProof:async()=>{},
    extract:async()=>assert.fail('不得读取未核实的媒体'),
    witness:async({media,onReady})=>{onReady();writeFileSync(media,'modified',{mode:0o600});return {sha256:hash('original')};}
  }),/ASR_WITNESS_MISMATCH/);
});
