import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,existsSync} from 'node:fs';
import test from 'node:test';
import {createRegisteredProfile, verifyRegisteredProfile} from '../registered-activity/profile-definition.mjs';

const root = 'services/phone-adb-controller/';
const registeredAdapter = root + 'registered-activity/adapter.mjs';
const workflow = 'warehouse_inventory';
const workflowSkill = root + 'skills/inventory/SKILL.md';
const methods = root + 'skills/inventory/references/activity-methods.json';
const child = name => root + 'skills/inventory-' + name + '/SKILL.md';
const slots = ['count_items', 'record_items'];
const hash = text => createHash('sha256').update(text).digest('hex');

function fixture() {
  const activities = slots.map(key => ({
    key, version: '1.0.0', budget: {max_duration_s: 30, heartbeat_s: 2},
    inputs: [{type: 'Shelf'}], outputs: [{type: 'Count'}],
    preconditions: [{asserts: 'Shelf assigned'}], postconditions: [{asserts: 'Count recorded'}],
    side_effects: [], idempotency: {dedupe_key: 'shelf'}, failure: {empty_ok: []},
    required_host_tools: ['stock_count'], implementation_bindings: [{kind: 'skill', path: child(key)}],
    runtime: {entry: registeredAdapter, executor_kind: 'agent'},
  }));
  const registration = {
    goal: '盘点货架', model: 'codex-model', resource_scope: 'warehouse', binding_env_prefix: 'INVENTORY',
    activities: Object.fromEntries(slots.map(key => [key, {context_keys: ['shelf'], evidence_kinds: ['stock_read']}])),
    workflow_agent: {workflow_skill: workflowSkill, support_files: [methods]},
  };
  const definition = {
    activities, implementation: {foundation_registration: registration},
    runtime: {input_schema: {properties: {business: {properties: {shelf: {type: 'string'}}}}}},
  };
  const index = {
    workflow_key: workflow,
    activities: slots.map(key => ({activity_ref: workflow + '.' + key, skill_path: child(key)})),
  };
  const runtimeFiles = ['adapter.mjs','tools.txt','invoke.mjs','facts.mjs'].map(file => root + 'registered-activity/' + file);
  return {registration, index, options: {
    documents: {[workflow]: definition}, workflow, runtimeFiles,
    lock: {repository: 'inventory/skills', revision: '1'.repeat(40)},
    capabilities: {stock_count: {entry: 'warehouse.mjs'}, stock_read: {entry: 'warehouse.mjs'}},
    read: file => file === methods ? JSON.stringify(index) : file,
  }};
}

test('显式选择主 Agent 的发布文件固定 Workflow 方法和发布资源', () => {
  const {options, registration} = fixture();
  const frozen = createRegisteredProfile(options);
  assert.deepEqual(frozen.profile.workflow_agent, registration.workflow_agent);
  for (const file of [workflowSkill, methods, ...slots.map(child)]) {
    assert.equal(frozen.profile.files[file], hash(options.read(file)));
  }
  assert.equal(verifyRegisteredProfile(frozen, options), true);

  const legacy = fixture();
  delete legacy.registration.workflow_agent;
  assert.throws(()=>createRegisteredProfile(legacy.options),/REGISTERED_PROFILE_NATIVE_SKILL_REQUIRED/);
});

test('Workflow 可以自己决定顺序，也可以省略资源清单', () => {
  const f=fixture();
  f.index.activities.reverse();
  assert.equal(verifyRegisteredProfile(createRegisteredProfile(f.options),f.options),true);
  delete f.registration.workflow_agent.support_files;
  assert.equal(verifyRegisteredProfile(createRegisteredProfile(f.options),f.options),true);
});

test('拒绝非技能文件及篡改的发布引用', () => {
  for (const change of [
    f => { f.registration.workflow_agent.workflow_skill = root + 'old-runner.mjs'; },
    f => { f.registration.workflow_agent.support_files.push(root + 'old-runner.mjs'); },
    f => { f.registration.workflow_agent.support_files.push(methods); },
  ]) {
    const f = fixture();
    change(f);
    assert.throws(() => createRegisteredProfile(f.options), /REGISTERED_PROFILE_WORKFLOW_AGENT/);
  }
  const {options} = fixture();
  const frozen = createRegisteredProfile(options);
  delete frozen.profile.files[workflowSkill];
  assert.throws(() => verifyRegisteredProfile(frozen, options), /REGISTERED_PROFILE_NATIVE_SKILL_FILES/);
});

test('原生 Skill 不接受旧 provider 或验收器',()=>{
  const {registration,options}=fixture();
  registration.workflow_agent.resource_provider=root+'registered-activity/workflow-resources.mjs';
  assert.throws(()=>createRegisteredProfile(options),/REGISTERED_PROFILE_WORKFLOW_AGENT_RESOURCES/);
  delete registration.workflow_agent.resource_provider;
  for(const invalid of ['../verify.mjs','/tmp/file.mjs',workflowSkill]){
    registration.workflow_agent.result_verifier=invalid;
    assert.throws(()=>createRegisteredProfile(options),/REGISTERED_PROFILE_WORKFLOW_AGENT_VERIFIER/);
  }
});

test('纯原生工作流不绑定旧业务专属验收器', () => {
  const {options} = fixture();
  const doc = createRegisteredProfile(options);
  const retired = root + 'registered-activity/business-readback-verifier.mjs';
  assert.equal(doc.profile.workflow_agent.result_verifier, undefined);
  assert.equal(Object.hasOwn(doc.profile.files, retired), false);
  assert.equal(verifyRegisteredProfile(doc, options), true);
  const changed = structuredClone(doc);
  changed.profile.adapter = registeredAdapter;
  assert.throws(() => verifyRegisteredProfile(changed, options));
  delete changed.profile.adapter;
  changed.profile.files[root + 'unrelated.mjs'] = hash('unexpected');
  assert.throws(() => verifyRegisteredProfile(changed, options));
});

test('四条新 profile 固定 Skill，且没有旧业务 verifier 或 provider',()=>{
  const removed=new URL('../registered-activity/business-readback-verifier.mjs',import.meta.url);
  assert.equal(existsSync(removed),false);
  for(const name of ['douyin_video_discovery','douyin_video_processing','douyin_comment_scoring','douyin_lead_outreach']){
    const doc=JSON.parse(readFileSync(new URL(`../registered-activity/profiles/${name}.json`,import.meta.url),'utf8'));
    assert.equal(doc.profile.workflow_agent.result_verifier,undefined,name);
    assert.equal(doc.profile.workflow_agent.resource_provider,undefined,name);
    assert.ok(doc.profile.workflow_agent.workflow_skill.endsWith('/SKILL.md'),name);
    assert.ok(Object.keys(doc.profile.skill_runtime.activities).length>0,name);
    assert.ok(!Object.keys(doc.profile.files).some(path=>path.endsWith('/business-readback-verifier.mjs')),name);
  }
});

test('未声明 provider 的 Skill 配置拒绝 verifier，绝不隐式切旧 adapter',()=>{
  const {registration,options}=fixture();
  const doc=createRegisteredProfile(options);
  registration.workflow_agent.result_verifier=root+'registered-activity/verify-delivery.mjs';
  assert.throws(()=>createRegisteredProfile(options),/REGISTERED_PROFILE_NATIVE_SKILL_VERIFIER/);
  assert.throws(()=>verifyRegisteredProfile(doc,options),/REGISTERED_PROFILE_NATIVE_SKILL_VERIFIER/);
});
