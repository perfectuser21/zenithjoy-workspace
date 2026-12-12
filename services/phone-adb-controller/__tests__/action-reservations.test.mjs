import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import test from 'node:test';

const {Pool}=createRequire(import.meta.url)('pg');
const hash=value=>createHash('sha256').update(value).digest('hex');

async function isolatedPostgres(t) {
  const dir=mkdtempSync(join(tmpdir(),'action-reservations-'));
  const bin=execFileSync('pg_config',['--bindir'],{encoding:'utf8'}).trim();
  const run=(name,args)=>execFileSync(join(bin,name),args,{stdio:'pipe',timeout:30000});
  const data=join(dir,'pg');
  let pool,started=false;
  t.after(async()=>{
    await pool?.end();
    if(started) run('pg_ctl',['-D',data,'-m','immediate','-w','stop']);
    rmSync(dir,{recursive:true,force:true});
  });
  run('initdb',['-D',data,'--no-locale','-E','UTF8','-A','trust','-U','fixture']);
  run('pg_ctl',['-D',data,'-o',"-h '' -k "+dir,'-l',join(dir,'server.log'),'-w','start']);
  started=true;
  pool=new Pool({host:dir,port:5432,user:'fixture',database:'postgres'});
  await pool.query('CREATE SCHEMA zenithjoy');
  const migration=new URL('../../../apps/api/db/migrations/20261212_054500_managed_action_reservations.sql',import.meta.url);
  await pool.query(readFileSync(migration,'utf8'));
  return pool;
}

