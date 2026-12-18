import test from'node:test';import assert from'node:assert/strict';
import {readFileSync}from'node:fs';
import {readFacts}from'../leadgen-foundation/checker-facts.mjs';
const context={assigned_workflow:'102',line:'fixture-line',company_id:'fixture-company',tenant_id:'fixture-tenant',tasks:{102:{task_id:'task',run_id:'run',run_tag:'run'}},verification:{102:{video_ids:['7709208240869657011']}}};
const request=(operation,args={})=>({identity:{task_id:'task',run_id:'run'},nonce:'fixture-nonce',context,operation,args});
function database(rows=[]){const calls=[];return{calls,readAuthority:async()=>context,loadPool:async()=>({connect:async()=>({query:async(sql,args)=>{calls.push({sql,args});return{rows:sql.includes('current_database()')?[{database:'fixture',schema:'public',role:'readonly',transaction_read_only:'on',snapshot_at:'fixture'}]:sql.startsWith('SELECT')?rows:[]};},release(){calls.push({release:true});}}),end:async()=>calls.push({end:true})})};}
test('raw scoped PG rows are returned without business verdict or changed-state filtering',async()=>{
 const rows=[{video_id:'7709208240869657011',judgment_status:'rejected',process_status:'unexpected',transcript:null}],db=database(rows);
 const out=await readFacts(request('pg.rows',{relation:'videos'}),db);
 assert.equal(out.status,'available');assert.deepEqual(out.facts.rows,rows);assert.equal(out.verified,undefined);assert.equal(out.outcome,undefined);assert.equal(out.checks,undefined);
 assert.equal(db.calls[0].sql,'BEGIN READ ONLY');assert.ok(db.calls.some(x=>x.sql==='ROLLBACK'));
 const q=db.calls.find(x=>x.sql?.includes('FROM zenithjoy.leadgen_videos'));assert.ok(q.args.includes('fixture-line'));assert.match(q.sql,/video_id=ANY/);assert.doesNotMatch(q.sql,/judgment_status\s*=/);
});
test('unknown operation, arbitrary SQL, foreign IDs and different task identity never open a connection',async()=>{
 for(const r of [request('pg.write'),request('pg.rows',{relation:'videos',sql:'DELETE FROM anything'}),request('pg.rows',{relation:'videos',ids:['other']}),{...request('pg.rows',{relation:'videos'}),identity:{task_id:'foreign',run_id:'run'}}]){
  const db=database();const out=await readFacts(r,db);assert.equal(out.status,'unavailable');assert.equal(db.calls.length,0);assert.equal(out.facts,null);
 }
});
test('scope uses parameters and database errors cannot become passed or leak connection details',async()=>{
 const db=database();db.loadPool=async()=>({connect:async()=>({query:async(sql)=>{db.calls.push(sql);if(sql.startsWith('SELECT'))throw Error('postgres://secret@example/db');return{rows:[]};},release(){}}),end:async()=>{}});
 const out=await readFacts(request('pg.rows',{relation:'comments'}),db);assert.equal(out.status,'unavailable');assert.equal(out.reason,'FACT_READ_UNAVAILABLE');assert.doesNotMatch(JSON.stringify(out),/secret|example/);assert.ok(db.calls.includes('ROLLBACK'));
});
test('provider only performs bound Brain GET and returns missing records as facts, not a business failure',async()=>{
 const calls=[];const deps={readAuthority:async()=>context,brainGet:async(endpoint)=>{calls.push(endpoint);return{task:{status:'failed'}};}};
 assert.equal((await readFacts(request('brain.get',{resource:'task'}),deps)).facts.task.status,'failed');assert.deepEqual(calls,['/tasks/task']);
 const bad=await readFacts(request('brain.get',{resource:'task',task_id:'foreign'}),deps);assert.equal(bad.status,'unavailable');assert.equal(calls.length,1);
});
test('native and CRM providers cannot be used to navigate, send or nominate an arbitrary URL',async()=>{
 const calls=[],deps={readAuthority:async()=>context,nativeRead:async()=>{calls.push('native');return{foreground_package:'fixture',local_lock:{lock:'held'}};},feishuGet:async()=>{calls.push('crm');return{};}};
 assert.equal((await readFacts(request('native.read'),deps)).status,'available');
 for(const r of [request('native.read',{command:'tap'}),request('feishu.get',{url:'https://attacker.invalid'}),request('feishu.get',{record_id:'arbitrary'})])assert.equal((await readFacts(r,deps)).status,'unavailable');
 assert.deepEqual(calls,['native']);
});
test('the CRM transport only permits fixed-origin GET and the fixed authentication endpoint',async()=>{
 const {readOnlyCrmFetch}=await import('../leadgen-foundation/checker-facts-runtime.mjs');
 for(const [url,method]of [['https://attacker.invalid/open-apis/records','GET'],['https://open.feishu.cn/open-apis/records','POST'],['https://open.feishu.cn/open-apis/records','DELETE'],['https://user:pass@open.feishu.cn/open-apis/records','GET']])assert.throws(()=>readOnlyCrmFetch(url,{method}),/FACT_RUNTIME_UNAVAILABLE/);
 const old=globalThis.fetch,calls=[];globalThis.fetch=async(url,options)=>{calls.push({url,options});return{ok:true};};
 try{await readOnlyCrmFetch('https://open.feishu.cn/open-apis/bitable/v1/apps/f/tables/t/records/r');assert.equal(calls[0].options.redirect,'error');assert.ok(calls[0].options.signal);}finally{globalThis.fetch=old;}
});

