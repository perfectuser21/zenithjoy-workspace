import {inspectAuthorizationIntent} from './leadgen-authorization-intent.mjs';
import {originalApprovalScope} from './registered-activity/outreach-approval-scope.mjs';
import {readLocalFile} from './registered-phone-evidence.mjs';
import {readRisk} from './registered-activity/outreach-preflight-facts.mjs';
import settings from './dm-rate-ramp-lib.js';
import {createHash} from 'node:crypto';
import fields from './next-outreach-lib.js';
import {activeScope,exact,need} from './registered-activity/business-scope.mjs';
import {readOriginalOrder} from './registered-activity/order-read-tools.mjs';
import {createOrderActions} from './registered-activity/managed-order-tools.mjs';
import {createOutreachActionPort} from './native-outreach-action-port.mjs';
import {syncLeadResult} from './activity-104-state.mjs';
import {inOrderLock} from './registered-activity/managed-order-authority.mjs';

const orderOps=new Map([
  ['claim_outreach_order','order_claim'],['prepare_outreach_order','order_prepare'],
  ['release_outreach_order','order_release'],['writeback_outreach_order','order_writeback']
]);
export const outreachOperations=Object.freeze(['inspect_outreach_order','inspect_outreach_preflight','observe_outreach_evidence',...orderOps.keys(),'submit_outreach_action']);
const evidenceRoles=['sender','baseline','draft','recipient','returned'];
const digest=x=>createHash('sha256').update(x).digest('hex');
function bind(context,frozen,principal) {
  need(frozen.workflow==='douyin_lead_outreach' && context===frozen.resource?.context &&
    context.tenant_id===principal.tenant_id && frozen.business?.scope,'OUTREACH_SCOPE');
  const binding={...principal,workflow:frozen.workflow,resource_scope:'104',resource:frozen.resource,
    business:{scope:frozen.business.scope},requested_observation_mode:frozen.business.observation_mode,deadline_ms:frozen.deadline,cleanup_deadline_ms:frozen.cleanup_deadline_ms??frozen.deadline};
  activeScope({binding,identity:principal},true);
  return binding;
}
function selected(input) {
  exact(input,['evidence','send_bounds']);exact(input.evidence,evidenceRoles);
  const refs=evidenceRoles.map(role=>input.evidence[role]);
  need(new Set(refs).size===refs.length && refs.every(ref=>typeof ref==='string' && /^[a-z0-9_-][a-z0-9._-]{0,127}$/i.test(ref)),'OUTREACH_EVIDENCE');
  const bounds=typeof input.send_bounds==='string' && /^\[(\d{1,5}),(\d{1,5})\]\[(\d{1,5}),(\d{1,5})\]$/.exec(input.send_bounds);
  need(bounds && +bounds[1]<+bounds[3] && +bounds[2]<+bounds[4],'OUTREACH_SELECTION');
}
async function actionReady(port,binding) {
  need(port && ['ready','submit','read'].every(key=>typeof port[key]==='function'),'NATIVE_ACTION_UNAVAILABLE');
  need(await port.ready(binding)===true,'NATIVE_ACTION_UNAVAILABLE');
}
function receipt(binding,proof) {
  const c=binding.resource.context,s=binding.business.scope;
  need(proof && proof.task_id===binding.task_id && proof.run_id===binding.run_id && proof.record_id===s.record_id &&
    proof.target_douyin_id===s.target_douyin_id && proof.sender_douyin_id===(c.sender_id??c.account) &&
    proof.message_sha256===binding.resource.authorization_message_sha256 && /^[a-f0-9]{64}$/.test(proof.message_sha256) &&
    proof.delivery_verified===false && ['sent','restricted','rate_limited'].includes(proof.status) &&
    ['before_sha256','after_sha256','risk_sha256','ledger_sha256'].every(key=>/^[a-f0-9]{64}$/.test(proof[key])),
    'OUTREACH_TERMINAL_EVIDENCE');
  return proof;
}
function frozenApproval(binding){
  const r=binding.resource;
  const proof=inspectAuthorizationIntent({intentAsset:r.authorization_intent,stateRoot:r.authorization_state_root,
    machineId:binding.machine_id,expectedScope:originalApprovalScope(binding)});
  const bytes=readLocalFile(r.authorization_intent.path,65536);
  need(digest(bytes)===proof.intent_sha256,'APPROVAL_CHANGED');
  return {...proof,message:JSON.parse(bytes).message};
}
async function preflight(binding,pool,port,deps){
  const c=binding.resource.context,s=binding.business.scope,missing=[];
  const get=async(key,read)=>{try{return await read();}catch{missing.push(key);return null;}};
  const {record,source,lead}=await (deps.original??readOriginalOrder)({binding,pool});
  const approval=await get('approval',()=>(deps.approval??frozenApproval)(binding));
  if(approval?.claimed)missing.push('approval_previously_bound');
  const window=await get('window',async()=>{
    const row=await (deps.settings??settings.readOutreachSettings)(pool,c.line,{companyId:c.company_id,tenantId:c.tenant_id});
    need(row?.company_id===c.company_id && row.tenant_id===c.tenant_id,'COMPANY_WINDOW');
    const time=/^(?:[01]\d|2[0-3]):[0-5]\d$/;
    need(time.test(row.start_local)&&time.test(row.end_local)&&typeof row.paused==='boolean','ORDER_WINDOW');
    let open=true;try{settings.assertOutreachWindow(row);}catch{open=false;}
    return {start_local:row.start_local,end_local:row.end_local,timezone:'Asia/Shanghai',open};
  });
  const risk=await get('risk',()=>(deps.risk??readRisk)(pool,binding));
  const available=await get('native_five_evidence',async()=>{await actionReady(port,binding);return true;});
  const pending=fields.txt(record.fields['状态'])==='待触达' && fields.txt(record.fields['发送状态'])==='未发送' &&
    lead.status==='待触达' && lead.send_status==='未发送' && lead.reached_at==null;
  return {record_id:s.record_id,comment_id:s.comment_id,lead_id:s.lead_id,sender:c.sender_id??c.account,recipient:s.target_douyin_id,
    profile_url:s.profile_url,source_102_run:s.source_102_run,source_103_run:s.source_103_run,
    source_sha256:source.payload_sha256,original_pending:pending,approval,window,risk:risk?.facts??null,
    native_action_available:available===true,device_lock_status:'required_before_claim',missing,
    ready:!missing.length && pending && window?.open===true && risk?.status==='available' && risk.facts?.ready===true};
}
export async function performOutreach(pool,context,frozen,principal,request,deps={}) {
  const binding=bind(context,frozen,principal);
  exact(request,['operation','input']);
  const {operation,input}=request;
  const actionPort=deps.actionPort??createOutreachActionPort({revalidate:deps.revalidate});
  need(outreachOperations.includes(operation),'OUTREACH_OPERATION');
  activeScope({binding,identity:principal},['release_outreach_order','writeback_outreach_order'].includes(operation));
  if(operation==='submit_outreach_action')selected(input);
  else if(operation==='observe_outreach_evidence'){exact(input,input.role==='returned'?['role','original','screenshot']:['role','original']);need(evidenceRoles.includes(input.role),'OUTREACH_EVIDENCE_ROLE');}
  else exact(input,[]);
  const revalidate=deps.revalidate;
  need(typeof revalidate==='function','OWNER_RECHECK_REQUIRED');
  await revalidate();
  if(operation==='inspect_outreach_preflight')return preflight(binding,pool,actionPort,deps);
  if(operation==='inspect_outreach_order'){
    const {record,lead,source}=await (deps.original??readOriginalOrder)({pool,binding});
    return {record_id:record.record_id,lead_id:lead.id,status:fields.txt(record.fields['状态']),
      send_status:fields.txt(record.fields['发送状态']),source_sha256:source.payload_sha256};
  }
  if(operation!=='release_outreach_order')await actionReady(actionPort,binding);
  if(['claim_outreach_order','prepare_outreach_order','submit_outreach_action'].includes(operation))await actionPort.owned(binding);
  const actions=createOrderActions({
    inLock:(b,fn,cleanup)=>(deps.inLock??inOrderLock)(b,async host=>{
      await revalidate();
      return fn({...host,api:{...host.api,get:id=>host.api.get(id),put:async(id,values)=>{
        await revalidate();return host.api.put(id,values);
      }},checkRisk:async auth=>{await host.checkRisk(auth);await revalidate();}});
    },cleanup),
    readEvidence:async b=>receipt(b,await actionPort.read(b)),syncLead:async args=>{await revalidate();return (deps.syncLead??syncLeadResult)(args);}
  });
  if(operation==='observe_outreach_evidence'){
    const order=await actions.readPreparedOrder(binding);
    return actionPort.observe({binding,order,role:input.role,original:input.original,screenshot:input.screenshot});
  }
  if(operation==='prepare_outreach_order'){
    const prepared=await actions.order('order_prepare',binding);
    const order=await actions.readPreparedOrder(binding);
    await actionPort.prepared(binding,order);
    return {...prepared,sender:order.sender_douyin_id,recipient:order.target_douyin_id,profile_url:order.profile_url,
      message:order.message,message_sha256:order.message_sha256};
  }
  if(operation!=='submit_outreach_action')return actions.order(orderOps.get(operation),binding);
  const order=await actions.readPreparedOrder(binding);
  // 只有宿主动作端可核验五份真实观察并调用 reserve；调用方没有独立领取发送额度的操作。
  let consumed=false;
  await actionPort.submit({binding,order,input,reserve:async()=>{
    await revalidate();
    const result=await actions.reserveSendOnce(binding,order.nonce);
    consumed=result.reserved===true;
    return result;
  }});
  need(consumed,'OUTREACH_RESERVATION_REQUIRED');
  const proof=receipt(binding,await actionPort.read(binding));
  need(proof.nonce===order.nonce,'OUTREACH_RESERVATION_MISMATCH');
  return {record_id:order.record_id,outcome:proof.status,ledger_sha256:proof.ledger_sha256,delivery_verified:false};
}

