import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {capturePhoneArtifact,digest,recordPhoneEvent} from '../registered-phone-evidence.mjs';
import {createAsrTools,readTranscription} from '../registered-activity/asr-tools.mjs';

function fixture(t,seconds=1){
  const base=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'registered-asr-')));
  const previous=process.env.HOME;process.env.HOME=base;
  t.after(()=>{process.env.HOME=previous;fs.rmSync(base,{recursive:true,force:true});});
  const binding={task_id:randomUUID(),run_id:randomUUID(),deadline_ms:Date.now()+90000,
    resource:{context:{profile:'fixture',serial:'fixture-phone',actor:'fixture-owner'}},
    business:{scope:{video_ids:['7700000000000000001']}}};
  const request={binding,kind:'asr_transcribe',activityKey:'qualification',actionName:'transcribe-one',
    args:[JSON.stringify({audio_action:'audio-one'})],identity:{task_id:binding.task_id,run_id:binding.run_id}};
  const bytes=Buffer.alloc(44+seconds*32000);bytes.write('RIFF');bytes.writeUInt32LE(bytes.length-8,4);bytes.write('WAVEfmt ',8);
  bytes.writeUInt32LE(16,16);bytes.writeUInt16LE(1,20);bytes.writeUInt16LE(1,22);bytes.writeUInt32LE(16000,24);
  bytes.writeUInt32LE(32000,28);bytes.writeUInt16LE(2,32);bytes.writeUInt16LE(16,34);bytes.write('data',36);bytes.writeUInt32LE(bytes.length-44,40);bytes.writeInt16LE(321,44);
  fs.writeFileSync(path.join(base,'capture.wav'),bytes,{mode:0o600});
  const save=(action='audio-one',recordEvent=true)=>{
    const artifact=capturePhoneArtifact({binding,activityKey:request.activityKey,actionName:action,format:'wav',file:path.join(base,'capture.wav'),cwd:base});
    if(recordEvent)recordPhoneEvent({binding,activityKey:request.activityKey,actionName:action,kind:'phone_record_audio',args:['fixture-clip'],stage:'completed',artifact});
  };
  let calls=0;
  const transcribe=async({audioFile,scope,recordProvider})=>{
    calls++;assert.equal(digest(fs.readFileSync(audioFile)),scope.audio_sha256);
    const text='实录回放',body={output:{text}},raw=Buffer.from(JSON.stringify(body));
    recordProvider({http_status:200,body,raw_sha256:digest(raw),raw_bytes:raw.length,request_id:'fixture-asr'});
    return text;
  };
  return {binding,request,save,transcribe,calls:()=>calls};
}
test('已授权本轮录音的 ASR 文本和供应商原件各自持久化，同请求读回不再转写',async t=>{
  const f=fixture(t);f.save();const tools=createAsrTools({transcribe:f.transcribe});
  const result=await tools.invokeCapability(f.request);
  assert.equal(result.text,'实录回放');assert.equal(result.duration_seconds,1);assert.equal(f.calls(),1);
  assert.deepEqual(readTranscription(f.request),result);assert.deepEqual(await tools.invokeCapability(f.request),result);
  assert.equal(f.calls(),1);
  const alias=await tools.invokeCapability({...f.request,actionName:'retry-one'});
  assert.equal(alias.provider_receipt_sha256,result.provider_receipt_sha256);assert.equal(f.calls(),1);
  const facts=await tools.readFact({...f.request,kind:'asr.receipt',args:{action_name:f.request.actionName}});
  assert.equal(facts.status,'available');assert.deepEqual(facts.facts,result);
});
test('跨 run、跨 Activity、缺失手机完成回执、提交文本或路径均在调用供应商前停止',async t=>{
  const f=fixture(t);f.save();f.save('incomplete',false);const tools=createAsrTools({transcribe:f.transcribe});
  const foreign={...f.binding,run_id:randomUUID()};
  const foreignTask={...f.binding,task_id:randomUUID()};
  const change=input=>({...f.request,args:[JSON.stringify(input)]});
  for(const request of [{...f.request,identity:{...f.request.identity,run_id:randomUUID()}},
    {...f.request,binding:foreign,identity:{task_id:foreign.task_id,run_id:foreign.run_id}},
    {...f.request,binding:foreignTask,identity:{task_id:foreignTask.task_id,run_id:foreignTask.run_id}},
    {...f.request,activityKey:'other'},change({audio_action:'incomplete'}),change({audio_action:'../capture.wav'}),
    change({audio_action:'audio-one',transcript:'fake'}),change({audio_action:'audio-one',url:'https://example.org'})]){
    await assert.rejects(tools.invokeCapability(request));
  }
  assert.equal(f.calls(),0);
});
test('供应商未返回成功原件时不能产生转写结果，动作名不能改绑别的录音',async t=>{
  const f=fixture(t);f.save();f.save('another');
  await assert.rejects(createAsrTools({transcribe:async()=>'未经供应商确认'}).invokeCapability(f.request));
  assert.throws(()=>readTranscription(f.request));
  const tools=createAsrTools({transcribe:f.transcribe});
  await assert.rejects(tools.invokeCapability({...f.request,args:[JSON.stringify({audio_action:'another'})]}));
});
test('冻结归档独立解包并使用官方 SDK 签署离线请求，校验后移除',async t=>{
  const {withAsrRuntime}=await import('../registered-activity/asr-source.mjs');
  const directory=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'registered-asr-source-')));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  await withAsrRuntime(directory,async({protocol,cos,asr})=>{
    assert.equal(typeof asr.transcribeAudio,'function');
    assert.equal(protocol.parseCompatibleTranscript({output:{text:'测试'}}),'测试');
    assert.equal(cos.PRIVATE_COS_CONFIG.acl,'private');
    const [folder]=fs.readdirSync(directory);
    const {officialSign}=await import(new URL('file://'+path.join(directory,folder,'asr-cos-http.mjs')));
    assert.match(officialSign({SecretId:'fixture-id',SecretKey:'fixture-secret',Method:'GET',Pathname:'/test',
      KeyTime:'1800000000;1800000180'}),/q-sign-algorithm=sha1/);
  });
  assert.deepEqual(fs.readdirSync(directory),[]);
});