test('authority is required and merged output cannot replace frozen tenant, scope or credential paths',async()=>{
 for(const changed of [{line:'foreign'},{credentials:{database:'/tmp/attacker'}},{runtime_root:'/tmp/attacker'},{verification:{102:{video_ids:['foreign']}}},{input_provenance:{producer:{task_id:'foreign'}}}]){
  const db=database();const r={...request('pg.rows',{relation:'videos'}),context:{...context,...changed}};
  const out=await readFacts(r,db);assert.equal(out.status,'unavailable');assert.equal(db.calls.length,0);
 }
 const db=database();delete db.readAuthority;assert.equal((await readFacts(request('pg.rows',{relation:'videos'}),db)).status,'unavailable');assert.equal(db.calls.length,0);
});

test('103 bound comments resolve original video facts without eligibility filters',async()=>{
 const db=database([{transcript:'original words'}]);const c={...context,assigned_workflow:'103',tasks:{103:context.tasks[102]},verification:{103:{comment_ids:['00000000-0000-4000-8000-000000000001']}}};db.readAuthority=async()=>c;
 const out=await readFacts({...request('pg.rows',{relation:'videos'}),context:c},db);
 assert.equal(out.status,'available');const q=db.calls.find(x=>x.sql?.includes('FROM zenithjoy.leadgen_videos'));assert.match(q.sql,/leadgen_comments/);assert.match(q.sql,/source_video_url/);assert.ok(q.args.some(x=>Array.isArray(x)&&x.includes(c.verification[103].comment_ids[0])));assert.doesNotMatch(q.sql,/judgment_status\s*=/);
});
test('current company configuration remains visible before a run snapshot exists',async()=>{
 const db=database([{config_status:'disabled',config_version:34}]);
 const out=await readFacts(request('pg.rows',{relation:'company'}),db);assert.equal(out.status,'available');assert.equal(out.facts.rows[0].config_status,'disabled');
 const q=db.calls.find(x=>x.sql?.includes('tenant_company_profiles'));assert.deepEqual(q.args,['fixture-company','fixture-tenant']);assert.doesNotMatch(q.sql,/config_status\s*=/);
});
test('company account evidence points to actual nested fields without a business verdict', async () => {
  const fields = [
    'rows.company_id',
    'rows.tenant_id',
    'rows.config_status',
    'rows.runtime_config.routing.line_key',
    'rows.runtime_config.platform_accounts.platform',
    'rows.runtime_config.platform_accounts.profile',
    'rows.runtime_config.platform_accounts.device_serial',
    'rows.runtime_config.platform_accounts.douyin_id',
    'rows.runtime_config.platform_accounts.enabled',
    'rows.runtime_config.platform_accounts.verification_status',
  ];
  const { profile } = JSON.parse(readFileSync(new URL('../leadgen-foundation/profiles/101.json', import.meta.url), 'utf8'));
  const { description } = profile.skill_runtime.activities.preflight.checker.evidence.provider;
  for (const field of fields) assert.ok(description.includes(field), field);
  const account = {
    platform: 'douyin', profile: 'scope-profile', device_serial: 'scope-device', douyin_id: 'scope-account',
    enabled: true, verification_status: 'verified',
  };
  const selected = {
    company_id: context.company_id, tenant_id: context.tenant_id, config_status: 'enabled',
    runtime_config: { routing: { line_key: context.line }, platform_accounts: [account] },
  };
  const row = structuredClone(selected);
  row.runtime_config.platform_accounts[0].source_evidence = 'unrequested';
  row.runtime_config.other = 'unrequested';
  const db = database([row]);
  const result = await readFacts(request('pg.rows', { relation: 'company', fields }), db);
  assert.equal(result.status, 'available');
  assert.deepEqual(result.facts, { rows: [selected] });
  assert.equal(result.outcome, undefined);
  const query = db.calls.find(call => call.sql.includes('tenant_company_profiles'));
  assert.deepEqual(query.args, [context.company_id, context.tenant_id]);
});
test('PG evidence records actual connection identity and transaction read-only state',async()=>{
 const db=database();const out=await readFacts(request('pg.rows',{relation:'videos'}),db);
 assert.ok(db.calls.some(x=>x.sql?.includes('current_database()')&&x.sql.includes('transaction_read_only')));assert.ok(Object.hasOwn(out.facts,'connection'));
});
test('qualification origin uses bound PG identity rather than caller supplied run or path',async()=>{
 const db=database([{video_id:'7709208240869657011',judgment_config:{run_id:'22222222-2222-4222-8222-222222222222'}}]),calls=[];
 db.originRead=async(c,run,video)=>{calls.push({c,run,video});return{origin:{run_id:run,video_id:video},visual_evidence_read:false};};
 const out=await readFacts(request('qualification.origin',{video_id:'7709208240869657011'}),db);assert.equal(out.status,'available');assert.equal(calls.length,1);assert.equal(calls[0].run,'22222222-2222-4222-8222-222222222222');
 for(const args of [{video_id:'foreign'},{video_id:'7709208240869657011',run_id:'forged'},{video_id:'7709208240869657011',path:'/tmp/forged'}])assert.equal((await readFacts(request('qualification.origin',args),db)).status,'unavailable');assert.equal(calls.length,1);
});
test('qualification origin projects the original ASR response without including its full recognition body',async()=>{
 const videoId='7709208240869657011',runId='22222222-2222-4222-8222-222222222222';
 const db=database([{video_id:videoId,judgment_config:{run_id:runId}}]);
 const document={sha256:'fixture-response',data:{http_status:200,body:{output:{text:'recognized',sentence:['verbose']}}}};
 db.originRead=async(_context,run,video)=>({origin:{run_id:run,video_id:video},documents:{'asr-response.json':document}});
 const args={video_id:videoId,document:'asr-response.json',fields:['origin.run_id','document.sha256','document.data.http_status','document.data.body.output.text']};
 const out=await readFacts(request('qualification.origin',args),db);
 assert.equal(out.status,'available');
 assert.deepEqual(out.facts,{origin:{run_id:runId},document:{sha256:document.sha256,data:{http_status:200,body:{output:{text:'recognized'}}}}});
 const full=await readFacts(request('qualification.origin',{video_id:videoId}),db);
 assert.deepEqual(full.facts.documents['asr-response.json'],document);
 for(const document of ['../asr-response.json','unregistered.json',null]){
  const calls=db.calls.length;
  assert.equal((await readFacts(request('qualification.origin',{...args,document}),db)).status,'unavailable');
  assert.equal(db.calls.length,calls);
 }
});
test('media metadata names are bounded to this run and cannot launch caller commands',async()=>{
 const calls=[],deps={readAuthority:async()=>context,mediaRead:async(c,name)=>{calls.push(name);return{metadata:{streams:[]}};}};
 assert.equal((await readFacts(request('media.inspect',{name:'run-v7709208240869657011.wav'}),deps)).status,'available');
 for(const args of [{name:'foreign.wav'},{name:'run/../clip.wav'},{name:'run-clip.wav',command:'arbitrary'}])assert.equal((await readFacts(request('media.inspect',args),deps)).status,'unavailable');assert.equal(calls.length,1);
});


