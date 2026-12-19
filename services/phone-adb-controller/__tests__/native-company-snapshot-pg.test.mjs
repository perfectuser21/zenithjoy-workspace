import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import test from 'node:test';
import {runBusinessRequest} from '../native-business-dispatch.mjs';

const url = process.env.NATIVE_COMPANY_SNAPSHOT_TEST_URL;
const request = {operation:'company_snapshot',input:{}};

test('真实 PG 公司快照由两个独立 Workflow 使用，跨租户、过期及读取中撤权均拒绝', {skip:!url}, async () => {
  const {Pool} = createRequire(import.meta.url)(process.env.NATIVE_COMPANY_SNAPSHOT_TEST_PG || 'pg');
  const pool = new Pool({connectionString:url});
  const firstCompany = randomUUID(), secondCompany = randomUUID();
  const firstTenant = randomUUID(), secondTenant = randomUUID();
  const version = 4, line = 'new-tenant-line', policy = 'published-test';
  const makePolicy = label => ({
    policy_id:policy,
    routing:{line_key:line,profiles:['active-phone']},
    search_strategy:{terms:[label],token:'CONFIG_SECRET'},
    comment_scoring:{criteria:{A:label}},
    credentials:{admin:'CONFIG_NOT_EXPOSED'},
    platform_accounts:[
      {profile:'active-phone',device_serial:'the-device',douyin_id:label,enabled:true,verification_status:'verified',password:'ACCOUNT_NOT_EXPOSED'},
      {profile:'other-phone',device_serial:'other-device',douyin_id:'UNRELATED_ACCOUNT',enabled:true,verification_status:'verified',password:'ACCOUNT_NOT_EXPOSED'},
      {profile:'other-tenant',tenant_id:randomUUID(),device_serial:'foreign-device',douyin_id:'FOREIGN_ACCOUNT',enabled:true,verification_status:'verified'},
    ],
  });
  try {
    assert.equal((await pool.query('SELECT current_database() AS db')).rows[0].db,'zenithjoy');
    await pool.query(`CREATE SCHEMA zenithjoy;
      CREATE TABLE zenithjoy.tenant_company_profiles(company_id uuid, tenant_id uuid, config_version int, config_status text, runtime_config jsonb);
      CREATE TABLE zenithjoy.company_config_versions(company_id uuid, tenant_id uuid, version int, snapshot jsonb);`);
    for (const [company,tenant,label] of [[firstCompany,firstTenant,'仓库一'],[secondCompany,secondTenant,'复核二']]) {
      const runtime = makePolicy(label);
      const snapshot = {company_id:company,tenant_id:tenant,version,config_status:'enabled',
        wiki:{products:[{id:'public',description:label}],admin_mail:'PRIVATE_WIKI'},runtime_config:runtime};
      await pool.query('INSERT INTO zenithjoy.tenant_company_profiles VALUES($1,$2,$3,$4,$5)',[company,tenant,version,'enabled',runtime]);
      await pool.query('INSERT INTO zenithjoy.company_config_versions VALUES($1,$2,$3,$4)',[company,tenant,version,snapshot]);
    }

    for (const [workflow,company,tenant,label,field] of [
      ['inventory_review',firstCompany,firstTenant,'仓库一','search_strategy'],
      ['translation_review',secondCompany,secondTenant,'复核二','comment_scoring'],
    ]) {
      const principal = {tenant_id:tenant,task_id:randomUUID(),run_id:randomUUID(),machine_id:'fixture-mac'};
      const scope = {workflow,deadline:Date.now()+30000,resource:{
        native_company_snapshots:{[workflow]:{fields:['wiki.products','runtime_config.'+field]}},
        context:{line,company_id:company,tenant_id:tenant,profile:'active-phone',serial:'the-device',
          account:label,verification:{policy_id:policy,policy_version:version}},
      }};
      let live = true, reads = 0;
      const deps = {
        readScope:async (_principal,mode)=>{
          assert.deepEqual(mode,{deviceCapture:false,managedCompanySnapshot:true});
          return scope;
        },
        live:async ()=>{if (!live) throw Error('OWNER_REVOKED');},
        connect:async ()=>({query:(...args)=>{reads++;return pool.query(...args);},end:async()=>{}}),
        handlers:new Map(),
      };
      const call = (customPrincipal=principal, customRequest=request, customDependencies=deps) =>
        runBusinessRequest({principal:customPrincipal,request:customRequest},customDependencies);
      const result = await call();
      assert.equal(result.company_id,company);
      assert.equal(result.tenant_id,tenant);
      assert.equal(result.run_id,principal.run_id);
      assert.equal(result.policy_id,policy);
      assert.equal(result.version,version);
      assert.equal(result.runtime_config.routing.line_key,line);
      assert.equal(result.device_binding.douyin_id,label);
      assert.deepEqual(result.wiki,{products:[{id:'public',description:label}]});
      assert.deepEqual(Object.keys(result.runtime_config).sort(),[field,'routing'].sort());
      assert.doesNotMatch(JSON.stringify(result),/SECRET|NOT_EXPOSED|UNRELATED_ACCOUNT|PRIVATE_WIKI/);
      const grantedAccountIds = structuredClone(scope);
      grantedAccountIds.resource.native_company_snapshots[workflow].fields.push('runtime_config.platform_accounts');
      const idsResult = await call(principal,request,{...deps,readScope:async()=>grantedAccountIds});
      assert.deepEqual(idsResult.runtime_config.platform_accounts,[
        {douyin_id:label,enabled:true,verification_status:'verified'},
        {douyin_id:'UNRELATED_ACCOUNT',enabled:true,verification_status:'verified'},
      ]);
      assert.doesNotMatch(JSON.stringify(idsResult),/NOT_EXPOSED|FOREIGN_ACCOUNT|other-device/);
      const goodReads = reads;

      await assert.rejects(call({...principal,tenant_id:tenant===firstTenant?secondTenant:firstTenant}),/COMPANY_BINDING/);
      await assert.rejects(call(principal,{...request,input:{tenant_id:secondTenant}}),/INPUT_FIELDS/);
      await assert.rejects(call(principal,request,{...deps,readScope:async()=>({...scope,workflow:'unlisted'})}),/COMPANY_SNAPSHOT_GRANT/);
      await assert.rejects(call(principal,request,{...deps,readScope:async()=>({...scope,deadline:0})}),/DEADLINE/);
      assert.equal(reads,goodReads);
      const changing = structuredClone(scope);
      changing.resource.context.verification.policy_id = 'wrong-policy';
      await assert.rejects(call(principal,request,{...deps,readScope:async()=>changing}),/COMPANY_MISMATCH/);
      await assert.rejects(call(principal,request,{...deps,connect:async()=>({
        query:async(...args)=>{const rows=await pool.query(...args);live=false;return rows;},end:async()=>{},
      })}),/OWNER_REVOKED/);
      live = true;
      let readsScope = 0;
      await assert.rejects(call(principal,request,{...deps,readScope:async()=>++readsScope===3?changing:scope}),/SCOPE_CHANGED/);
    }
    assert.equal((await pool.query('SELECT count(*)::int AS count FROM zenithjoy.company_config_versions')).rows[0].count,2);
  } finally {
    await pool.end();
  }
});