export async function readOutreach(pool,context,frozen,principal,deps={}) {
  const binding=bind(context,frozen,principal),s=binding.business.scope;
  const actionPort=deps.actionPort??createOutreachActionPort();
  const proof=receipt(binding,await actionPort.read(binding));
  const {record,lead,source}=await (deps.original??readOriginalOrder)({pool,binding});
  const val=k=>fields.txt(record.fields[k]);
  const sent=proof.status==='sent',status=sent?'已触达':'触达受阻',sendStatus=sent?'已发送':'发送失败';
  const at=sent?proof.sent_at_ms:proof.observed_at_ms;
  need(Number.isSafeInteger(at) && at>0 && at<=Date.now()+5000 &&
    record.record_id===s.record_id && source.record_id===s.record_id && lead.id===s.lead_id &&
    val('状态')===status && val('发送状态')===sendStatus && val('成功触达')===(sent?'待确认':'否') &&
    val('实际分发号')===context.profile+'('+proof.sender_douyin_id+')' && val('话术ID')==='task-'+principal.task_id &&
    val('话术版本')==='task-authorized' && digest(val('话术内容'))===proof.message_sha256 && Number(val('触达时间'))===at &&
    val('回复结果')==='[104 '+proof.status+':'+principal.run_id+':'+context.source_commit+'] '+proof.message_sha256+' 送达未证' &&
    lead.feishu_record_id===s.record_id && lead.status===status && lead.send_status===sendStatus &&
    lead.script_version==='task-authorized' && new Date(lead.reached_at).getTime()===at,'OUTREACH_ORIGINAL_RECEIPT');
  return {task_id:principal.task_id,run_id:principal.run_id,verified:true,record_id:s.record_id,lead_id:s.lead_id,
    source_sha256:source.payload_sha256,ledger_sha256:proof.ledger_sha256,outcome:proof.status,delivery_verified:false};
}