test('current run progress exposes activity starts and terminal status without model usage or verdicts',async()=>{
 const identity={task_id:'task',run_id:'run'};
 const deps={readAuthority:async()=>context,readLedger:async bound=>{
  assert.deepEqual(bound,identity);
  return {identity,calls:[{role:'checker',activity_key:'preflight',status:'completed'},
   {role:'activity',activity_key:'cleanup',action_id:'action',status:'prepared',dispatch_status:'unknown',started_at_ms:123,usage:{internal:42}}],
   attempts:[],observations:[{activity_key:'preflight',kind:'checker',phase:'start',status:'blocked',started_at_ms:100}]};
 }};
 const answer=await readFacts(request('run.progress'),deps);
 assert.equal(answer.status,'available');
 assert.deepEqual(answer.facts.activity_calls,[{activity_key:'cleanup',action_id:'action',status:'prepared',dispatch_status:'unknown',started_at_ms:123}]);
 assert.equal(answer.facts.observations[0].activity_key,'preflight');
 assert.doesNotMatch(JSON.stringify(answer),/usage|internal|verdict/);
 const bad={...deps,readLedger:async()=>({identity:{task_id:'foreign',run_id:'run'},calls:[],attempts:[],observations:[]})};
 assert.equal((await readFacts(request('run.progress'),bad)).status,'unavailable');
 assert.equal((await readFacts(request('run.progress',{run_id:'foreign'}),deps)).status,'unavailable');
});

