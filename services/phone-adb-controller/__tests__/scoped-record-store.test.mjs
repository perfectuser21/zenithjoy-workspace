import assert from 'node:assert/strict';
import test from 'node:test';
import {digest} from '../registered-activity/binding.mjs';
import {importRecordReceipts,readManagedReceipt} from '../registered-activity/record-receipts.mjs';
import {bindRecordEvidence} from '../registered-activity/record-evidence.mjs';
import {createRecordTools} from '../registered-activity/record-store-tools.mjs';
import {createScopedRecordStore} from '../registered-activity/scoped-record-store.mjs';

const policy = {
  relation: 'inventory.items',
  scope: { account_id: 'account' },
  key: ['sku'],
  fields: ['label'],
};

test('record storage binds account and accepts only declared fields', async () => {
  const queries = [];
  const db = {async query(sql, params) {
    queries.push({sql, params});
    return {rows: [{account_id: 'acct-1', sku: 'A-1', label: "Bob's item"}]};
  }};
  const store = createScopedRecordStore(db, policy, {account: 'acct-1'});
  const values = {sku: 'A-1', label: "Bob's item"};
  assert.deepEqual(await store.insert(values), {
    inserted: true,
    row: {account_id: 'acct-1', ...values},
  });
  assert.deepEqual(queries[0].params, ['acct-1', 'A-1', "Bob's item"]);
  assert.match(queries[0].sql, /ON CONFLICT \("account_id", "sku"\) DO NOTHING/);
  assert.ok(!queries[0].sql.includes("Bob's item"));
  await assert.rejects(store.insert({...values, account_id: 'acct-2'}), /record_fields/);
  await assert.rejects(store.read({sku: 'A-1', account_id: 'acct-2'}), /record_fields/);
  assert.equal(queries.length, 1);
});

test('unique conflicts read the existing row without writing over it', async () => {
  const queries = [];
  const db = {async query(sql, params) {
    queries.push({sql, params});
    return {rows: queries.length === 1 ? [] : [{account_id: 'acct-1', sku: 'A-1', label: 'original'}]};
  }};
  const store = createScopedRecordStore(db, policy, {account: 'acct-1'});
  assert.deepEqual(await store.insert({sku: 'A-1', label: 'changed'}), {
    inserted: false,
    row: {account_id: 'acct-1', sku: 'A-1', label: 'original'},
  });
  assert.deepEqual(queries[1].params, ['acct-1', 'A-1']);
  assert.match(queries[1].sql, /WHERE "account_id" = \$1 AND "sku" = \$2/);
  assert.throws(() => createScopedRecordStore(db, {...policy, relation: 'inventory.items;drop'}, {account: 'acct-1'}), /record_identifier/);
  assert.throws(() => createScopedRecordStore(db, policy, {}), /record_scope/);
});

test('the Activity tool uses the frozen destination and the bound tenant', async () => {
  const taskId = '12345678-aaaa-4bbb-8ccc-0123456789ab';
  const runId = '12345678-dddd-4bbb-8ccc-0123456789ab';
  const companyId = '12345678-eeee-4bbb-8ccc-0123456789ab';
  const tenantId = '12345678-ffff-4bbb-8ccc-0123456789ab';
  const scopedPolicy = {...policy, scope: {account_id: 'tenant_id'}};
  const context = {line: 'yuesheng', company_id: companyId, tenant_id: tenantId,
    verification: {policy_id: 'p1', policy_version: 1}};
  const binding = {task_id: taskId, run_id: runId, deadline_ms: Date.now() + 30000, workflow: 'stock',
    resource: {context}, record_stores: {check_stock: {policy: scopedPolicy, operations: ['insert']}}};
  const calls = [], db = {end: async () => {}, async query(sql, params) {
    calls.push({sql, params});
    if (sql.includes('current_database()')) {
      return {rows: [{db: 'zenithjoy', company_id: companyId, tenant_id: tenantId, version: 1, policy_id: 'p1'}]};
    }
    return {rows: [{account_id: tenantId, sku: 'stock-1', label: 'in stock'}]};
  }};
  const invoke = createRecordTools({loadPool: async () => db});
  const request = {kind: 'record_insert', activityKey: 'check_stock',
    args: ['{"sku":"stock-1","label":"in stock"}'], binding, identity: {task_id: taskId, run_id: runId}};
  assert.equal((await invoke(request)).inserted, true);
  assert.deepEqual(calls[1].params, [tenantId, 'stock-1', 'in stock']);
  assert.equal((await invoke({...request, activityKey:'other'})).inserted,true);
  binding.record_stores.second = structuredClone(binding.record_stores.check_stock);
  await assert.rejects(invoke({...request, activityKey:'other'}),/record_resource_required/);
  const select = resource => [JSON.stringify({record_resource:resource, payload:JSON.parse(request.args[0])})];
  assert.equal((await invoke({...request,activityKey:'other',args:select('check_stock')})).inserted,true);
  await assert.rejects(invoke({...request,activityKey:'other',args:select('unknown')}),/record_grant/);
  await assert.rejects(invoke({...request, kind: 'record_read'}), /record_grant/);
  await assert.rejects(invoke({...request, args: ['{"sku":"stock-1","label":"in stock","relation":"anything"}']}), /record_fields/);
});

