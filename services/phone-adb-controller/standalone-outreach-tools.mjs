import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {createOutreachHandlers} from './leadgen-outreach.mjs';
const {validateOutreachScope,matchesOutreachApproval}=createRequire(import.meta.url)('./leadgen-outreach-scope.js');

const steps=['preflight','send_dm','write_back'];

function fail(code){
 throw Object.assign(Error('OUTREACH_'+code),{code:'OUTREACH_'+code});
}

export function createStandaloneOutreachTools({handlers,approved,assertAuthority}){
 if(typeof assertAuthority!=='function'||steps.some(step=>typeof handlers?.[step]!=='function'))fail('TOOL_PROVIDER');
 let next=0;
 let busy=false;
 return async function call(tool,request={}){
  if(busy)fail('TOOL_BUSY');
  if(!request||Object.getPrototypeOf(request)!==Object.prototype)fail('TOOL_INPUT');
  if(tool==='inspect'&&Object.keys(request).length===0){
   await assertAuthority();
   return {stage:'104',business_operations:[...steps],send_approved:approved===true};
  }
  if(tool!=='business'||Object.keys(request).some(key=>key!=='operation'))fail('TOOL_INPUT');
  const {operation}=request;
  if(operation!==steps[next]||next===steps.length)fail('STEP_ORDER');
  if(operation==='send_dm'&&approved!==true)fail('SEND_NOT_APPROVED');
  busy=true;
  try{
   await assertAuthority();
   // Move to an unusable state before any possibly effective action.
   if(operation==='send_dm')next=steps.length;
   const result=await handlers[operation]();
   await assertAuthority();
   if(operation==='preflight'&&result?.outreach_policy_verified!==1)fail('PREFLIGHT_UNCONFIRMED');
   next=steps.indexOf(operation)+1;
   return result;
  }finally{
   busy=false;
  }
 };
}


export function createBoundStandaloneOutreach({scope,environment,assertAuthority,rpc,phone,makeHandlers=createOutreachHandlers}){
 const {workflow_key,run_tag,profile,serial,line,limit,company,expected_account,source_commit}=scope;
 if(workflow_key!=='douyin_lead_outreach'||limit!==1||!company?.company_id
   ||typeof expected_account!=='string'||!expected_account||!/^[a-f0-9]{40}$/.test(source_commit??''))fail('BINDING');
 const order=structuredClone(validateOutreachScope(scope.outreach_scope,
  {company_id:company.company_id,run_tag,profile,serial,line_key:line}));
 const approval=scope.outreach_approval;
 const approved=matchesOutreachApproval(scope)&&Date.parse(approval.expires_at)>Date.now();
 const env={...environment,WFR_TAG:run_tag,P:profile,SERIAL:serial,LEADGEN_LINE:line,
  LEADGEN_LIMIT:'1',LEADGEN_OUTREACH_MODE:'exact',LEADGEN_SEND:approved?'1':'0'};
 const state={source_commit,outreach_scope:order};
 const assertSend=()=>{
  if(!approved||Date.parse(approval.expires_at)<=Date.now())fail('SEND_NOT_APPROVED');
 };
 const checkedRpc=async request=>{
  await assertAuthority();
  return rpc(request);
 };
 const queue=async(op,args={})=>{
  if(['claim_outreach','prepare_outreach'].includes(op)){
   assertSend();
   if(args.message_sha256!==approval.message_sha256)fail('APPROVED_MESSAGE_MISMATCH');
  }
  const response=await checkedRpc({kind:op==='company_config'?'queue':'outreach',request:{...args,op,line,run:run_tag,limit:1}});
  if(response?.ok!==true)fail('QUEUE_REPLY');
  return response.result;
 };
 const invokePhone=async(command,...args)=>{
  if(command==='private-message-send'){
   assertSend();
   const [sender,target,encoded]=args;
   if(sender!==expected_account||target!==order.target_douyin_id||typeof encoded!=='string'
    ||createHash('sha256').update(Buffer.from(encoded,'base64')).digest('hex')!==approval.message_sha256)fail('APPROVED_MESSAGE_MISMATCH');
  }
  await assertAuthority();
  return (await phone({command,args,profile,owner:run_tag})).stdout;
 };
 const native=makeHandlers({env,state,phone:invokePhone,queue,rpc:checkedRpc,allowReadOnlyPreflight:!approved,
  approvedMessageSha256:approved?approval.message_sha256:undefined});
 const preflight=async()=>{
  const config=await queue('company_config',{step:'104'});
  if(['company_id','tenant_id','version','policy_id'].some(key=>company[key]!==config?.[key]))fail('COMPANY_MISMATCH');
  const accounts=config.runtime_config?.platform_accounts?.filter(account=>account.profile===profile&&account.enabled===true
   &&account.verification_status==='verified');
  if(accounts?.length!==1||accounts[0].device_serial!==serial||accounts[0].douyin_id!==expected_account)fail('ACCOUNT_MISMATCH');
  const evidence=await invokePhone('account-current',run_tag+'-104-account');
  const ids=[...evidence.matchAll(/^douyin_id=(.+)$/gm)].map(match=>match[1]);
  if(ids.length!==1||ids[0]!==expected_account)fail('ACCOUNT_MISMATCH');
  state.company_config=config;
  state.account=expected_account;
  return native.preflight();
 };
 let delivered=false, written=false;
 const call=createStandaloneOutreachTools({handlers:{...native,preflight},approved,assertAuthority});
 return {
  async call(tool,input){
   const result=await call(tool,input);
   if(tool==='business'&&input.operation==='send_dm'){
    delivered=result?.sent===1&&result.outcome==='sent'&&result.message_delta_verified===1;
   }
   if(tool==='business'&&input.operation==='write_back'){
    written=result?.written===1&&result.outreach_readback_failures===0;
   }
   return result;
  },
  cleanup:native.cleanup,
  readEvidence:()=>delivered&&written?{order_id:order.record_id,message_sha256:approval.message_sha256}:null,
 };
}
