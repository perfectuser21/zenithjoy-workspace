import test from 'node:test';
import assert from 'node:assert/strict';
import {workflowRunMaxSeconds} from '../runtime-definition.mjs';

test('通用预算读取默认值并优先采用任务显式预算',()=>{
 assert.equal(workflowRunMaxSeconds({WF_BRAIN_WORKFLOW:'douyin_video_discovery'}),2400);
 for(const workflow of ['douyin_video_processing','douyin_comment_scoring','douyin_lead_outreach','other']){
  assert.equal(workflowRunMaxSeconds({WF_BRAIN_WORKFLOW:workflow}),1800);
  assert.equal(workflowRunMaxSeconds({WF_BRAIN_WORKFLOW:workflow,WF_RUN_MAX_SECONDS:'900'}),900);
 }
 assert.equal(workflowRunMaxSeconds({WF_BRAIN_WORKFLOW:'douyin_video_discovery',WF_RUN_MAX_SECONDS:'1800'}),1800);
});

test('通用预算拒绝零值、非正整数和不安全整数',()=>{
 for(const value of ['', '0', '-1', '1.5', 'abc', '01', '9007199254740992', 1800, null, undefined]){
  assert.throws(()=>workflowRunMaxSeconds({WF_BRAIN_WORKFLOW:'douyin_video_discovery',WF_RUN_MAX_SECONDS:value}),/AGENT_INPUT_INTEGER_INVALID/);
 }
});