test('the evidence-bound writer derives provenance from the owned artifact and run', async () => {
  const run = {task_id: 'task-a', run_id: 'run-a'};
  const evidencePolicy = {column: 'observation', formats: {xml: 'phone_tree', png: 'phone_screenshot'}};
  const bytes = Buffer.from('<hierarchy/>');
  const {createHash} = await import('node:crypto');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const capture = {format: 'xml', sha256, bytes, action_name: 'detail', activity_key: 'collect', ...run};
  const input = {evidence: {action: 'detail', format: 'xml'},
    record: {sku: 'one', observation: {title: 'first item'}}};
  const output = bindRecordEvidence(input, evidencePolicy, {
    binding: run, activityKey: 'collect',
    readArtifact: () => capture,
    readHistory: () => [{kind: 'phone_tree', stage: 'completed', action_name: 'detail', artifact: capture}],
  });
  assert.equal(output.observation.title, 'first item');
  assert.equal(output.observation.evidence.sha256, sha256);
  assert.equal(output.observation.run_id, 'run-a');
  assert.match(output.observation.digest, /^[a-f0-9]{64}$/);
  assert.throws(() => bindRecordEvidence({...input, record: {sku: 'one', observation: {run_id:'other'}}},
    evidencePolicy, {binding:run, activityKey:'collect'}), /record_evidence_reserved/);
  assert.throws(() => bindRecordEvidence(input, evidencePolicy, {
    binding: run, activityKey: 'collect', readArtifact: () => capture, readHistory: () => [],
  }), /record_evidence_source/);
});

test('a guarded update cannot overwrite a row that moved since the Agent read it', async () => {
  const statements = [];
  const row = {account_id: 'acct-1', sku: 'A-1', label: 'new', phase: 'claimed'};
  const db = {async query(sql, params) {
    statements.push({sql, params});
    return {rows: sql.startsWith('UPDATE') ? [] : [row]};
  }};
  const store = createScopedRecordStore(db, {
    ...policy,
    read_only_fields: ['phase'],
    update: {fields: ['label'], expected: ['label', 'phase']},
  }, {account: 'acct-1'});
  assert.equal(typeof store.update, 'function');
  assert.deepEqual(await store.update({
    key: {sku: 'A-1'}, expected: {label: 'old', phase: null}, changes: {label: 'proposed'},
  }), {updated: false, row});
  assert.deepEqual(statements[0].params, ['acct-1', 'A-1', 'old', null, 'proposed']);
  assert.match(statements[0].sql, /SET "label" = \$5 WHERE "account_id" = \$1 AND "sku" = \$2 AND "label" IS NOT DISTINCT FROM \$3 AND "phase" IS NOT DISTINCT FROM \$4/);
  await assert.rejects(store.update({
    key: {sku: 'A-1'}, expected: {label: 'old', phase: null}, changes: {phase: 'free'},
  }), /record_fields/);
  await assert.rejects(store.update({
    key: {sku: 'A-1'}, expected: {label: 'old'}, changes: {label: 'proposed'},
  }), /record_fields/);
  assert.equal(statements.length, 2);
});

