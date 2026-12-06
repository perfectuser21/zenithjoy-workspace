import assert from 'node:assert/strict';
import test from 'node:test';
import {createScoring} from '../registered-activity/scoring-tools.mjs';
import {createVideoRows} from '../registered-activity/video-row-tools.mjs';
import {createCompanyTools,readFact} from '../registered-activity/company-tools.mjs';

const id='4cdd9cbc-6ff1-4014-88d4-23ffeb8881f2', other='717a0877-60ef-4327-a494-88fc68fc3376';
const video='701234567890123456', line='yuesheng';
const company={company_id:id,tenant_id:other,version:3,policy_id:'policy',runtime_config:{routing:{line_key:line}}};
const binding={task_id:other,run_id:id,deadline_ms:Date.now()+60000,cleanup_deadline_ms:Date.now()+90000,
 resource:{context:{line,company_id:id,tenant_id:other,verification:{policy_version:3,policy_id:'policy'},source_commit:'a'.repeat(40)},
 producers:{origin:{run_tag:'previous',run_id:other}}},business:{scope:{video_ids:[video],upstream:{[video]:{run:'previous'}}},producer_key:'origin'}};
const input={binding,identity:{task_id:other,run_id:id,action_id:'act',attempt:1},actionName:'observe',activityKey:'dedup'};
function deps(overrides={}){
 const db={query:async()=>({rows:[{db:'zenithjoy',...company}]}),end:async()=>{}};
 return {loadPool:async()=>db, ...overrides};
}
test('Agent 不能另选公司、原单、数据行、任意 SQL 或执行动作',async()=>{
 const call=createCompanyTools(deps());
 for(const [kind,args] of [['score_input',['{"ids":[]}']],['order_read',['{"record_id":"recAAAAAAA"}']],['video_release',['{"video_id":"outside"}']],['pg.rows',[]],['sql',[]]]){
  await assert.rejects(call({...input,kind,args}));
 }
 await assert.rejects(call({...input,kind:'company_snapshot',args:[],identity:{...input.identity,run_id:other}}));
 await assert.rejects(call({...input,kind:'company_snapshot',args:[],binding:{...binding,deadline_ms:0}}));
});
test('评分仅提交本次冻结的评论及Agent身份，不能由请求替换',async()=>{
 let captured;
 const call=createScoring(deps({queue:async(...args)=>{captured=args;return {scored:1};}}));
 const scoring={...input,activityKey:'scoring',binding:{...binding,business:{scope:{input_mode:'committed_partial_ids',comment_ids:[other],sources:{[other]:'source'}}}}};
 const score={grade:'A',policy_evidence:{reason:'test'}};
 await call({...scoring,kind:'score_submit',args:[JSON.stringify({input_sha256:'a'.repeat(64),score})]});
 assert.deepEqual(captured[1].ids,[other]);
 assert.equal(captured[1].run,id);
 assert.equal(captured[2].agentScoreIdentity.action_id,'act');
 assert.deepEqual(captured[1].score,score);
});
test('排队与释放验证生产来源和当前所有者',async()=>{
 let called=0;
 const call=createVideoRows(deps({queue:async()=>{called++;return {};}}));
 await assert.rejects(call({...input,kind:'video_claim',args:[],binding:{...binding,business:{...binding.business,producer_key:'unknown'}}}));
 assert.equal(called,0);
});
test('验收不提供写入口', async()=>{
 const result=await readFact({...input,kind:'score_submit',args:{}});
 assert.equal(result.status,'unavailable');
});
test('新授权按能力绑定；旧调用方仍需原有评分活动身份',async()=>{
 const {isAgentScoreIdentity}=await import('../leadgen-score-context.js');
 const classic={task_id:other,run_id:id,action_id:'act',activity_key:'customer_review',attempt:1,tool_action:'submit'};
 assert.equal(isAgentScoreIdentity(classic),false);
 const registered={...classic,capability:'score_submit'};
 assert.equal(isAgentScoreIdentity(registered),false);
 assert.equal(isAgentScoreIdentity(registered,'score_submit'),true);
 assert.equal(isAgentScoreIdentity(registered,'score_input'),false);
});