test('run identity proves the same independently persisted Foundation Run without forwarding its full payload',async()=>{
 const identity={task_id:'task',run_id:'run'}, calls=[];
 const assigned={...identity,input:{run_tag:'run'},definition:{workflow_id:'workflow',release_id:'release',workflow_definition_version_id:'definition'},
  run:{...identity,input:{run_tag:'run'}},runtime:{command_secret:'not-for-the-checker'}};
 const deps={readAuthority:async()=>context,brainGet:async endpoint=>{
  calls.push(endpoint);
  return {task:{id:'task',status:'in_progress',payload:{private_configuration:'must-not-forward'},result:{foundation_runner:assigned}}};
 }};
 const receipt=await readFacts(request('run.identity'),deps);
 assert.equal(receipt.status,'available');
 assert.deepEqual(receipt.facts,{...identity,run_tag:'run',task_status:'in_progress',workflow_id:'workflow',release_id:'release',workflow_definition_version_id:'definition'});
 assert.deepEqual(calls,['/tasks/task']);
 assert.equal((await readFacts(request('run.identity',{task_id:'foreign'}),deps)).status,'unavailable');
 assert.equal(calls.length,1);
 assigned.run.run_id='foreign';
 assert.equal((await readFacts(request('run.identity'),deps)).status,'unavailable');
});

test('the frozen receipt inventory keeps a real source path and unknown action without exposing arguments',async()=>{
 const {listHostReceipts}=await import('../leadgen-foundation/checker-facts-runtime.mjs');
 const {mkdtempSync,mkdirSync,writeFileSync,rmSync,realpathSync,symlinkSync}=await import('node:fs');
 const {join}=await import('node:path'), {tmpdir}=await import('node:os');
 const root=realpathSync(mkdtempSync(join(tmpdir(),'checker-receipts-'))), directory=join(root,'receipts');
 try{
  mkdirSync(directory,{mode:0o700});
  const identity={task_id:'task',run_id:'run',run_tag:'run'};
  const create=(name,target=identity)=>writeFileSync(join(directory,name),JSON.stringify({binding:{identity:target,activity:'preflight',kind:'phone',
   args:['account-current','sensitive-argument']},state:'unknown',started_at:123.45,result:null}),{mode:0o600});
  create('account-current.json');
  const video={video_id:'7710615005992914210',private_value:'never exposed'};
  writeFileSync(join(directory,'discover-video.json'),JSON.stringify({
   binding:{identity,activity:'collect_videos',kind:'business',args:[JSON.stringify({op:'discover_video',video})]},
   state:'terminal',started_at:125,result:{exit_code:0}
  }),{mode:0o600});
  writeFileSync(join(directory,'cv-filters-original.json'),JSON.stringify({args:['search-time-layer'],exit_code:0,stdout:'live evidence',stderr:''}),{mode:0o644});
  writeFileSync(join(directory,'cv-video-handoff.json'),JSON.stringify([{video_id:'1234567890123456',author:'原作者'}]),{mode:0o644});
  const items=listHostReceipts(root,identity);
  assert.deepEqual(items,[{path:'receipts/account-current.json',activity:'preflight',kind:'phone',operation:'account-current',state:'unknown',started_at:123.45},
   {path:'receipts/discover-video.json',activity:'collect_videos',kind:'business',operation:'discover_video',video_id:video.video_id,state:'terminal',started_at:125,exit_code:0}]);
  create('foreign.json',{...identity,run_id:'foreign'});
  assert.throws(()=>listHostReceipts(root,identity),/FACT_RUNTIME_UNAVAILABLE/);
  rmSync(join(directory,'foreign.json'));
  symlinkSync(join(directory,'account-current.json'),join(directory,'alias.json'));
  assert.throws(()=>listHostReceipts(root,identity),/FACT_RUNTIME_UNAVAILABLE/);
 }finally{rmSync(root,{recursive:true,force:true});}
});

