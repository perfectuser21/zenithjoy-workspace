import {exact,need} from './business-scope.mjs';
import {createDataProvider,withFactPool} from './data-provider.mjs';
import configModule from '../company-config-lib.js';
import {readBusinessRows} from './business-facts.mjs';
async function companySnapshot(pool,binding,deps) {
  const c=binding.resource.context;
  const device=c.profile && c.serial && c.serial!=='none'?{device_binding:{profile:c.profile,device_serial:c.serial}}:{};
  if(binding.business?.observation_mode==='vision_only'&&binding.business?.producer_key&&binding.business?.scope?.video_ids){
    const {recipientKey}=await import('./visual-recipient-key.mjs');
    device.visual_recipient_public_key=recipientKey(binding,{create:true}).publicKey;
  }
  const snap=await deps.freeze(pool,{lineHint:c.line,runId:binding.run_id,sourceRun:null,taskInputs:device});
  need(snap.company_id===c.company_id && snap.tenant_id===c.tenant_id && snap.version===c.verification.policy_version
    && snap.policy_id===c.verification.policy_id && snap.runtime_config?.routing?.line_key===c.line,'SNAPSHOT_CHANGED');
  let account;
  if(device.device_binding){
    const selected=snap.runtime_config?.platform_accounts?.filter(a=>a.profile===c.profile && a.enabled!==false);
    need(selected?.length===1 && selected[0].verification_status==='verified' && selected[0].enabled===true
      && selected[0].device_serial===c.serial && typeof selected[0].douyin_id==='string' && selected[0].douyin_id.trim()
      && (!c.account || selected[0].douyin_id===c.account)
      && (!selected[0].company_id || selected[0].company_id===snap.company_id)
      && (!selected[0].tenant_id || selected[0].tenant_id===snap.tenant_id),'FROZEN_DEVICE_ACCOUNT');
    account={company_id:snap.company_id,tenant_id:snap.tenant_id,version:snap.version,run_id:binding.run_id,
      line_key:c.line,source_run:null,profile:selected[0].profile,device_serial:selected[0].device_serial,
      douyin_id:selected[0].douyin_id,verification_status:selected[0].verification_status,enabled:selected[0].enabled};
  }
  return {company_id:snap.company_id,tenant_id:snap.tenant_id,version:snap.version,policy_id:snap.policy_id,
    ...(account?{device_binding:account}:{}),wiki:snap.wiki,runtime_config:snap.runtime_config,run_id:binding.run_id};
}

export const createCompanyTools=deps=>createDataProvider(['company_snapshot'],({pool,binding,input},deps)=>{
  exact(input,[]);return companySnapshot(pool,binding,deps);
},{freeze:configModule.freezeCompanyConfig,...deps});
export const invokeCapability=createCompanyTools();
export const readFact=request=>withFactPool(request,'pg.rows',pool=>readBusinessRows(pool,request.binding,request.args));
