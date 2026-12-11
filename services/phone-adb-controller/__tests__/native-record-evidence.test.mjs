import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import fs from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {captureAdbOriginal} from '../native-adb-original.mjs';
import {insertNativeRecord,updateNativeRecord} from '../native-record-read.mjs';
import {createRecordTools} from '../registered-activity/record-store-tools.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');

async function fixture(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'managed-record-original-')));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const originalRoot = path.join(dir, 'originals');
  const principal = {task_id:randomUUID(), run_id:randomUUID(), machine_id:'local-device-host', tenant_id:randomUUID()};
  const context = {
    line:'inventory', company_id:randomUUID(), tenant_id:principal.tenant_id,
    profile:'fixture-phone', serial:'physical-fixture', adb_serial:'fixture:15555',
    source_commit:'a'.repeat(40), verification:{policy_id:'inventory-v1', policy_version:2},
    adb_host_config:path.join(dir, 'adb.json'),
  };
  const config = JSON.stringify({transport:'tcp', endpoint:'tcp:127.0.0.1:5045'});
  fs.writeFileSync(context.adb_host_config, config, {mode:0o600});
  context.adb_host_config_sha256 = hash(config);
  const originalBytes = Buffer.from('<hierarchy><node text="fixture-stock"></node></hierarchy>');
  const deadline = Date.now() + 30000;
  async function capture(format, bytes, owner = principal) {
    const result = await captureAdbOriginal(context, owner, {format}, {
      root:originalRoot, deadline, revalidate:async () => {},
      readLease:async () => ({
        central_owner:owner.task_id, central_version:'3',
        local_owner:owner.run_id, local:'lock=held owner='+owner.run_id+' ttl=30s',
        expires_at:new Date(deadline).toISOString(),
      }),
      execAdb:async (_binary, args) => {
        assert.deepEqual(args.slice(0,4), ['-P','5045','-s','fixture:15555']);
        if (format === 'png') {
          assert.deepEqual(args.slice(4), ['exec-out', 'screencap', '-p']);
          return {stdout:bytes};
        }
        const file = args.at(-1);
        if (args[6] === 'uiautomator') return {stdout:Buffer.from('UI hierarchy dumped to: '+file)};
        return {stdout:args[6] === 'cat' ? bytes : Buffer.alloc(0)};
      },
    });
    t.after(() => fs.rmSync(path.dirname(result.path), {recursive:true, force:true}));
    return result;
  }
  const original = await capture('xml', originalBytes);
  const writes=[];
  const db = {
    end:async () => {},
    async connect() { return {query:this.query, release() {}}; },
    async query(sql, args) {
      if (sql.includes('current_database()')) return {rows:[{
        db:'zenithjoy', tenant_id:context.tenant_id, company_id:context.company_id,
        version:context.verification.policy_version, policy_id:context.verification.policy_id,
      }]};
      if (/^(?:UPDATE|INSERT)/.test(sql)) {
        const observation = args.at(-1);
        writes.push(observation);
        return {rows:[{sku:'fixture-stock', observation}]};
      }
      return {rows:[]};
    },
  };
  const grant = {
    operations:['insert','update'],
    policy:{relation:'inventory.items', scope:{tenant_id:'tenant_id'}, key:['sku'], fields:['observation'],
      update:{fields:['observation'], expected:['observation']}},
    evidence:{column:'observation', formats:{xml:'phone_tree',png:'phone_screenshot'}, kinds:{xml:'android_ui_xml'}},
  };
  const resource = {context, native_record_updates:{inventory:{items:grant}}, native_record_inserts:{inventory:{items:grant}}};
  const scope = {resource, workflow:'inventory', business:{}, deadline};
  const invoke = createRecordTools({loadPool:async () => db, originalRoot,
    readArtifact:() => assert.fail('native record must not use registered original files'),
    readHistory:() => assert.fail('native record must not use registered action history'),
  }, {managedCompany:true});
  const evidence = {reference:original.reference, format:'xml'};
  const record = {sku:'fixture-stock', observation:{count:3}};
  const apply = (providedEvidence=evidence, owner=principal, ownScope=scope) => updateNativeRecord(ownScope, owner, {
    record_resource:'items',
    payload:{key:{sku:'fixture-stock'}, expected:{observation:{count:2}}, changes:{observation:{count:3}}, evidence:providedEvidence},
  }, {invoke, authorizeUpdate:async () => {}});
  return {apply, principal, original, originalRoot, originalBytes, capture, writes, evidence, scope, record, grant, invoke};
}