test('the release-declared grant takes precedence over host-side defaults', async () => {
  const invoke = createRecordTools({loadPool: async () => assert.fail('an ungranted operation reached the DB')});
  const grant = {policy, operations: ['read']};
  const binding = {workflow: 'stock', record_stores: {check_stock: grant}, resource: {
    record_stores: {stock: {check_stock: {policy, operations: ['insert']}}},
  }};
  await assert.rejects(invoke({binding, activityKey: 'check_stock', kind: 'record_insert'}), /record_grant/);
});

test('insert-only host fields come from the trusted context or contract', async () => {
  const requests = [];
  const db = {async query(sql, params) {
    requests.push({sql, params});
    return {rows: [{account_id: 'acct-1', sku: 'A-1', label: 'new', batch: 'current-run', phase: 'fresh'}]};
  }};
  const store = createScopedRecordStore(db, {...policy,
    fixed_fields: {batch: {context: 'run_id'}, phase: {value: 'fresh'}},
    update: {fields: ['label'], expected: ['phase']},
  }, {account: 'acct-1', run_id: 'current-run'});
  await store.insert({sku: 'A-1', label: 'new'});
  assert.deepEqual(requests[0].params, ['acct-1', 'A-1', 'new', 'current-run', 'fresh']);
  await assert.rejects(store.insert({sku: 'A-1', label: 'new', phase: 'claimed'}), /record_fields/);
  await assert.rejects(store.update({key: {sku: 'A-1'}, expected: {phase: 'fresh'}, changes: {batch: 'elsewhere'}}), /record_fields/);
  assert.equal(requests.length, 1);
});

test('the frozen lease transition derives the new owner and protects the old owner', async () => {
  const statements=[];
  const db={async query(sql,params){
    statements.push({sql,params});
    return {rows:[{account_id:'tenant',sku:'A-1',label:'label',phase:'claimed:run-1',owner:'run-1'}]};
  }};
  const lease={...policy,fixed_fields:{phase:{value:'ready'},owner:{value:null}},update:{
    fields:[],expected:['phase','owner'],
    set:{phase:{context:'run_id',prefix:'claimed:'},owner:{context:'run_id'}},
    allowed:[{phase:[{value:'ready'}],owner:[{value:null}]}],
  }};
  const store=createScopedRecordStore(db,lease,{account:'tenant',run_id:'run-1'});
  const key={sku:'A-1'};
  await assert.rejects(store.update({key,expected:{phase:'claimed:other',owner:'other'},changes:{}}),/record_transition/);
  await assert.rejects(store.update({key,expected:{phase:'ready',owner:null},changes:{owner:'forged'}}),/record_fields/);
  assert.deepEqual((await store.update({key,expected:{phase:'ready',owner:null},changes:{}})).row.owner,'run-1');
  assert.deepEqual(statements[0].params,['tenant','A-1','ready',null,'claimed:run-1','run-1']);
  assert.equal(statements.length,1);
});

test('declared receipt imports bind the transcript and reject Agent-supplied substitutes', async () => {
  const declaration={audio:{kind:'asr_transcribe',fields:{
    transcript:['text'], 'judgment_config.transcript_sha256':['transcript_sha256'],
    'judgment_config.receipt_sha256':'receipt_sha256',
  }}};
  const changes={judgment_config:{verdict:'matched'},judgment_status:'matched'};
  const calls=[];
  const read=selector=>{
    calls.push(selector);
    return {result:{text:'trusted words',transcript_sha256:'1'.repeat(64)},sha256:'2'.repeat(64)};
  };
  const receipts={audio:'original-asr'};
  const request={activityKey:'qualify'};
  assert.deepEqual(importRecordReceipts(changes,receipts,declaration,request,read),{
    transcript:'trusted words', judgment_status:'matched',
    judgment_config:{verdict:'matched',transcript_sha256:'1'.repeat(64),receipt_sha256:'2'.repeat(64)},
  });
  assert.deepEqual(calls,[{activityKey:'qualify',actionName:'original-asr',kind:'asr_transcribe'}]);
  assert.throws(()=>importRecordReceipts({...changes,transcript:'forged'},receipts,declaration,request,read),/record_receipt_reserved/);
  assert.throws(()=>importRecordReceipts(changes,{audio:'original-asr',extra:'other'},declaration,request,read),/record_receipt_input/);
});

