import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {join} from 'node:path';
import {realpathSync,writeFileSync} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {isolatedScoring} from './fixtures/native-scoring-business-pg.mjs';
import {runBusinessRequest} from '../native-business-dispatch.mjs';
import {readNativeBusinessScope} from '../native-business-router.mjs';
import {performScoring,readScoring} from '../native-scoring-business.mjs';
import {verifyWorkflowDelivery} from '../registered-activity/business-readback-verifier.mjs';

const sha=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const {Pool}=createRequire(import.meta.url)('pg');

test('103 的 completed 需真实原单、独立 PG 回读和受信宿主的同运行摘要',async t=>{
  const {pool,id,dir,frozen,context,principal}=await isolatedScoring(t);
  const workflow='douyin_comment_scoring',original={binding_key:'sample',business:frozen.business};
  const identity={task_id:principal.task_id,run_id:principal.run_id};
  const meta={...identity,deadline_ms:frozen.deadline,cleanup_deadline_ms:frozen.deadline+5000,input:{...original,run_tag:principal.run_id}};
  const task={id:principal.task_id,status:'in_progress',claimed_by:'foundation:'+principal.machine_id,
    payload:{workflow_key:workflow,workflow_input:original,source:'notion_foundation',requires_native_agent:true,
      tenant_id:principal.tenant_id,foundation_request:{machine_id:principal.machine_id}},
    result:{foundation_runner:{...meta,machine_id:principal.machine_id,execution_mode:'native-parent',run:{...meta,contract:{workflow}}}}};
  const brain=createServer((request,response)=>{
    if(request.method!=='GET'||request.url!=='/api/brain/tasks/'+task.id) return response.writeHead(404).end();
    response.end(JSON.stringify(task));
  });
  brain.listen(0,'127.0.0.1');
  await once(brain,'listening');
  t.after(()=>new Promise(resolve=>brain.close(resolve)));
  const config={machine_id:principal.machine_id,bindings:{sample:{allowed_workflows:['103'],context}}};
  const file=join(realpathSync(dir),'resource.json');
  writeFileSync(file,JSON.stringify(config),{mode:0o600});
  const env={BRAIN_URL:'http://127.0.0.1:'+brain.address().port,LEADGEN_HOST_CONFIG:file,LEADGEN_HOST_CONFIG_SHA256:sha(config)};
  const deps={handlers:new Map([[workflow,{perform:performScoring,read:readScoring}]]),
    readScope:owner=>readNativeBusinessScope(owner,env),connect:async()=>new Pool(pool.options),live:async()=>{}};
  const perform=(operation,input={})=>runBusinessRequest({principal,request:{operation,input}},deps);
  const read=(owner=principal)=>runBusinessRequest({principal:owner},{...deps,readOnly:true});
  const result={...identity,status:'completed'};
  assert.deepEqual(verifyWorkflowDelivery({run:identity,result}),{verified:false});
  await assert.rejects(runBusinessRequest({principal,businessReadback:{verified:true}},{...deps,readOnly:true}),/INPUT_FIELDS/);
  await assert.rejects(read());
  const input=await perform('score_input');
  const score={grade:'不相关',policy_evidence:{audience_id:null,matched_rule:null,comment_signal:'报名',video_signal:null,exclusion_rule:'跑题',reason:'测试判排除'}};
  await perform('score_submit',{input_sha256:input.input_sha256,score});
  await assert.rejects(read(),/MARK_INCOMPLETE/);
  await perform('mark_leads');
  const facts=await readScoring(pool,context,frozen,principal);
  assert.equal(facts.comment_id,id);
  const receipt=await read();
  assert.deepEqual(receipt,{...identity,verified:true,evidence:[{ref:'business-readback:sha256:'+sha(facts)}]});
  assert.deepEqual(verifyWorkflowDelivery({run:identity,result,businessReadback:receipt}),{verified:true,evidence:receipt.evidence});
  await assert.rejects(read({...principal,run_id:randomUUID()}),/TASK_BINDING/);
  assert.deepEqual(verifyWorkflowDelivery({run:identity,result:{...result,run_id:randomUUID()},businessReadback:receipt}),{verified:false});
  await pool.query("UPDATE zenithjoy.leadgen_comments SET judgment_config=null WHERE id=$1",[id]);
  await assert.rejects(read(),/SCORING_RECEIPT/);
});
