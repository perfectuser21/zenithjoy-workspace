import {inspectAuthorizationIntent} from '../leadgen-authorization-intent.mjs';
import {readOutreachRuntimeSources} from '../activity-104-runtime.mjs';
import settings from '../dm-rate-ramp-lib.js';
import pending from '../next-outreach-lib.js';
import {originalApprovalScope} from './outreach-approval-scope.mjs';
import {exact,need} from './business-scope.mjs';
import {withFactPool,createDataProvider} from './data-provider.mjs';
import {openOrders} from './order-record-access.mjs';

const source='outreach_preflight';
export function checkRequest({binding,activityKey},args) {
  exact(args,[]);
  need(binding.workflow==='douyin_lead_outreach' && binding.resource_scope==='104' && activityKey==='preflight','OUTREACH_PREFLIGHT_SCOPE');
}
function readApproval(binding) {
  const resource=binding.resource;
  try {
    const facts=inspectAuthorizationIntent({intentAsset:resource.authorization_intent,machineId:binding.machine_id,
      stateRoot:resource.authorization_state_root,expectedScope:originalApprovalScope(binding)});
    return {status:'available',source,facts};
  } catch {
    return {status:'unavailable',source,reason:resource.authorization_intent?'single_order_approval_invalid':'single_order_approval_missing'};
  }
}
async function readRegistry(pool,c) {
  const {rows}=await pool.query(`SELECT runtime_config->'platform_accounts' AS accounts FROM zenithjoy.tenant_company_profiles
    WHERE company_id=$1 AND tenant_id=$2 AND config_status='enabled' AND config_version=$3`,[c.company_id,c.tenant_id,c.verification.policy_version]);
  need(rows.length===1 && Array.isArray(rows[0].accounts),'SENDER_REGISTRY');
  return rows[0].accounts;
}
async function companyCounts(pool,c,now) {
  const {rows}=await pool.query(`WITH today AS (SELECT ($2::timestamptz AT TIME ZONE 'Asia/Shanghai')::date AS day)
    SELECT (SELECT count(*)::int FROM zenithjoy.dm_outreach_log,today WHERE tenant_id=$1
      AND (sent_at AT TIME ZONE 'Asia/Shanghai')::date=day) AS attempts,
    (SELECT count(*)::int FROM zenithjoy.dm_outreach_log WHERE tenant_id=$1 AND sent_at IS NULL) AS undated,
    (SELECT count(*)::int FROM zenithjoy.dm_assignments,today WHERE tenant_id=$1 AND status IN ('queued','dispatched')
      AND (scheduled_for IS NULL OR (scheduled_for AT TIME ZONE 'Asia/Shanghai')::date<=day)) AS reservations`,
    [c.tenant_id,new Date(now).toISOString()]);
  return rows[0];
}
function validBindings(c) {
  const cfg=c.outreach_runtime,bindings=cfg?.account_bindings;
  return Array.isArray(cfg?.history_assets) && Array.isArray(bindings) && bindings.length>0
    && bindings.every(b=>b && ['host','profile','serial'].every(k=>typeof b[k]==='string' && b[k].length))
    && new Set(bindings.map(b=>JSON.stringify([b.host,b.profile,b.serial]))).size===bindings.length
    && bindings.filter(b=>b.host===c.host && b.profile===c.profile && b.serial===c.adb_serial).length===1;
}
const defaults={settings:settings.readOutreachSettings,senderRegistry:readRegistry,companyCounts,runtime:readOutreachRuntimeSources,
  orders:async(c,b)=>(await openOrders(c,b.deadline_ms)).all(),now:Date.now};