test('native receipt projection accepts the expected kind and intact backend output', () => {
  const name = 'native:3c176700-e116-4d4d-842d-2fa516a558ec';
  const result = {text:'original transcript'};
  const sha256 = digest(JSON.stringify(result));
  const receipt = {reference:name,kind:'asr_transcribe',result,sha256};
  const read = readManagedReceipt({audio:receipt});
  assert.equal(read({actionName:name,kind:'asr_transcribe'}).result.text, result.text);
  assert.throws(() => read({actionName:name,kind:'company_snapshot'}), /record_receipt_scope/);
  assert.throws(() => read({actionName:'unknown',kind:'asr_transcribe'}), /record_receipt_scope/);
  result.text = 'substituted';
  assert.throws(() => read({actionName:name,kind:'asr_transcribe'}), /record_receipt_scope/);
});

test('record quota validates a new insert inside the same transaction and lets a replay read back', async () => {
  const statements=[];
  const existing={account_id:'acct-1',sku:'A-1',label:'original',batch:'current'};
  let replay=false, released=0;
  const connection={release(){released++;},async query(sql,params){
    statements.push({sql,params});
    if(sql.startsWith('SELECT "account_id"'))return {rows:replay?[existing]:[]};
    if(sql.includes('count(*)'))return {rows:[{count:1}]};
    return {rows:[]};
  }};
  const db={connect:async()=>connection};
  const store=createScopedRecordStore(db,{...policy,
    fixed_fields:{batch:{context:'run_id'}}, quota:{field:'batch', maximum_context:'limit', ceiling:100},
  },{account:'acct-1',run_id:'current',limit:1});
  await assert.rejects(store.insert({sku:'A-2',label:'new'}),/record_quota_exhausted/);
  assert.equal(statements[0].sql,'BEGIN');
  assert.match(statements[1].sql,/pg_advisory_xact_lock/);
  assert.deepEqual(statements[3].params,['acct-1','current']);
  assert.equal(statements.at(-1).sql,'ROLLBACK');
  assert.equal(released,1);
  replay=true;
  const result=await store.insert({sku:'A-1',label:'changed'});
  assert.deepEqual(result,{inserted:false,row:existing});
  assert.equal(statements.at(-1).sql,'COMMIT');
  assert.equal(released,2);
});

test('an insert locks its declared prerequisite row and fails if the predecessor has moved', async () => {
  const reads=[];
  let available=false;
  const connection={release(){},async query(sql,params){
    reads.push({sql,params});
    if(sql.startsWith('SELECT 1'))return {rows:available?[{ok:1}]:[]};
    if(sql.startsWith('INSERT '))return {rows:[{account_id:'tenant',sku:'A1',label:'ok'}]};
    return {rows:[]};
  }};
  const store=createScopedRecordStore({connect:async()=>connection},{
    ...policy,
    prerequisite:{relation:'inventory.jobs', match:{
      account_id:{context:'account'}, job:{path:['task','job']}, state:{context:'run_id',prefix:'held:'},
    }},
  },{account:'tenant',task:{job:'job-1'},run_id:'run-1'});
  await assert.rejects(store.insert({sku:'A1',label:'ok'}),/record_prerequisite_missing/);
  assert.equal(reads[0].sql,'BEGIN');
  assert.match(reads[1].sql,/SELECT 1 FROM "inventory"\."jobs" WHERE "account_id" IS NOT DISTINCT FROM \$1 AND "job" IS NOT DISTINCT FROM \$2 AND "state" IS NOT DISTINCT FROM \$3 FOR SHARE/);
  assert.deepEqual(reads[1].params,['tenant','job-1','held:run-1']);
  assert.equal(reads.at(-1).sql,'ROLLBACK');
  available=true;
  assert.equal((await store.insert({sku:'A1',label:'ok'})).inserted,true);
  assert.equal(reads.at(-1).sql,'COMMIT');
});

