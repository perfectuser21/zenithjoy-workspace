// 同一公司/发件账号跨主机共用 PG 锁，旧订单写入者使用已有本机订单锁。
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {bindAuthorizationIntent} from '../leadgen-authorization-intent.mjs';
import {readOutreachRuntimeSources} from '../activity-104-runtime.mjs';
import orderModule from '../order-record-client.js';
import pending from '../next-outreach-lib.js';
import routes from '../line-routes.js';
import limits from '../dm-rate-ramp-lib.js';
import {activeScope,checkCompany,loadPool,need} from './business-scope.mjs';

import {openOrders} from './order-record-access.mjs';
import {readOriginalOrder} from './order-read-tools.mjs';

const sha=b=>createHash('sha256').update(b).digest('hex');
function approval(binding) {
  const resource=binding.resource,c=resource.context;
  const scope=Object.fromEntries(['company_id','tenant_id','line','account','host','profile','serial','adb_serial'].map(k=>[k,c[k]]));
  Object.assign(scope,{sender_id:c.sender_id??c.account,policy_id:c.verification.policy_id,policy_version:c.verification.policy_version,
    scope:binding.business.scope,message_sha256:resource.authorization_message_sha256});
  need(scope.sender_id===scope.account && /^[a-f0-9]{40}$/.test(c.source_commit),'SENDER_BINDING');
  const bound=bindAuthorizationIntent({intentAsset:resource.authorization_intent,stateRoot:resource.authorization_state_root,
    machineId:binding.machine_id,taskId:binding.task_id,runId:binding.run_id,expectedScope:scope});
  const bytes=fs.readFileSync(bound.authorization_asset.path);
  need(sha(bytes)===bound.authorization_asset.sha256,'APPROVAL_CHANGED');
  const auth=JSON.parse(bytes);
  return {...auth,expires_at:binding.deadline_ms,nonce:sha(JSON.stringify([bound.authorization_asset.sha256,binding.run_id,scope.scope.record_id]))};
}
function burnPath(binding,auth){
  return path.join(binding.resource.authorization_state_root,'.registered-attempt-'+auth.nonce);
}
function burn(binding,auth){
  const file=burnPath(binding,auth),fd=fs.openSync(file,'wx',0o600);
  try{fs.writeFileSync(fd,JSON.stringify({run_id:binding.run_id,task_id:binding.task_id,record_id:binding.business.scope.record_id,at:Date.now()}));fs.fsyncSync(fd);}
  finally{fs.closeSync(fd);}
  const parent=fs.openSync(path.dirname(file),fs.constants.O_RDONLY);
  try{fs.fsyncSync(parent);}finally{fs.closeSync(parent);}
}
async function checkRisk({binding,api,pool,auth}){
  const c=binding.resource.context,s=binding.business.scope,t={task_id:binding.task_id,run_id:binding.run_id,run_tag:binding.run_id};
  const configured=c.outreach_runtime?.account_bindings;
  need(Array.isArray(configured) && configured.length>0 && configured.every(b=>b && ['host','profile','serial'].every(k=>typeof b[k]==='string' && b[k].length))
    && new Set(configured.map(b=>JSON.stringify([b.host,b.profile,b.serial]))).size===configured.length
    && configured.filter(b=>b.host===c.host && b.profile===c.profile && b.serial===c.adb_serial).length===1,'ACCOUNT_HISTORY_SCOPE');
  const route=routes.routeOf(c.line);
  const {rows}=await pool.query(`SELECT runtime_config FROM zenithjoy.tenant_company_profiles
    WHERE company_id=$1 AND tenant_id=$2 AND config_status='enabled' AND config_version=$3`,
    [c.company_id,c.tenant_id,c.verification.policy_version]);
  const config=rows[0]?.runtime_config, rules=config?.contact_rules;
  need(rows.length===1 && rules?.status==='verified' && rules.ssot==='feishu' && rules.feishu_base===route.base
    && rules.orders_table===route.lead && rules.approved_scripts_table===route.script && config.policy_id===c.verification.policy_id,'ORDER_COMPANY_MAPPING');
  const accounts=config.platform_accounts?.filter(a=>a.profile===c.profile && a.enabled!==false);
  need(accounts?.length===1 && accounts[0].enabled===true && accounts[0].verification_status==='verified'
    && accounts[0].douyin_id===(c.sender_id??c.account) && accounts[0].device_serial===c.serial,'SENDER_MAPPING');
  const current=await limits.readOutreachSettings(pool,c.line,{companyId:c.company_id,tenantId:c.tenant_id});
  limits.assertOutreachWindow(current);
  const orders=await api.all();
  const risk=readOutreachRuntimeSources({...c,sender_id:c.sender_id??c.account,local_owner:'wf104-'+binding.run_id,
    tasks:{'104':t},verification:{...c.verification,'104':s}},{orders});
  need(!pending.recipientReserved(orders.filter(row=>row.record_id!==s.record_id),s.target_douyin_id),'RECIPIENT_RESERVED');
  need(risk.verified===true && !risk.pause && !risk.halt && risk.current_run_dm_attempts===0
    && risk.unresolved_attempt_reservations===0 && Number.isSafeInteger(risk.today_dm_attempts)
    && risk.today_dm_attempts<Math.min(current?.daily_cap??Infinity,auth.test_execution_daily_cap),'ACCOUNT_BUDGET');
}
export async function inOrderLock(binding,fn,cleanup=false){
  const c=activeScope({binding,identity:binding},cleanup);
  const pool=await loadPool(c);
  let db;
  try{
    await checkCompany(pool,c);
    db=await pool.connect();
    const scopeKey='registered-outreach:'+c.company_id+':'+(c.sender_id??c.account);
    const {rows}=await db.query('SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS locked',[scopeKey]);
    need(rows[0]?.locked===true,'ORDER_BUSY');
    return await orderModule.withOrderLock(c.line,async()=>{
      const api=await openOrders(c,cleanup?binding.cleanup_deadline_ms:binding.deadline_ms);
      const authorize=()=>approval(binding);
      return fn({api,pool,authorize,read:()=>readOriginalOrder({pool,binding,openOrders:async()=>api}),
        checkRisk:auth=>checkRisk({binding,api,pool,auth}),hasAttempt:auth=>fs.existsSync(burnPath(binding,auth)),
        burn:auth=>burn(binding,auth),checkTime:()=>activeScope({binding,identity:binding},cleanup)});
    });
  }finally{
    // 关闭这条专用连接，含超时、断线或读回异常时都释放会话 advisory lock。
    db?.release(true);await pool.end();
  }
}