test('真实 PG 跨运行只放出一次首次尝试，额度、授权和提交阶段共同生效',async t=>{
  const pool=await isolatedPostgres(t);
  const {createActionReservations}=await import('../registered-activity/action-reservations.mjs');
  const tenantId=randomUUID(), companyId=randomUUID();
  const a=hash('account-A'), b=hash('account-B');
  const make=(key,accountHash=a,overrides={})=>({
    tenantId,companyId,taskId:randomUUID(),runId:randomUUID(),quotaNamespace:'example_action',
    accountHash,approvalSha256:hash('approval:'+key),sourceRefSha256:hash('source:'+key),
    sourceVersionSha256:hash('version:'+key),subjectSha256:hash('subject:'+key),bodySha256:hash('body:'+key),
    expiresAtMs:Date.now()+60000,...overrides,
  });
  const day0=Date.now()-3000, day1=Date.now()+90000;
  const policy=scope=>({companyCap:2,accountCap:1,quotaDay:'2026-12-12',
    windowStartMs:day0,windowEndMs:day1,expiresAtMs:scope.expiresAtMs,
    sourceVersionSha256:scope.sourceVersionSha256,approvalSha256:scope.approvalSha256});
  const store=(loadPolicy=(client,scope)=>policy(scope),authorize=async()=>true)=>
    createActionReservations(pool,{loadPolicy,authorize});

  const first=make('first'), anotherRun={...first,taskId:randomUUID(),runId:randomUUID()};
  const attempt=store();
  const concurrent=await Promise.allSettled([attempt.reserve(first),attempt.reserve(anotherRun),attempt.reserve(first)]);
  const ok=concurrent.filter(result=>result.status==='fulfilled').map(result=>result.value);
  assert.equal(ok.filter(item=>item.first_attempt).length,1);
  const winner=await attempt.read(first)?first:anotherRun;
  const loser=winner===first?anotherRun:first;
  assert.equal(await attempt.read(loser),null);
  assert.deepEqual(await attempt.read(winner),{...ok.find(item=>item.first_attempt),first_attempt:false});
  assert.deepEqual(await attempt.reserve(winner),await attempt.read(winner));

  await assert.rejects(attempt.reserve(make('same-source',b,{sourceRefSha256:winner.sourceRefSha256})),/ACTION_RESERVATION_CONFLICT/);
  await assert.rejects(attempt.reserve(make('same-approval',b,{approvalSha256:winner.approvalSha256})),/ACTION_RESERVATION_CONFLICT/);
  await assert.rejects(attempt.reserve(make('account-full')),/ACTION_RESERVATION_QUOTA/);
  await assert.rejects(store((client,scope)=>({...policy(scope),sourceVersionSha256:hash('drift')})).reserve(make('wrong-source',b)),/ACTION_RESERVATION_POLICY/);
  await assert.rejects(store(async()=>null).reserve(make('ungranted-tenant',b,{tenantId:randomUUID()})),/ACTION_RESERVATION_POLICY/);
  await assert.rejects(store((client,scope)=>({...policy(scope),windowEndMs:Date.now()-1})).reserve(make('closed',b)),/ACTION_RESERVATION_WINDOW/);
  await assert.rejects(store((client,scope)=>({...policy(scope),paused:true})).reserve(make('paused',b)),/ACTION_RESERVATION_POLICY/);
  await assert.rejects(store((client,scope)=>({...policy(scope),expiresAtMs:scope.expiresAtMs-1}))
    .reserve(make('shorter-approval',b)),/ACTION_RESERVATION_POLICY/);
  await assert.rejects(attempt.reserve(make('expired',b,{expiresAtMs:Date.now()-1})),/ACTION_RESERVATION_EXPIRED/);
  await assert.rejects(store(()=>assert.fail('已登记回执不使用新的外部版本'),async()=>false).read(winner),/ACTION_RESERVATION_OWNER/);
  assert.equal((await store(()=>assert.fail('只读无需新版本')).read(winner))?.first_attempt,false);

  let loaded=0;
  const revoked=make('revoked',b);
  const revoking=store(async(client,scope)=>{
    if (++loaded===2) {
      const {rows}=await client.query('SELECT task_id FROM zenithjoy.managed_action_reservations WHERE run_id=$1',[scope.runId]);
      assert.equal(rows[0].task_id,scope.taskId);
    }
    return policy(scope);
  },async()=>loaded<2);
  await assert.rejects(revoking.reserve(revoked),/ACTION_RESERVATION_OWNER/);
  assert.equal(await attempt.read(revoked),null);

  let policyReads=0;
  const changesDuringCommit=store((client,scope)=>({...policy(scope),companyCap:++policyReads===1?2:1}));
  const changed=make('changed-policy',b);
  await assert.rejects(changesDuringCommit.reserve(changed),/ACTION_RESERVATION_POLICY/);
  assert.equal(await attempt.read(changed),null);

  let expiryChecks=0;
  const expiresDuringCommit=make('expires-during-commit',b,{expiresAtMs:Date.now()+1000});
  const expiring=store((client,scope)=>policy(scope),async()=>{
    if (++expiryChecks===2) await delay(Math.max(0,expiresDuringCommit.expiresAtMs-Date.now())+50);
    return true;
  });
  await assert.rejects(expiring.reserve(expiresDuringCommit),/ACTION_RESERVATION_EXPIRED/);
  assert.equal(await attempt.read(expiresDuringCommit),null);
  const originalApproval=winner.approvalSha256;
  await assert.rejects(store((client,scope)=>({...policy(scope),quotaDay:'2026-12-13'}))
    .reserve(make('new-day-replay',b,{approvalSha256:originalApproval})),/ACTION_RESERVATION_CONFLICT/);

  const otherAccount=make('other-account',b), another=make('another',hash('account-C'));
  const shared=await Promise.allSettled([attempt.reserve(otherAccount),attempt.reserve(another)]);
  assert.equal(shared.filter(result=>result.status==='fulfilled'&&result.value.first_attempt).length,1);
  assert.match(shared.find(result=>result.status==='rejected').reason.message,/ACTION_RESERVATION_QUOTA/);
  const sameApprovalOtherTenant={...winner,tenantId:randomUUID()};
  assert.equal(await attempt.read(sameApprovalOtherTenant),null);
  assert.equal((await attempt.reserve(sameApprovalOtherTenant)).first_attempt,true);
  const {rows:[count]}=await pool.query('SELECT count(*)::int AS count FROM zenithjoy.managed_action_reservations');
  assert.equal(count.count,3);
});