test('fact selection retains exact PG row values and drops unrelated large fields', async () => {
  const rows = [{video_id:'first', updated_at:'2026-11-20T08:10:00Z', transcript:null, discovery_metrics:'x'.repeat(100000)},
    {video_id:'second', updated_at:'2026-11-20T08:11:00Z', transcript:'words', discovery_metrics:'y'.repeat(100000)}];
  const db = database(rows);
  const out = await readFacts(request('pg.rows', {relation:'videos', fields:['rows.video_id','rows.updated_at','rows.transcript','rows.discovery_metrics.another_field','connection.transaction_read_only']}), db);
  assert.equal(out.status, 'available');
  assert.deepEqual(out.facts, {connection:{transaction_read_only:'on'}, rows:rows.map(({video_id,updated_at,transcript})=>({video_id,updated_at,transcript}))});
  assert.equal(db.calls[0].sql, 'BEGIN READ ONLY');
  assert.ok(db.calls.some(c=>c.sql==='ROLLBACK'));
});

test('fact selection retains nested approved task input without returning the contract blob', async () => {
  const input = {business:{scope:{video_ids:['a']}}};
  const deps = {readAuthority:async()=>context, brainGet:async()=>({task:{id:'task', result:{foundation_runner:{run:{input, contract:'x'.repeat(100000)}}}}})};
  const out = await readFacts(request('brain.get', {resource:'task',fields:['task.id','task.result.foundation_runner.run.input']}), deps);
  assert.deepEqual(out.facts, {task:{id:'task',result:{foundation_runner:{run:{input}}}}});
});

test('invalid field selectors and foreign authority do not reach a source', async () => {
  const db = database();
  for(const fields of [[], 'rows', ['rows.__proto__.secret'], ['rows.constructor.name'], ['rows.*'], ['rows[0].video_id']]) {
    assert.equal((await readFacts(request('pg.rows',{relation:'videos',fields}),db)).status,'unavailable');
  }
  assert.equal((await readFacts({...request('pg.rows',{relation:'videos',fields:['rows.video_id']}),identity:{task_id:'foreign',run_id:'run'}},db)).status,'unavailable');
  assert.deepEqual(db.calls,[]);
});

test('PG evidence retries one transient failure with an identical query in a fresh read-only transaction', async () => {
 const calls = [], expected = [{video_id:'7709208240869657011',comment_count:0}];
 let pools = 0;
 const db = {
  readAuthority: async () => context,
  loadPool: async () => {
   const pool = ++pools;
   return {
    connect: async () => ({
     async query(sql, values) {
      calls.push({pool, sql, values});
      if (sql.includes('current_database()')) return {rows:[{transaction_read_only:'on',snapshot_at:'fixture'}]};
      if (sql.includes('FROM zenithjoy.leadgen_videos')) {
       if (pool === 1) throw Object.assign(Error('connection interrupted'), {code:'ECONNRESET'});
       return {rows:expected};
      }
      return {rows:[]};
     },
     release: () => calls.push({pool, sql:'release'}),
    }),
    end: async () => calls.push({pool, sql:'end'}),
   };
  },
 };
 const out = await readFacts(request('pg.rows',{relation:'videos',fields:['rows.video_id','rows.comment_count']}), db);
 assert.equal(out.status, 'available');
 assert.deepEqual(out.facts.rows, expected);
 const queries = calls.filter(call => call.sql.includes('FROM zenithjoy.leadgen_videos'));
 assert.equal(queries.length, 2);
 assert.deepEqual(queries[0].values, queries[1].values);
 assert.equal(queries[0].sql, queries[1].sql);
 for (const pool of [1, 2]) {
  const stages = calls.filter(call => call.pool === pool).map(call => call.sql);
  assert.equal(stages[0], 'BEGIN READ ONLY');
  assert.deepEqual(stages.slice(-3), ['ROLLBACK','release','end']);
 }
 assert.ok(calls.findIndex(call => call.pool === 1 && call.sql === 'end') < calls.findIndex(call => call.pool === 2));
});

