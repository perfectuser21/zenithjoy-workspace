import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {capturePhoneArtifact, recordPhoneEvent} from '../registered-phone-evidence.mjs';
import test from 'node:test';
import {runBusinessRequest} from '../native-business-dispatch.mjs';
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