const clock=/^(?:[01]\d|2[0-3]):[0-5]\d$/;
export async function readRisk(pool,binding,deps=defaults,orderClient) {
  const c=binding.resource.context,s=binding.business.scope,now=deps.now(),missing=[];
  const facts={observed_at:new Date(now).toISOString(),company_daily_cap:null,company_paused:null,
    company_logged_attempts:null,company_pending_assignments:null,account_paused:null,account_halted:null,account_today_attempts:null,company_budget_coverage:false,remaining:null,ready:false,missing};
  let windowOpen=false,clearOrders=false;
  try {
    const row=await deps.settings(pool,c.line,{companyId:c.company_id,tenantId:c.tenant_id});
    if(row?.company_id!==c.company_id || row.tenant_id!==c.tenant_id || typeof row.paused!=='boolean' ||
        !Number.isSafeInteger(row.daily_cap) || row.daily_cap<0 || !clock.test(row.start_local) || !clock.test(row.end_local)) {
      missing.push('company_settings_missing');
    } else {
      facts.company_daily_cap=row.daily_cap;facts.company_paused=row.paused;
      try {settings.assertOutreachWindow(row,new Date(now));windowOpen=true;} catch {windowOpen=false;}
    }
  } catch(error) {missing.push(error.code==='42P01'?'company_settings_table_missing':'company_settings_unavailable');}
  try {
    const registry=await deps.senderRegistry(pool,c);
    const senders=registry.filter(a=>a.enabled!==false);
    const sender=c.sender_id??c.account;
    const allOwned=senders.length>0 && senders.every(a=>a.enabled===true && a.verification_status==='verified' && a.douyin_id===sender);
    const matches=senders.filter(a=>a.douyin_id===sender && a.profile===c.profile && a.device_serial===c.serial);
    if(!allOwned || matches.length!==1)missing.push('company_account_coverage_missing');
    else if(validBindings(c) && senders.some(a=>!c.outreach_runtime.account_bindings.some(b=>b.profile===a.profile &&
      ((b.host===c.host && b.profile===c.profile && a.device_serial===c.serial) || (a.source?.device_host===b.host && a.device_serial===b.serial)))))missing.push('company_account_coverage_missing');
    else facts.company_budget_coverage=true;
  } catch {missing.push('account_registry_unavailable');}
  try {
    const counts=await deps.companyCounts(pool,c,now);
    need(['attempts','undated','reservations'].every(k=>Number.isSafeInteger(counts[k]) && counts[k]>=0),'COMPANY_DAY_COUNTS');
    facts.company_logged_attempts=counts.attempts;facts.company_pending_assignments=counts.reservations;
    if(counts.attempts || counts.undated || counts.reservations)missing.push('company_day_reconciliation_required');
  } catch {missing.push('company_day_log_unavailable');}
  if(!validBindings(c))missing.push('account_history_binding_missing');
  else {
    try {
      const orders=orderClient?await orderClient.all():await deps.orders(c,binding),task={task_id:binding.task_id,run_id:binding.run_id,run_tag:binding.run_id};
      const date=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai'}).format(new Date(now));
      for(const order of orders) {
        const f=order.fields??{},status=pending.txt(f['发送状态']),marker=pending.txt(f['回复结果']);
        if(status!=='已发送' && pending.txt(f['状态'])!=='已触达' && !/^\[104 sent:/.test(marker))continue;
        const raw=f['触达时间'];
        const stamp=typeof raw==='number'?new Date(raw):new Date(pending.txt(raw));
        if(!Number.isFinite(stamp.valueOf()) || new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai'}).format(stamp)===date) {
          missing.push('order_day_reconciliation_required');break;
        }
      }
      const risk=deps.runtime({...c,sender_id:c.sender_id??c.account,local_owner:'wf104-'+binding.run_id,
        tasks:{'104':task},verification:{...c.verification,'104':s}},{now,orders});
      if(risk.verified!==true || !Number.isSafeInteger(risk.today_dm_attempts) || risk.today_dm_attempts<0 ||
        typeof risk.pause!=='boolean' || typeof risk.halt!=='boolean')missing.push('account_history_incomplete');
      else {
        facts.account_paused=risk.pause;facts.account_halted=risk.halt;facts.account_today_attempts=risk.today_dm_attempts;
        clearOrders=risk.current_run_dm_attempts===0 && risk.unresolved_attempt_reservations===0 &&
          !pending.recipientReserved(orders.filter(o=>o.record_id!==s.record_id),s.target_douyin_id);
      }
    } catch {missing.push('account_history_unavailable');}
  }
  if(missing.length)return {status:'unavailable',source,reason:missing[0],facts};
  facts.remaining=Math.max(0,facts.company_daily_cap-facts.account_today_attempts);
  facts.ready=windowOpen && clearOrders && !facts.account_paused && !facts.account_halted && facts.remaining>0;
  return {status:'available',source,facts};
}
export const invokeCapability=createDataProvider(['outreach_preflight_read'],async request=>{
  checkRequest(request,request.input);
  return {approval:readApproval(request.binding),risk:await readRisk(request.pool,request.binding)};
});
export function readFact(request) {
  checkRequest(request,request.args);
  need(['outreach.approval','outreach.risk'].includes(request.kind),'OUTREACH_FACT');
  return withFactPool(request,request.kind,pool=>request.kind==='outreach.approval'?readApproval(request.binding):readRisk(pool,request.binding));
}
