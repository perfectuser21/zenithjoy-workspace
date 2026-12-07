import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, writeFileSync, mkdtempSync, mkdirSync, realpathSync, rmSync} from 'node:fs';
import {createHash, randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {parse} from 'yaml';
import Ajv from 'ajv';
import {verifyRegisteredProfile} from '../registered-activity/profile-definition.mjs';
import {freezeBinding, loadCapability} from '../registered-activity/binding.mjs';

const root = new URL('../../../', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const names = ['douyin_video_discovery', 'douyin_video_processing', 'douyin_comment_scoring', 'douyin_lead_outreach'];
const counts = [3, 5, 2, 4];
const adapter = 'services/phone-adb-controller/registered-activity/adapter.mjs';
const documents = Object.fromEntries(names.map(name => [name, parse(read('product-map/contracts/' + name + '.yaml'))]));

test('四个正式包的每个 Activity 均可由严格的交付校验器编译，空交接与完整交接遵守原合同', () => {
  const ajv = new Ajv({strict: true, allErrors: false});
  const evidence = {identity: {original: 'registered-evidence/identity.json'}};
  const issues = [];
  for (const name of names) {
    const {contract} = JSON.parse(read(documents[name].runtime.profile_ref.path));
    for (const {key, acceptance} of contract.activities) {
      const schema = acceptance.document.delivery.schema;
      let validate;
      try { validate = ajv.compile(schema); } catch (error) {
        issues.push(name + '.' + key + ' ' + error.message);
        continue;
      }
      const alternative = schema.properties.outputs.anyOf?.find(branch => branch.required);
      if (!alternative) continue;
      const complete = Object.fromEntries(alternative.required.map(field => [field, {}]));
      assert.equal(validate({outputs: {}, evidence}), true, key);
      assert.equal(validate({outputs: complete, evidence}), true, key);
      for (const field of alternative.required) {
        assert.equal(validate({outputs: {...complete, [field]: false}, evidence}), false, key + '.' + field);
        const partial = {...complete, unknown: {}};
        delete partial[field];
        assert.equal(validate({outputs: partial, evidence}), false, key + '.' + field);
      }
      assert.equal(validate({outputs: complete, evidence: {}}), false, key);
    }
  }
  assert.deepEqual(issues, []);
});

test('共享预检只向后继传声明的设备状态，无法确认锁时保留未知归属', () => {
  const preflight = documents.douyin_video_processing.activities.find(slot => slot.key === 'preflight');
  const device = preflight.delivery.schema.properties.outputs.properties.Device;
  const validate = new Ajv({strict: true}).compile(device);
  const observed = {online: true, call_state: 'idle', lock_holder: 'current-task'};
  assert.equal(validate({...observed, evidence_gap: 'central lock was unavailable'}), false);
  assert.equal(validate(observed), true);
  assert.equal(validate({...observed, lock_holder: null}), true);
});

test('设备双锁判据按当前授权分别查询宿主和 Brain 的同一台设备', () => {
  let reports = 0;
  for (const [key, document] of Object.entries(documents)) {
    const registration = document.implementation.foundation_registration;
    for (const slot of document.activities) {
      const [owner, activity] = slot.ref ? slot.ref.split('.') : [key, slot.key];
      const source = documents[owner].activities.find(candidate => candidate.key === activity);
      const facts = source.delivery.report.facts;
      if (!facts?.central) continue;
      assert.equal(facts.central.operation, 'brain.device_lock', key + '.' + activity);
      assert.deepEqual(facts.central.args, {});
      assert.ok(registration.activities[activity].evidence_kinds.includes('brain.device_lock'));
      if (facts.native) assert.equal(facts.native.operation, 'phone_lease');
      reports++;
    }
  }
  assert.equal(reports, 6);
});

test('评论与公司取证声明使用业务库返回的字段，单笔批准只开放给触达预检', () => {
  const processing = documents.douyin_video_processing;
  const outreach = documents.douyin_lead_outreach;
  const facts = (workflow, activity) => workflow.activities.find(slot => slot.key === activity).delivery.report.facts;
  for (const [workflow, key] of [[processing, 'dedup'], [outreach, 'preflight'], [outreach, 'send_dm']]) {
    const fields = facts(workflow, key).company.args.fields;
    assert.ok(fields.some(field => field.startsWith('rows.runtime_config.platform_accounts')), key);
    assert.ok(fields.every(field => !field.startsWith('rows.version_snapshot.')), key);
  }
  const commentFields = facts(processing, 'collection').comments.args.fields;
  for (const field of ['rows.comment_body', 'rows.source_video_url', 'rows.recipient_evidence']) {
    assert.ok(commentFields.includes(field), field);
  }
  assert.ok(!commentFields.includes('rows.body') && !commentFields.includes('rows.video_id'));
  const scoring = documents.douyin_comment_scoring;
  for (const key of ['scoring', 'mark_leads']) {
    const fields = facts(scoring, key).comments.args.fields;
    assert.ok(fields.includes('rows.intent_grade') && fields.includes('rows.recipient_evidence.sha256'));
    assert.ok(!fields.includes('rows.promoted'));
    assert.ok(scoring.activities.find(slot => slot.key === key).delivery.report.criteria.outputs_0.includes('outbox'));
  }
  for (const ref of [facts(scoring, 'mark_leads').leads, facts(outreach, 'write_back').leads]) {
    assert.ok(ref.args.fields.includes('rows.status') && !ref.args.fields.includes('rows.intent_grade'));
  }
  assert.ok(!facts(documents.douyin_video_discovery, 'collect_videos').persisted.args.fields.includes('rows.author'));
  for (const activity of outreach.activities) {
    const grant = outreach.implementation.foundation_registration.activities[activity.key];
    const preflight = activity.key === 'preflight';
    assert.equal(activity.required_host_tools.includes('outreach_preflight_read'), preflight);
    for (const fact of ['outreach.risk', 'outreach.approval']) {
      assert.equal(grant.evidence_kinds.includes(fact), preflight);
      if (preflight) assert.ok(Object.values(facts(outreach, 'preflight')).some(ref => ref.operation === fact));
    }
  }
});

test('102 判重 Actor 可从本轮冻结公司绑定加载既有公司名单能力', async t => {
  const workflow = 'douyin_video_processing';
  const {contract, profile} = JSON.parse(read(documents[workflow].runtime.profile_ref.path));
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'registered-dedup-company-')));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const task_id = randomUUID(), run_id = randomUUID();
  const cwd = path.join(dir, run_id, 'bundle');
  mkdirSync(path.join(cwd, 'registered-evidence'), {recursive:true, mode:0o700});
  for (const [name, checksum] of Object.entries(profile.files)) {
    const source = readFileSync(new URL(name, root));
    assert.equal(sha(source), checksum, name);
    const destination = path.join(cwd, name);
    mkdirSync(path.dirname(destination), {recursive: true});
    writeFileSync(destination, source);
  }
  const context = {company_id:randomUUID(), tenant_id:randomUUID(), line:'yuesheng',
    profile:'fixture', serial:'hardware', adb_serial:'127.0.0.1:15555', account:'fixture-account'};
  const config = JSON.stringify({machine_id:'fixture',
    bindings:{local:{allowed_workflows:['102'], context}}});
  const configPath = path.join(dir,'machine.json');
  writeFileSync(configPath, config, {mode:0o600});
  const run = {task_id, run_id, contract, deadline_ms:Date.now()+60000,
    input:{run_tag:run_id, binding_key:'local', business:{}}};
  const proof = freezeBinding({profile:{...profile,cwd}, run, environment:{
    LEADGEN_HOST_CONFIG:configPath, LEADGEN_HOST_CONFIG_SHA256:sha(config), LEADGEN_MACHINE_ID:'fixture',
  }});
  const probe = activityKey => ({cwd, context:proof, identity:{task_id,run_id,activity_key:activityKey},
    activityKey, kind:'company_snapshot', role:'tools'});
  const {handler,binding} = await loadCapability(probe('dedup'));
  assert.equal(typeof handler, 'function');
  assert.equal(profile.registered_activity.capabilities.company_snapshot,
    'services/phone-adb-controller/registered-activity/company-tools.mjs');
  assert.equal(binding.resource.context.company_id, context.company_id);
  assert.equal(binding.resource.context.tenant_id, context.tenant_id);
  await assert.rejects(loadCapability(probe('collection')), /capability_grant/);
  await assert.rejects(loadCapability({...probe('dedup'), activityKey:'collection'}), /activity_identity/);
});