test('通用记录写入只接受同一真实归档引用并附宿主证明', async t => {
  const f = await fixture(t);
  const result=await f.apply();
  assert.equal(result.updated, true);
  assert.equal(f.writes.length,1);
  const receipt=f.writes[0];
  assert.equal(receipt.count,3);
  assert.deepEqual(receipt.evidence,{kind:'android_ui_xml', sha256:hash(f.originalBytes), action:f.original.reference});
  assert.equal(receipt.task_id,f.principal.task_id);
  assert.equal(receipt.run_id,f.principal.run_id);
  assert.equal(receipt.company_binding.tenant_id,f.principal.tenant_id);
  assert.equal(receipt.observed_at,new Date(f.original.captured_at_ms).toISOString());
  assert.doesNotMatch(JSON.stringify(receipt), /adb-original-|originals\//);
  const insert=await insertNativeRecord(f.scope,f.principal,{
    record_resource:'items', payload:{record:f.record,evidence:f.evidence},
  },{invoke:f.invoke,authorizeInsert:async()=>{}});
  assert.equal(insert.inserted,true);
  assert.deepEqual(f.writes[1],receipt);
});

test('错运行、错设备、错格式或被改动的原件均不会落库', async t => {
  const f = await fixture(t);
  await assert.rejects(f.apply({...f.evidence, path:f.original.path}), /record_evidence_input/);
  await assert.rejects(f.apply({...f.evidence, sha256:f.original.sha256}), /record_evidence_input/);
  await assert.rejects(f.apply({...f.evidence, format:'png'}), /ADB_ORIGINAL_SCOPE/);
  const archive = path.join(f.originalRoot,f.principal.task_id,f.principal.run_id);
  const otherRun = randomUUID();
  const copiedArchive = path.join(path.dirname(archive),otherRun);
  fs.cpSync(archive,copiedArchive,{recursive:true});
  fs.chmodSync(copiedArchive,0o700);
  await assert.rejects(f.apply(f.evidence,{...f.principal,run_id:otherRun}),/ADB_ORIGINAL_SCOPE/);
  await assert.rejects(f.apply(f.evidence,{...f.principal,machine_id:'different-host'}),/ADB_ORIGINAL_SCOPE/);
  await assert.rejects(f.apply(f.evidence,{...f.principal,tenant_id:randomUUID()}),/ADB_IDENTITY/);
  const otherDevice = {...f.scope,resource:{...f.scope.resource,context:{...f.scope.resource.context,serial:'other-device'}}};
  await assert.rejects(f.apply(f.evidence,f.principal,otherDevice),/ADB_ORIGINAL_SCOPE/);
  fs.writeFileSync(path.join(archive,f.original.reference+'.original'),'<hierarchy><node text="tampered"></node></hierarchy>');
  await assert.rejects(f.apply(),/ADB_ORIGINAL_CHANGED/);
  assert.deepEqual(f.writes,[]);
});

test('同一运行的工具树和截图能生成可独立读回的多原件记录', async t => {
  const f = await fixture(t);
  const screenshot = await f.capture('png', fs.readFileSync(new URL('./fixtures/real-filter-panel-4row.png', import.meta.url)));
  const screenshotRef = {reference:screenshot.reference, format:'png'};
  const formats = {xml:'phone_tree', png:'phone_screenshot'};
  delete f.grant.evidence;
  f.grant.artifacts = {
    tree:{target:'observation.originals.tree', formats},
    screenshot:{target:'observation.originals.screenshot', formats},
  };
  f.grant.metadata = {hashes:{'observation.original_sha256':['observation','originals']}};
  const insert = (artifacts, owner = f.principal) => insertNativeRecord(f.scope, owner, {
    record_resource:'items', payload:{record:f.record, artifacts},
  }, {invoke:f.invoke, authorizeInsert:async () => {}});
  const result = await insert({screenshot:screenshotRef, tree:f.evidence});
  assert.equal(result.inserted,true);
  const original = (capture, format) => ({
    reference:capture.reference, format, sha256:capture.sha256,
    observed_at:new Date(capture.captured_at_ms).toISOString(),
  });
  const expected = {tree:original(f.original,'xml'), screenshot:original(screenshot,'png')};
  assert.deepEqual(f.writes[0],{count:3, originals:expected, original_sha256:hash(JSON.stringify(expected))});
  assert.equal(JSON.stringify(result.row).includes(f.originalRoot),false);

  await assert.rejects(insert({tree:{action:f.original.reference, format:'xml'}, screenshot:screenshotRef}), /record_evidence_input/);
  await assert.rejects(insert({tree:{...f.evidence, path:f.original.path}, screenshot:screenshotRef}), /record_evidence_input/);
  const other = {...f.principal, run_id:randomUUID()};
  const foreign = await f.capture('png', fs.readFileSync(new URL('./fixtures/real-filter-panel-4row.png', import.meta.url)), other);
  const fromOtherRun = {reference:foreign.reference, format:'png'};
  await assert.rejects(insert({tree:f.evidence, screenshot:fromOtherRun}), /ENOENT|ADB_ORIGINAL_SCOPE/);
  const archive = path.join(f.originalRoot,f.principal.task_id,f.principal.run_id);
  fs.writeFileSync(path.join(archive,screenshot.reference+'.original'), Buffer.from('tampered'));
  await assert.rejects(insert({tree:f.evidence, screenshot:screenshotRef}), /ADB_ORIGINAL_CHANGED/);
  assert.equal(f.writes.length,1);
});
