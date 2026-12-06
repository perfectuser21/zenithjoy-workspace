import {exact,need,scoreScope} from './business-scope.mjs';
import {createDataProvider,withFactPool} from './data-provider.mjs';
import {openOrders} from './order-record-access.mjs';
import bridge from '../lead-record-outbox.js';
import {scoringData} from './scoring-data.mjs';

async function execute({binding,identity,kind,input,c,activityKey,actionName,pool},deps){
  if(kind!=='score_submit')exact(input,[]);
  const scope=scoreScope(binding),run=binding.run_id;
  const queueInput={line:c.line,run,source_run:null,limit:1};
  const options={sourceCommit:c.source_commit,execution:{task_id:binding.task_id,run_id:run,run,line:c.line,profile:c.profile}};
  if(kind==='lead_mark')return await deps.queue(pool,{...queueInput,op:'mark_leads',...scope},options);
  if(kind==='lead_dispatch'){
    // dispatchOutbox 实现自己的原单锁及 attempted 标记，限制为本 run 的一条记录。
    const own=await pool.query('SELECT comment_id FROM zenithjoy.leadgen_bridge_outbox WHERE line_key=$1 AND run_tag=$2 AND comment_id=$3',
      [c.line,run,scope.ids[0]]);
    need(own.rows.length===1,'OUTBOX_SCOPE');
    const client=await deps.openOrders(c,binding.deadline_ms);
    return await deps.queue(pool,{...queueInput,op:'bridge_outreach',comment_ids:scope.ids,
      remaining_ms:binding.deadline_ms-Date.now()},{...options,client,boundScore:{...queueInput,...scope}});
  }
  if(kind==='score_submit')exact(input,['input_sha256','score']);
  options.execution.registered_capability=kind;
  options.agentScoreIdentity={capability:kind,task_id:identity.task_id,run_id:identity.run_id,action_id:identity.action_id,
    attempt:identity.attempt,activity_key:activityKey,tool_action:actionName};
  return await deps.queue(pool,{...queueInput,op:kind,...scope,...input},options);
}
export const createScoring=deps=>createDataProvider(['score_input','score_submit','lead_mark','lead_dispatch'],execute,{queue:scoringData,openOrders,...deps});
export const invokeCapability=createScoring();

export const readFact=request=>withFactPool(request,'dispatch.receipt',async pool=>{
  exact(request.args,[]);
  const {binding}=request,c=binding.resource.context,{ids}=scoreScope(binding);
  const {rows}=await pool.query('SELECT * FROM zenithjoy.leadgen_bridge_outbox WHERE line_key=$1 AND run_tag=$2 AND comment_id=$3',
    [c.line,binding.run_id,ids[0]]);
  need(rows.length<=1,'DISPATCH_AMBIGUOUS');
  const records=[];
  for(const row of rows){
    need(row.payload?.qualification?.company_id===c.company_id && row.payload?.qualification?.tenant_id===c.tenant_id
      && bridge.digest(row.payload)===row.payload_sha256,'DISPATCH_COMPANY');
    if(row.state==='confirmed'){
      need(/^rec[A-Za-z0-9]{6,40}$/.test(row.feishu_record_id??''),'DISPATCH_ORDER');
      const api=await openOrders(c,binding.cleanup_deadline_ms);
      const record=await api.get(row.feishu_record_id);
      need(record?.record_id===row.feishu_record_id && bridge.fieldsMatch(row,record),'DISPATCH_READBACK');
      records.push(record);
    }
  }
  return {status:'available',source:'postgres:outbox/feishu:record',facts:{rows,records}};
});