function completedRecording(f,videoId) {
  const source={binding:f.binding,activityKey:f.request.activityKey,stage:'completed'};
  recordPhoneEvent({...source,kind:'phone_record_start',actionName:'fixture-clip',args:['300',videoId]});
  recordPhoneEvent({...source,kind:'phone_record_stop',actionName:'fixture-stop',args:['fixture-clip']});
}
test('授权 300 秒音频可转写；同源可读回、不同音频及并发请求不能触发第二次供应商调用',async t=>{
  const f=fixture(t,300),id=f.binding.business.scope.video_ids[0];
  f.binding.business.scope.qualification_input={video_id:id,coverage:{kind:'full_video',capture_max_seconds:300,
    max_capture_sessions:1,max_asr_calls:1,max_judge_primary_calls:1,asr_max_request_seconds:300}};
  completedRecording(f,id);f.save();f.save('another');
  const tools=createAsrTools({transcribe:async request=>{await new Promise(resolve=>setImmediate(resolve));return f.transcribe(request);}});
  const results=await Promise.allSettled([tools.invokeCapability(f.request),tools.invokeCapability({...f.request,actionName:'concurrent'})]);
  assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
  assert.equal((await tools.invokeCapability(f.request)).duration_seconds,300);
  await assert.rejects(tools.invokeCapability({...f.request,actionName:'new-wav',args:['{"audio_action":"another"}']}));
  assert.equal(f.calls(),1);
});
test('超本单120秒上限必须在发送供应商前失败',async t=>{
  const f=fixture(t,121),id=f.binding.business.scope.video_ids[0];
  f.binding.business.scope.qualification_input={video_id:id,coverage:{kind:'full_video',capture_max_seconds:120,
    max_capture_sessions:1,max_asr_calls:1,max_judge_primary_calls:1,asr_max_request_seconds:300}};
  completedRecording(f,id);f.save();await assert.rejects(createAsrTools({transcribe:f.transcribe}).invokeCapability(f.request));assert.equal(f.calls(),0);
});

test('资格 ASR 不接另一视频的录音；供应商结果未知时拒绝再次发送',async t=>{
  const f=fixture(t),id=f.binding.business.scope.video_ids[0];
  f.binding.business.scope.qualification_input={video_id:id,coverage:{kind:'full_video',capture_max_seconds:300,
    max_capture_sessions:1,max_asr_calls:1,max_judge_primary_calls:1}};
  completedRecording(f,id);f.save();
  const tools=createAsrTools({transcribe:async()=>{throw Error('provider-timeout');}});
  f.binding.business.scope.video_ids=['7700000000000000002'];f.binding.business.scope.qualification_input.video_id=f.binding.business.scope.video_ids[0];
  await assert.rejects(tools.invokeCapability(f.request),/RECORDING_TARGET/);
  f.binding.business.scope.video_ids=[id];f.binding.business.scope.qualification_input.video_id=id;
  await assert.rejects(tools.invokeCapability(f.request),/provider-timeout/);
  await assert.rejects(tools.invokeCapability(f.request),/ATTEMPT_ALREADY_RESERVED/);
});
