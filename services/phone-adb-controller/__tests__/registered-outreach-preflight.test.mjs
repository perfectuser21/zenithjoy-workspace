import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {checkRequest,readRisk} from '../registered-activity/outreach-preflight-facts.mjs';
const s={record_id:'fixture',target_douyin_id:'fixture-target'};
const c={host:'mmv',profile:'cloud',serial:'device',adb_serial:'route',sender_id:'sender',account:'sender',
  company_id:randomUUID(),tenant_id:randomUUID(),line:'yuesheng',verification:{policy_version:1,policy_id:'fixture'},
  outreach_runtime:{account_bindings:[{host:'mmv',profile:'cloud',serial:'route'}],history_assets:[]}};
const binding={resource_scope:'104',workflow:'douyin_lead_outreach',run_id:randomUUID(),task_id:randomUUID(),
  deadline_ms:Date.now()+600000,resource:{context:c},business:{scope:s}};
const current={company_id:c.company_id,tenant_id:c.tenant_id,revision:1,paused:false,daily_cap:80,start_local:'00:00',end_local:'00:00'};
const runtime={date:'2026-12-06',observed_at:'2026-12-06T08:00:00Z',verified:true,pause:false,halt:false,
  current_run_dm_attempts:0,unresolved_attempt_reservations:0,today_dm_attempts:3};
const time=Date.parse(runtime.observed_at);
const account={douyin_id:'sender',enabled:true,profile:'cloud',device_serial:'device',verification_status:'verified'};
const deps={settings:async()=>current,senderRegistry:async()=>[account],companyCounts:async()=>({attempts:0,reservations:0,undated:0}),managedDay:()=>[],runtime:()=>runtime,orders:async()=>[],now:()=>time};
test('仅104预检可读宿主冻结的原单，不接受自选范围',()=>{
  const r={binding,activityKey:'preflight',args:{}};
  checkRequest(r,{});
  assert.throws(()=>checkRequest({...r,activityKey:'send_dm'},{}));
  assert.throws(()=>checkRequest({...r,binding:{...binding,workflow:'douyin_video_processing'}},{}));
  assert.throws(()=>checkRequest(r,{record_id:'another'}));
});
test('生产形状同时报告公司表和设备日账缺失，不能凭任一默认值通过',async()=>{
  const b={...binding,resource:{context:{...c,outreach_runtime:undefined}}};
  const r=await readRisk({},b,{...deps,settings:async()=>{throw Object.assign(Error('secret'),{code:'42P01'})}});
  assert.equal(r.status,'unavailable');assert.deepEqual(r.facts.missing.sort(),['account_history_binding_missing','company_settings_table_missing']);
  assert.equal(r.facts.remaining,null);assert.equal(r.facts.company_paused,null);assert.equal(r.facts.account_today_attempts,null);
});
test('完整单发件号跨设备账可核剩额，暂停或用完即阻止',async()=>{
  const a=await readRisk({},binding,deps);assert.equal(a.facts.remaining,77);assert.equal(a.facts.ready,true);
  for(const d of [{settings:async()=>({...current,paused:true})},{runtime:()=>({...runtime,today_dm_attempts:80})},{runtime:()=>({...runtime,halt:true})}]){
    const r=await readRisk({},binding,{...deps,...d});assert.equal(r.facts.ready,false);
  }
});
test('少其他账号或别的公司设置不能推算公司全额，多设备禁止重复计数',async()=>{
  for(const changed of [{senderRegistry:async()=>[account,{...account,douyin_id:'second'}]},
    {settings:async()=>({...current,company_id:randomUUID()})},{runtime:()=>({...runtime,verified:false})}]){
    const r=await readRisk({},binding,{...deps,...changed});assert.equal(r.status,'unavailable');assert.equal(r.facts.remaining,null);
  }
  const r=await readRisk({}, {...binding,resource:{context:{...c,outreach_runtime:{...c.outreach_runtime,account_bindings:Array(2).fill(c.outreach_runtime.account_bindings[0])}}}}, deps);
  assert.equal(r.status,'unavailable');
});

test('业务总账和设备流水无法按身份对齐时，不把两者盲加或盲去重',async()=>{
  const r=await readRisk({},binding,{...deps,companyCounts:async()=>({attempts:2,reservations:1,undated:0})});
  assert.equal(r.status,'unavailable');assert.equal(r.facts.remaining,null);assert.equal(r.facts.company_logged_attempts,2);
});

test('已发一条时读取真实剩余79，飞书和本机同run只计一次',async()=>{
  const run=randomUUID(),eligible={record_id:'other-order',fields:{'发送状态':'已发送','触达时间':time,'实际分发号':'cloud(sender)','回复结果':'[104 sent:'+run+':'+('f'.repeat(40))+'] '+('a'.repeat(64))}};
  const risk=await readRisk({},binding,{...deps,runtime:()=>({...runtime,today_dm_attempts:0}),managedDay:()=>[run],orders:async()=>[eligible]});
  assert.equal(risk.status,'available');assert.equal(risk.facts.remaining,79);
  const pgOnly=await readRisk({},binding,{...deps,runtime:()=>({...runtime,today_dm_attempts:0}),companyCounts:async()=>({attempts:1,reservations:0,undated:0})});
  assert.equal(pgOnly.status,'available');assert.equal(pgOnly.facts.remaining,79);
});
test('两个相同run但不同订单不能凭同一个原生动作抵两条',async()=>{
  const run=randomUUID(),f={'发送状态':'已发送','触达时间':time,'实际分发号':'cloud(sender)','回复结果':'[104 sent:'+run+':'+('f'.repeat(40))+']'};
  const r=await readRisk({},binding,{...deps,runtime:()=>({...runtime,today_dm_attempts:0}),managedDay:()=>[run],orders:async()=>[{record_id:'1',fields:f},{record_id:'2',fields:f}]});
  assert.equal(r.status,'unavailable');assert.equal(r.facts.remaining,null);
});

test('按新版受管目录读取真实账格式，排除过期、其他动作和其他设备路径',async t=>{
  const fs=await import('node:fs'), path=await import('node:path'), os=await import('node:os');
  const {managedDay}=await import('../registered-activity/outreach-day-read.mjs');
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'registered-day-')));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const run=randomUUID(),owner='registered-'+run,dir=path.join(root,run,'capture','evidence',c.profile);
  fs.mkdirSync(dir,{recursive:true,mode:0o700});const file=path.join(dir,owner+'-outward-ledger.jsonl');
  const row={schema:'outward_ledger_v1',event:'attempt',action:'dm',run_id:owner,lock_owner:owner,profile:c.profile,serial:c.serial,at_epoch_ms:time};
  fs.writeFileSync(file,[row,{...row,action:'publish'},{...row,at_epoch_ms:time-86400000}].map(v=>JSON.stringify(v)).join('\n'),{mode:0o600});
  assert.deepEqual(managedDay(c,time,root),[run]);fs.appendFileSync(file,'\n'+JSON.stringify({...row,run_id:'other'}));
  assert.throws(()=>managedDay(c,time,root));
});