test('the record can bind a tree and screenshot without embedding either payload', async () => {
  const {importRecordArtifacts}=await import('../registered-activity/record-evidence.mjs');
  assert.equal(typeof importRecordArtifacts,'function');
  const {createHash}=await import('node:crypto');
  const binding={task_id:'task',run_id:'run'};
  const bytes=Buffer.from('fixture native evidence');
  const sha256=createHash('sha256').update(bytes).digest('hex');
  const activityKey='observe';
  const declaration={
    profile:{target:'identity.originals.profile',formats:{xml:'phone_tree',png:'phone_screenshot'}},
    context:{target:'identity.originals.context',formats:{xml:'phone_tree',png:'phone_screenshot'}},
  };
  const names={profile:{action:'profile_screen',format:'png'},context:{action:'list_tree',format:'xml'}};
  const request={binding,activityKey,
   readArtifact:({actionName,format})=>({...binding,activity_key:activityKey,action_name:actionName,format,sha256,bytes}),
   readHistory:()=>[
    {action_name:'profile_screen',kind:'phone_screenshot',stage:'completed',artifact:{sha256}},
    {action_name:'list_tree',kind:'phone_tree',stage:'completed',artifact:{sha256}},
   ],
  };
  const result=importRecordArtifacts({identity:{claims:{id:'test'}}},names,declaration,request);
  assert.equal(result.identity.originals.profile.format,'png');
  assert.equal(result.identity.originals.context.format,'xml');
  assert.equal(result.identity.originals.context.sha256,sha256);
  assert.equal(result.identity.originals.profile.path,'registered-evidence/run/observe/profile_screen.png');
  assert.ok(!JSON.stringify(result).includes('fixture native evidence'));
  assert.throws(()=>importRecordArtifacts({}, {...names,profile:{action:'list_tree',format:'png'}},declaration,request),/record_evidence_source/);
});

test('linked record reads project only the declared predecessor fields', async () => {
  const exports=await import('../registered-activity/scoped-record-store.mjs');
  assert.equal(typeof exports.readScopedRelatedRecord,'function');
  const statements=[];
  const db={async query(sql,params){
    statements.push({sql,params});
    return {rows:[{transcript:'recorded words',title:'original title'}]};
  }};
  const policy={relation:'inventory.sources',fields:['transcript','title'],
    match:{account_id:{context:'account'},url:{path:['selected','source_url']}}};
  const result=await exports.readScopedRelatedRecord(db,policy,{account:'tenant',selected:{source_url:'origin'}});
  assert.deepEqual(result,{transcript:'recorded words',title:'original title'});
  assert.match(statements[0].sql,/^SELECT "transcript", "title" FROM "inventory"\."sources" WHERE/);
  assert.deepEqual(statements[0].params,['tenant','origin']);
  await assert.rejects(exports.readScopedRelatedRecord({...db,query:async()=>({rows:[result,result]})},
    policy,{account:'tenant',selected:{source_url:'origin'}}),/record_related_scope/);
});

test('an Activity can use two named stores and cannot redirect them by caller input', async () => {
  const taskId='12345678-aaaa-4bbb-8ccc-0123456789ab',runId='12345678-dddd-4bbb-8ccc-0123456789ab';
  const companyId='12345678-eeee-4bbb-8ccc-0123456789ab',tenantId='12345678-ffff-4bbb-8ccc-0123456789ab';
  const binding={task_id:taskId,run_id:runId,deadline_ms:Date.now()+30000,
    resource:{context:{line:'yuesheng',company_id:companyId,tenant_id:tenantId,
      verification:{policy_id:'p1',policy_version:1}}},
    record_stores:{stage:{operations:['read','insert'],by_store:{
      items:{operations:['read'],policy:{...policy,scope:{account_id:'tenant_id'}}},
      outbox:{operations:['insert'],policy:{...policy,relation:'inventory.outbox',scope:{account_id:'tenant_id'}}},
    }}},
  };
  const statements=[];
  const db={end:async()=>{},async query(sql){
    if(sql.includes('current_database'))return {rows:[{db:'zenithjoy',company_id:companyId,tenant_id:tenantId,version:1,policy_id:'p1'}]};
    statements.push(sql);
    return {rows:[{account_id:tenantId,sku:'A1',label:'item'}]};
  }};
  const tool=createRecordTools({loadPool:async()=>db});
  const call=(kind,value)=>tool({kind,activityKey:'stage',binding,args:[JSON.stringify(value)],identity:{task_id:taskId,run_id:runId}});
  await call('record_read',{store:'items',sku:'A1'});
  await call('record_insert',{store:'outbox',sku:'A1',label:'item'});
  await assert.rejects(call('record_insert',{store:'items',sku:'A1',label:'item'}),/record_grant/);
  await assert.rejects(call('record_insert',{store:'inventory.other',sku:'A1',label:'item'}),/record_grant/);
  assert.equal(statements.length,2);
  assert.match(statements[0],/"inventory"\."items"/);
  assert.match(statements[1],/"inventory"\."outbox"/);
});

