// 原订单是发送预算的外部真身。预留、触机和写回是独立的原子动作。
import {publishTextApproval,consumeTextApproval} from '../registered-phone-evidence.mjs';
import {createHash} from 'node:crypto';
import {admitVisualClaim} from './managed-visual-ui.mjs';
import pending from '../next-outreach-lib.js';
import {syncLeadResult} from '../activity-104-state.mjs';
import {activeScope,exact,need} from './business-scope.mjs';
import {inOrderLock} from './managed-order-authority.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
const canonical=x=>JSON.stringify(x,(_key,v)=>v && Object.getPrototypeOf(v)===Object.prototype
  ?Object.fromEntries(Object.keys(v).sort().map(key=>[key,v[key]])):v);
const matches=(row,fields)=>Object.entries(fields).every(([k,v])=>pending.txt(row.fields?.[k])===String(v));
export const orderKinds=Object.freeze(['order_claim','order_prepare','order_writeback','order_release']);
export function createOrderActions({inLock=inOrderLock,readEvidence=async binding=>{
  const {readSendEvidence}=await import('./managed-send-evidence.mjs');return readSendEvidence({binding});
},syncLead=syncLeadResult}={}) {
  async function perform(kind,binding,expectedNonce,observation,activityKey) {
    if(kind==='order_claim'&&(binding.business.observation_mode==='vision_only'||observation!==undefined))await admitVisualClaim(binding,observation,activityKey);
    return inLock(binding,async host=>{
      const {record,lead}=await host.read(),auth=host.authorize(),c=binding.resource.context,s=binding.business.scope;
      const base={task_id:binding.task_id,run_id:binding.run_id,record_id:s.record_id,target_douyin_id:s.target_douyin_id,
        profile_url:s.profile_url,sender_douyin_id:c.sender_id??c.account,message:auth.message,message_sha256:auth.message_sha256,
        expires_at:auth.expires_at,nonce:auth.nonce};
      const marker=phase=>'[104 '+phase+':'+binding.run_id+':'+c.source_commit+']';
      const managed=phase=>marker(phase)+' [managed-v2]';
      const held={'状态':'触达中','话术ID':'task-'+binding.task_id,'话术版本':'task-authorized',
        '话术内容':auth.message,'实际分发号':c.profile+'('+base.sender_douyin_id+')'};
      const claim={...held,'回复结果':managed('claim')},prepared={...held,'回复结果':managed('prepared')};
      const consumed={...held,'回复结果':managed('prepared')+' consumed '+auth.nonce};
      const protectedLead=lead.status==='待触达' && lead.send_status==='未发送' && lead.reached_at==null;
      const put=async changes=>{
        host.checkTime?.();
        await host.api.put(s.record_id,changes);
        const row=await host.api.get(s.record_id);
        need(row?.record_id===s.record_id && matches(row,changes),'ORDER_PUT_UNCONFIRMED');
        return row;
      };
      if(kind==='order_claim'){
        need(protectedLead && !host.hasAttempt(auth),'CLAIM_PROTECTED');
        if(matches(record,claim))return {claimed:true,record_id:s.record_id};
        need(matches(record,{'状态':'待触达','发送状态':'未发送'}) && pending.classifyPending(record.fields)==='ok'
          && !pending.txt(record.fields['回复结果']).startsWith('[104 prepared:'),'ORDER_NOT_PENDING');
        await host.checkRisk(auth);
        await put(claim);
        return {claimed:true,record_id:s.record_id};
      }
      if(kind==='order_release'){
        need(!host.hasAttempt(auth) && protectedLead,'RELEASE_PROTECTED');
        if(matches(record,{'状态':'待触达','回复结果':'[104 released:'+binding.run_id+']'}))return {released:true};
        need(matches(record,claim),'RELEASE_PROTECTED');
        await put({'状态':'待触达','回复结果':'[104 released:'+binding.run_id+']'});
        return {released:true};
      }
      if(kind==='order_prepare'){
        need(protectedLead && !host.hasAttempt(auth),'PREPARE_PROTECTED');
        if(!matches(record,prepared)){
          need(matches(record,claim),'CLAIM_REQUIRED');
          await host.checkRisk(auth);await put(prepared);
        }
        if(binding.registered_binding_sha256)publishTextApproval(binding,{sha256:auth.message_sha256,expires_at:auth.expires_at});
        return {prepared:true,record_id:s.record_id};
      }
      if(kind==='read_prepared'||kind==='reserve'){
        need(protectedLead && matches(record,prepared) && !host.hasAttempt(auth),'SEND_PROTECTED');
        need(auth.expires_at>Date.now(),'APPROVAL_EXPIRED');
        if(kind==='read_prepared')return base;
        need(expectedNonce===auth.nonce,'RESERVATION_MISMATCH');
        await host.checkRisk(auth);
        host.checkTime?.();
        if(binding.registered_binding_sha256)consumeTextApproval(binding);
        host.burn(auth);
        // 先消耗私有不可覆盖占位，再写原单。响应未知时同 run 和其他进程均不能重试。
        await put(consumed);
        return {...base,reserved:true};
      }
      need(kind==='order_writeback' && host.hasAttempt(auth),'WRITEBACK_SCOPE');
      const proof=await readEvidence(binding);
      need(['sent','restricted','rate_limited'].includes(proof?.status)
        && ['task_id','run_id','record_id','nonce','sender_douyin_id','target_douyin_id','message_sha256'].every(k=>base[k]===proof[k])
        && proof.delivery_verified===false && ['before_sha256','after_sha256','risk_sha256'].every(k=>/^[a-f0-9]{64}$/.test(proof[k])),'SEND_OUTCOME_UNKNOWN');
      const at=proof.status==='sent'?proof.sent_at_ms:proof.observed_at_ms;
      need(Number.isSafeInteger(at) && at>0 && at<=Date.now()+5000,'SEND_TIME');
      const fields={'状态':proof.status==='sent'?'已触达':'触达受阻','发送状态':proof.status==='sent'?'已发送':'发送失败',
        '成功触达':proof.status==='sent'?'待确认':'否','触达时间':at,'回复结果':marker(proof.status)+' '+auth.message_sha256+' 送达未证'};
      let terminal=record;
      if(!matches(record,{...held,...fields})){
        need(matches(record,consumed),'PREPARED_ORIGINAL_CHANGED');
        terminal=await put(fields);need(matches(terminal,{...held,...fields}),'ORIGINAL_TERMINAL_CHANGED');
      }
      const scope={...s,task_id:binding.task_id,run_id:binding.run_id,run_tag:binding.run_id,company_id:c.company_id,
        tenant_id:c.tenant_id,line:c.line,profile:c.profile,serial:c.serial,sender_id:base.sender_douyin_id,source:c.source_commit,message_sha256:auth.message_sha256};
      const task={task_id:binding.task_id,run_id:binding.run_id,run_tag:binding.run_id};
      const leadProof=await syncLead({pool:host.pool,context:{...c,sender_id:base.sender_douyin_id,tasks:{'104':task},verification:{...c.verification,'104':s}},
        scope:s,record:terminal,journal:{scope,action_key:sha(canonical(scope)),terminal_outcome:proof.status,terminal_fields:fields},
        native:{source_verified:true,outcome:proof.status,sent_at_ms:at}});
      return {record_id:s.record_id,outcome:proof.status,lead:leadProof,delivery_verified:false};
    },kind==='order_release'||kind==='order_writeback');
  }
  return {order:(kind,binding,observation,activityKey)=>perform(kind,binding,undefined,observation,activityKey),readPreparedOrder:binding=>perform('read_prepared',binding),
    reserveSendOnce:(binding,nonce)=>perform('reserve',binding,nonce)};
}
export const {order,readPreparedOrder,reserveSendOnce}=createOrderActions();
export async function invokeCapability(request) {
  need(orderKinds.includes(request.kind) && Array.isArray(request.args) && request.args.length<=1,'ORDER_OPERATION');
  const input=request.args.length?JSON.parse(request.args[0]):{};
  const claim=request.kind==='order_claim'&&(request.binding.business.observation_mode==='vision_only' ||
    input && Object.hasOwn(input,'sender_observation'));
  exact(input,claim?['sender_observation']:[]);
  activeScope(request,['order_release','order_writeback'].includes(request.kind));
  return order(request.kind,request.binding,input.sender_observation,request.activityKey);
}