test('真实原生宿主通过原单版本取授权，最终读回只使用无写能力的同轮作用域',async t=>{
  const pool=await isolatedPostgres(t);
  await pool.query(`CREATE SCHEMA fixture;
    CREATE TABLE fixture.prepared_actions(
      tenant_id uuid, company_id uuid, quota_namespace text, source_ref_sha256 text, source_version_sha256 text,
      account_hash text, subject_sha256 text, body_sha256 text, approval_sha256 text, approval_expires_at timestamptz,state text,
      PRIMARY KEY(tenant_id,company_id,quota_namespace,source_ref_sha256,source_version_sha256));
    CREATE TABLE fixture.action_quota(
      tenant_id uuid,company_id uuid,quota_namespace text,account_hash text,company_cap int,account_cap int,
      start_local time,end_local time,paused boolean);`);
  const {createNativeActionReservationInvoker}=await import('../native-action-reservation.mjs');
  const {runBusinessRequest}=await import('../native-business-dispatch.mjs');
  const tenant_id=randomUUID(),company_id=randomUUID();
  const route={quota_namespace:'deliver',prepared_relation:'fixture.prepared_actions',quota_relation:'fixture.action_quota',time_zone:'Asia/Shanghai',
    source_fields:['record_id','package_id'],account_field:'account'};
  const order={record_id:'approved-fixture-order',package_id:'approved-fixture-package'};
  const scope={workflow:'dispatch_parcels',skillOnly:true,deadline:Date.now()+60000,business:{scope:order},
    resource:{context:{tenant_id,company_id,account:'fixture-sender'},native_action_reservations:{dispatch_parcels:{dispatch:route}}}};
  const principal={tenant_id,task_id:randomUUID(),run_id:randomUUID(),machine_id:'mac-fixture'};
  const ref=hash(JSON.stringify([['package_id',order.package_id],['record_id',order.record_id]]));
  const version=hash('authority-snapshot'),namespace=route.quota_namespace,sender=hash(scope.resource.context.account);
  await pool.query(`INSERT INTO fixture.prepared_actions VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'prepared')`,
    [tenant_id,company_id,namespace,ref,version,sender,hash('subject'),hash('body'),hash('approval'),new Date(Date.now()+90000)]);
  await pool.query(`INSERT INTO fixture.action_quota VALUES($1,$2,$3,NULL,1,NULL,'08:00','08:00',false),
    ($1,$2,$3,$4,999,1,'08:00','08:00',false)`,[tenant_id,company_id,namespace,sender]);
  const knownCompany=async (_db,context,options)=>{
    assert.equal(context.tenant_id,tenant_id);
    assert.equal(context.company_id,company_id);
    assert.deepEqual(options,{managedCompany:true});
  };
  const shared={query:pool.query.bind(pool),connect:pool.connect.bind(pool),end:async()=>{}};
  const invokeActionReservation=createNativeActionReservationInvoker({connect:async()=>shared,company:knownCompany});
  const input={action_resource:'dispatch',source_version_sha256:version};
  const request=(operation,option={})=>runBusinessRequest({principal:option.owner??principal,request:{operation,input:option.input??input}}, {
    readScope:async()=>option.scope??scope,live:async()=>true,invokeActionReservation,
    handlers:new Map([[scope.workflow,{perform:async()=>assert.fail('不得调用专用执行器')}]]),
  });
  await assert.rejects(request('action_reserve',{input:{...input,source_version_sha256:hash('changed')}}),/ACTION_RESERVATION_SOURCE/);
  await assert.rejects(request('action_reserve',{owner:{...principal,tenant_id:randomUUID()}}),/ACTION_RESERVATION_TENANT/);
  // 原单和授权正文更新后必须绑定新版本，旧版本不得占用额度或发放执行许可。
  const wrongRecord=structuredClone(scope);
  wrongRecord.business.scope.record_id='different-fixture-order';
  await assert.rejects(request('action_reserve',{scope:wrongRecord}),/ACTION_RESERVATION_SOURCE/);
  const wrongAccount=structuredClone(scope);
  wrongAccount.resource.context.account='different-fixture-sender';
  await assert.rejects(request('action_reserve',{scope:wrongAccount}),/ACTION_RESERVATION_SOURCE/);
  await pool.query('UPDATE fixture.prepared_actions SET body_sha256=$1, source_version_sha256=$2',
    [hash('changed-body'),hash('changed-version')]);
  await assert.rejects(request('action_reserve'),/ACTION_RESERVATION_SOURCE/);
  const {rows:[beforeApproval]}=await pool.query('SELECT count(*)::int AS count FROM zenithjoy.managed_action_reservations');
  assert.equal(beforeApproval.count,0,'错误原单、账号和正文版本不得占用额度');
  await pool.query('UPDATE fixture.prepared_actions SET body_sha256=$1, source_version_sha256=$2',
    [hash('body'),version]);
  await pool.query('UPDATE fixture.action_quota SET paused=true WHERE account_hash IS NULL');
  await assert.rejects(request('action_reserve'),/ACTION_QUOTA_NOT_ENABLED/);
  await pool.query('UPDATE fixture.action_quota SET paused=false WHERE account_hash IS NULL');
  const reserved=await request('action_reserve');
  assert.equal(reserved.first_attempt,true);
  assert.deepEqual(await request('action_reserve'),{...reserved,first_attempt:false});
  await pool.query("UPDATE fixture.prepared_actions SET state='sent', source_version_sha256=$1, approval_sha256=$2",
    [hash('successor-version'),hash('successor-approval')]);
  assert.deepEqual(await request('action_reservation_read'),{...reserved,first_attempt:false});
  assert.equal(await request('action_reservation_read',{owner:{...principal,run_id:randomUUID()}}),null);
  assert.equal(await request('action_reservation_read',{input:{...input,source_version_sha256:hash('successor-version')}}),null);
  const {rows}=await pool.query('SELECT count(*)::int AS count FROM zenithjoy.managed_action_reservations');
  assert.equal(rows[0].count,1);
});
