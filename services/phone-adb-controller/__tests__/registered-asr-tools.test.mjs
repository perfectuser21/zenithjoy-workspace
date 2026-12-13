import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {capturePhoneArtifact,digest,recordPhoneEvent,runRoot} from '../registered-phone-evidence.mjs';
import {readFact,readTranscription} from '../registered-activity/asr-tools.mjs';

function fixture(t,seconds=1){
  const base=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'registered-asr-')));
  const previous=process.env.HOME;process.env.HOME=base;
  t.after(()=>{process.env.HOME=previous;fs.rmSync(base,{recursive:true,force:true});});
  const binding={task_id:randomUUID(),run_id:randomUUID(),deadline_ms:Date.now()+90000,
    resource:{context:{profile:'fixture',serial:'fixture-phone',actor:'fixture-owner'}},
    business:{scope:{video_ids:['7700000000000000001']}}};
  const request={binding,kind:'asr.receipt',activityKey:'qualification',actionName:'transcribe-one',
    args:{action_name:'transcribe-one'},identity:{task_id:binding.task_id,run_id:binding.run_id}};
  const bytes=Buffer.alloc(44+seconds*32000);bytes.write('RIFF');bytes.writeUInt32LE(bytes.length-8,4);bytes.write('WAVEfmt ',8);
  bytes.writeUInt32LE(16,16);bytes.writeUInt16LE(1,20);bytes.writeUInt16LE(1,22);bytes.writeUInt32LE(16000,24);
  bytes.writeUInt32LE(32000,28);bytes.writeUInt16LE(2,32);bytes.writeUInt16LE(16,34);bytes.write('data',36);bytes.writeUInt32LE(bytes.length-44,40);bytes.writeInt16LE(321,44);
  fs.writeFileSync(path.join(base,'capture.wav'),bytes,{mode:0o600});
  const save=(action='audio-one',recordEvent=true)=>{
    const artifact=capturePhoneArtifact({binding,activityKey:request.activityKey,actionName:action,format:'wav',file:path.join(base,'capture.wav'),cwd:base});
    if(recordEvent)recordPhoneEvent({binding,activityKey:request.activityKey,actionName:action,kind:'phone_record_audio',args:['fixture-clip'],stage:'completed',artifact});
  };
  save();
  const root=path.join(runRoot(binding),request.activityKey,'.asr');
  const folder=path.join(root,'audio-'+digest('audio-one'));
  fs.mkdirSync(folder,{recursive:true,mode:0o700});
  const write=(file,data)=>fs.writeFileSync(file,JSON.stringify(data),{mode:0o600});
  write(path.join(root,request.actionName+'.json'),{audio_action:'audio-one'});
  const body={output:{text:'测试原文'}},raw=Buffer.from(JSON.stringify(body));
  const provider={http_status:200,body,raw_sha256:digest(raw),raw_bytes:raw.length,request_id:'test'};
  write(path.join(folder,'provider.json'),provider);
  const result={...request.identity,activity_key:request.activityKey,profile:'fixture',serial:'fixture-phone',
    audio_action:'audio-one',audio_sha256:digest(bytes),duration_seconds:seconds,text:'测试原文',
    provider_sha256:digest(raw),provider_bytes:raw.length,request_id:'test',provider_receipt_sha256:digest(JSON.stringify(provider))};
  write(path.join(folder,'result.json'),result);
  return {request,folder,provider,write};
}

test('历史转写只读，拒绝跨任务、缺失原件及供应商回执篡改',async t=>{
  const {request,folder,provider,write}=fixture(t);
  assert.equal(readTranscription(request).text,'测试原文');
  assert.equal((await readFact(request)).status,'available');
  assert.equal((await readFact({...request,identity:{...request.identity,task_id:randomUUID()}})).status,'unavailable');
  write(path.join(folder,'provider.json'),{...provider,body:{output:{text:'被替换'}}});
  assert.throws(()=>readTranscription(request),/RECEIPT_DRIFT/);
  fs.unlinkSync(path.join(folder,'provider.json'));
  assert.equal((await readFact(request)).status,'unavailable');
});