test('the managed owner can revoke a record update after the SQL but before commit', async () => {
  const events = [];
  const connection = {
    async query(sql) {
      const command = sql.split(' ')[0];
      events.push(command);
      return {rows: command === 'UPDATE' ? [{sku:'A-1', label:'proposed'}] : []};
    },
    release: () => events.push('release'),
  };
  const database = {
    query: connection.query,
    connect: async () => connection,
  };
  const store = createScopedRecordStore(database, {
    ...policy, update: {fields:['label'], expected:['label']},
  }, {account:'acct-1'}, {authorizeUpdate: async () => {
    events.push('authority');
    if (events.includes('UPDATE')) throw Error('REVOKED');
  }});
  await assert.rejects(store.update({
    key:{sku:'A-1'}, expected:{label:'old'}, changes:{label:'proposed'},
  }), /REVOKED/);
  assert.deepEqual(events, ['BEGIN','authority','UPDATE','authority','ROLLBACK','release']);
});

test('managed company binding validates its database registration without the legacy line map', async () => {
  const task_id = '12345678-aaaa-4bbb-8ccc-0123456789ab';
  const run_id = '12345678-dddd-4bbb-8ccc-0123456789ab';
  const company_id = '12345678-eeee-4bbb-8ccc-0123456789ab';
  const tenant_id = '12345678-ffff-4bbb-8ccc-0123456789ab';
  const line = 'third_registered_customer';
  const context = {line, company_id, tenant_id, verification:{policy_id:'v1',policy_version:7}};
  const row = {account_id:tenant_id, sku:'sample', label:'correct row'};
  let enabled = true;
  let expectedTenant = tenant_id;
  const database = {
    end: async () => {},
    async query(sql, params) {
      if (sql.includes('current_database()')) {
        assert.deepEqual(params, [line,company_id,tenant_id]);
        return {rows:enabled ? [{db:'zenithjoy',company_id,tenant_id:expectedTenant,version:7,policy_id:'v1'}] : []};
      }
      return {rows:[row]};
    },
  };
  const request = {
    kind:'record_read', activityKey:'inventory', identity:{task_id,run_id}, args:['{"sku":"sample"}'],
    binding:{task_id,run_id,deadline_ms:Date.now()+10000,resource:{context},
      record_stores:{inventory:{operations:['read'],policy:{...policy,scope:{account_id:'tenant_id'}}}}},
  };
  const deps = {loadPool: async () => database};
  const managed = createRecordTools(deps,{managedCompany:true});
  assert.deepEqual(await managed(request),row);
  enabled = false;
  await assert.rejects(managed(request),/COMPANY_MISMATCH/);
  enabled = true;
  expectedTenant = run_id;
  await assert.rejects(managed(request),/COMPANY_MISMATCH/);
  await assert.rejects(createRecordTools(deps)(request),/未配路由/);
});

test('the managed owner can revoke a record insert after the SQL but before commit', async () => {
  const events=[];
  const connection={
    async query(sql) {
      const command=sql.split(' ')[0];
      events.push(command);
      return {rows:command==='INSERT'?[{sku:'A-1',label:'proposed'}]:[]};
    },
    release:()=>events.push('release'),
  };
  const database={query:connection.query,connect:async()=>connection};
  const store=createScopedRecordStore(database,policy,{account:'acct-1'},{
    authorizeInsert:async()=>{
      events.push('authority');
      if (events.includes('INSERT')) throw Error('REVOKED');
    },
  });
  await assert.rejects(store.insert({sku:'A-1',label:'proposed'}),/REVOKED/);
  assert.deepEqual(events,['BEGIN','authority','INSERT','authority','ROLLBACK','release']);
});