for (const scenario of [
 {name:'repeated transport timeout', code:undefined, message:'Connection terminated due to connection timeout', expected:'pg_connect_connection_timeout', pools:2},
 {name:'nontransient authorization error', code:'28P01', message:'postgres://secret@example/forbidden', expected:'pg_connect_28p01', pools:1},
]) {
 test(`PG evidence keeps ${scenario.name} unavailable and exposes only safe diagnostics`, async () => {
  let pools = 0, closed = 0;
  const db = {
   readAuthority: async () => context,
   loadPool: async () => {
    pools++;
    return {
     connect: async () => { throw Object.assign(Error(scenario.message), {code:scenario.code}); },
     end: async () => { closed++; },
    };
   },
  };
  const out = await readFacts(request('pg.rows',{relation:'videos'}), db);
  assert.equal(out.status, 'unavailable');
  assert.equal(out.facts, null);
  assert.equal(out.reason, scenario.expected);
  assert.equal(pools, scenario.pools);
  assert.equal(closed, scenario.pools);
  assert.doesNotMatch(JSON.stringify(out), /secret|example|forbidden/);
 });
}

test('PG evidence keeps a failed pool close unavailable and never starts an overlapping retry', async () => {
 let pools = 0;
 const db = {
  readAuthority: async () => context,
  loadPool: async () => {
   pools++;
   return {
    connect: async () => { throw Object.assign(Error('connection timeout'), {code:'ETIMEDOUT'}); },
    end: async () => { throw Object.assign(Error('pool closure unconfirmed'), {code:'ECONNRESET'}); },
   };
  },
 };
 const out = await readFacts(request('pg.rows',{relation:'videos'}), db);
 assert.equal(out.status, 'unavailable');
 assert.equal(out.reason, 'pg_close_econnreset');
 assert.equal(pools, 1);
});

test('PG evidence does not start a retry after the 20-second launch window', async (t) => {
 let pools = 0;
 t.mock.method(performance, 'now', () => pools ? 20_000 : 0);
 const out = await readFacts(request('pg.rows',{relation:'videos'}), {
  readAuthority: async () => context,
  loadPool: async () => {
   pools++;
   return {
    connect: async () => { throw Object.assign(Error('connection timeout'), {code:'ETIMEDOUT'}); },
    end: async () => {},
   };
  },
 });
 assert.equal(out.status, 'unavailable');
 assert.equal(out.reason, 'pg_connect_etimedout');
 assert.equal(pools, 1);
});

for (const rowError of [false, true]) {
 test(`PG evidence safely handles rollback failure after a ${rowError ? 'failed' : 'successful'} read`, async () => {
  let pools = 0;
  const closed = [];
  const out = await readFacts(request('pg.rows',{relation:'videos'}), {
   readAuthority: async () => context,
   loadPool: async () => {
    const attempt = ++pools;
    return {
     connect: async () => ({
      async query(sql) {
       if (sql === 'ROLLBACK' && attempt === 1) throw Object.assign(Error('disconnected'), {code:'ECONNRESET'});
       if (sql.includes('current_database()')) return {rows:[{transaction_read_only:'on'}]};
       if (sql.startsWith('SELECT')) {
        if (rowError) throw Object.assign(Error('permission denied'), {code:'42501'});
        return {rows:[{snapshot:attempt}]};
       }
       return {rows:[]};
      },
      release(error) {
       if (attempt === 1) assert.ok(error instanceof Error);
      },
     }),
     end: async () => { closed.push(attempt); },
    };
   },
  });
  if (rowError) {
   assert.equal(out.status, 'unavailable');
   assert.equal(out.reason, 'pg_rows_42501');
   assert.deepEqual(closed, [1]);
  } else {
   assert.equal(out.status, 'available');
   assert.deepEqual(out.facts.rows, [{snapshot:2}]);
   assert.deepEqual(closed, [1, 2]);
  }
 });
}
