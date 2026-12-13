import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {runBusinessRequest} from '../native-business-dispatch.mjs';

const principal={task_id:'task',run_id:'run',machine_id:'machine',tenant_id:'tenant'};
test('旧的媒体操作不能通过业务写入入口执行',async()=>{
  const forbidden=()=>assert.fail('服务仍在执行录制或转写');
  for(const operation of ['capture_audio_original','witness_audio_original','asr']){
    await assert.rejects(runBusinessRequest({principal,request:{operation,input:{}}},{
      live:async()=>{},readScope:async()=>({deadline:Date.now()+30000}),
      transcribeAudio:forbidden,recordAudio:forbidden,witnessAudio:forbidden,
    }),/LEGACY_OPERATION/);
  }
});
test('控制器不再提供录制器、转写执行器或对象存储中转',()=>{
  for(const file of ['native-asr.mjs','native-audio-original.mjs','native-media-witness.mjs',
    'official-recording-producer.mjs','registered-activity/asr-source.mjs',
    'asr-private-cos.mjs','asr-cos-http.mjs']){
    assert.equal(existsSync(new URL('../'+file,import.meta.url)),false,file);
  }
  for(const file of ['leadgen-agent-tools.mjs','official-cli-closure.mjs','registered-phone-tools.mjs','standalone-collection-tools.mjs','leadgen-handlers.mjs']){
    const content=readFileSync(new URL('../'+file,import.meta.url),'utf8');
    assert.equal(/record-bound-start|record-start|transcribe-qwen-audio/.test(content),false,file);
  }
});

test('Agent 模式不能借旧队列 RPC 触发音频判定',async()=>{
  const {createRpc,RPC_FILES}=await import('../leadgen-client.mjs');
  const frozen={execution_mode:'agent',deployment:{source_commit:'a'.repeat(40)},
    files:Object.fromEntries(RPC_FILES.map(file=>['runtime/'+file,'b'.repeat(64)]))};
  const invoke=createRpc({frozen,execute:()=>assert.fail('不应发起远端请求')});
  await assert.rejects(invoke({kind:'qualify'}),/RPC_AGENT_MEDIA_UNAVAILABLE/);
});

test('发布清单与 RPC 同步移除已下线模块',async()=>{
  const {RPC_FILES}=await import('../leadgen-client.mjs');
  const source=readFileSync(new URL('../deploy.sh',import.meta.url),'utf8');
  const deployed=source.match(/^RPC_FILES=\(([^)]*)\)/m)[1].trim().split(/\s+/);
  assert.deepEqual(new Set(deployed),new Set(RPC_FILES));
  assert.equal(/asr-(?:cos-|private-cos)|official-recording-producer\.mjs/.test(source),false);
});