for (const [index, name] of names.entries()) {
  test(name + ' 的正式入口按每个 Activity 的唯一 Skill 执行', () => {
    const source = documents[name];
    assert.deepEqual(source.runtime.input_schema, JSON.parse(read(source.input_schema.$ref)));
    const profileDocument = JSON.parse(read(source.runtime.profile_ref.path));
    assert.equal(verifyRegisteredProfile(profileDocument, {documents, workflow: name}), true);
    const {contract, profile} = profileDocument;
    assert.equal(profile.adapter, adapter);
    assert.equal(profile.leadgen, undefined);
    assert.equal(contract.activities.length, counts[index]);
    assert.equal(contract.workflow, name);
    for (const [i, slot] of source.activities.entries()) {
      const [owner, key] = slot.ref ? slot.ref.split('.') : [name, slot.key];
      const activity = documents[owner].activities.find(a => a.key === key);
      const spec = profile.skill_runtime.activities[key];
      const methods = activity.implementation_bindings.filter(b => !b.purpose);
      assert.equal(methods.length, 1, key);
      assert.equal(methods[0].kind, 'skill');
      assert.equal(methods[0].path, spec.skill);
      assert.ok(profile.files[spec.skill], key);
      assert.equal(contract.activities[i].runtime.entry, adapter);
      assert.equal(activity.runtime.entry, adapter);
      const excluded = source.implementation.foundation_registration.activities[key].omit_host_tools ?? [];
      assert.deepEqual(spec.capability_kinds, activity.required_host_tools.filter(tool => !excluded.includes(tool)));
    }
    assert.ok(!Object.keys(profile.files).some(path =>
      /leadgen-foundation\/(adapter|assembly|worker)\.mjs$|\/(activity-commander\.mjs|leadgen-queue\.js|leadgen-workflow\.mjs)$/.test(path)));
    const dir = mkdtempSync(path.join(tmpdir(), 'registered-profile-'));
    try {
      for (const [name, digest] of Object.entries(profile.files)) {
        const bytes = readFileSync(new URL(name, root));
        assert.equal(sha(bytes), digest, name);
        const filename = path.join(dir, name);
        mkdirSync(path.dirname(filename), {recursive: true});
        writeFileSync(filename, bytes);
      }
      const modules = [profile.adapter, ...new Set(Object.values(profile.registered_activity.capabilities))];
      const script = 'for(const file of process.argv.slice(1)) await import(file)';
      execFileSync(process.execPath, ['--input-type=module', '-e', script, ...modules.map(file => pathToFileURL(path.join(dir, file)).href)],
        {cwd: dir, env: {PATH: process.env.PATH}, stdio: 'pipe', timeout: 15000});
    } finally {
      rmSync(dir, {recursive: true, force: true});
    }
    if (index === 2) assert.ok(!profile.skill_runtime.host_tools.kinds.includes('phone'));
  });
}
