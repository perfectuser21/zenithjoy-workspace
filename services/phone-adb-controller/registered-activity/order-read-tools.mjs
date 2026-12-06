import {readLeadResult} from '../activity-104-state.mjs';
import fields from '../next-outreach-lib.js';
import {exact,need,uuid} from './business-scope.mjs';
import {openOrders} from './order-record-access.mjs';
import {createDataProvider,withFactPool} from './data-provider.mjs';
export async function readOriginalOrder({pool,binding,openOrders:makeClient=openOrders}) {
  const c=binding.resource.context,s=binding.business?.scope;
  need(/^rec[A-Za-z0-9]{6,40}$/.test(s?.record_id??'') && uuid.test(s.comment_id) && uuid.test(s.lead_id),'ORDER_SCOPE');
  const task={task_id:binding.task_id,run_id:binding.run_id,run_tag:binding.run_id};
  const {lead,source}=await readLeadResult({pool,context:{...c,sender_id:c.sender_id??c.account,
    tasks:{'104':task},verification:{...c.verification,'104':s}},scope:s});
  const client=await makeClient(c,binding.cleanup_deadline_ms);
  const record=await client.get(s.record_id);
  need(record?.record_id===source.record_id && fields.txt(record.fields?.['抖音号'])===s.target_douyin_id
    && fields.txt(record.fields?.['主页链接'])===s.profile_url
    && fields.txt(record.fields?.['合规核验状态'])==='[103 bridge:'+source.outbox_id+':'+source.payload_sha256+']','ORIGINAL_ORDER_CHANGED');
  return {record,lead,source};
}

export const invokeCapability=createDataProvider(['order_read'],({pool,binding,input})=>{
  exact(input,[]);return readOriginalOrder({pool,binding});
});
export const readFact=request=>withFactPool(request,'order.read',async pool=>{
  exact(request.args,[]);const facts=await readOriginalOrder({pool,binding:request.binding});
  return {status:'available',source:'feishu:record:'+facts.source.record_id,facts};
});
