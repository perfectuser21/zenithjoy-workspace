import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {createRegisteredProfile, registeredAdapter, verifyRegisteredProfile} from '../registered-activity/profile-definition.mjs';

const root = 'services/phone-adb-controller/';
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
  const prior = createRegisteredProfile(legacy.options);
  assert.equal(prior.profile.workflow_agent, undefined);
  assert.equal(prior.profile.files[workflowSkill], undefined);
  assert.equal(verifyRegisteredProfile(prior, legacy.options), true);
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

test('新登记的仓库盘点 workflow 无需在任何 Activity 中声明公共工具', async () => {
  const {capabilityKinds} = await import('../registered-activity/workflow-capabilities.mjs');
  const {registeredWorkflowResources} = await import('../registered-activity/profile-definition.mjs');
  const {options,registration} = fixture();
  registration.workflow_agent.resource_provider = registeredWorkflowResources;
  const {actorFactKinds}=await import('../registered-activity/binding.mjs');
  for (const kind of [...capabilityKinds,...actorFactKinds]) options.capabilities[kind] = {entry:'shared.mjs'};
  const frozen = createRegisteredProfile(options);
  assert.equal(verifyRegisteredProfile(frozen,options),true);
  assert.deepEqual(frozen.profile.skill_runtime.host_tools.kinds,[...capabilityKinds,'stock_count'].sort());
  for(const fact of actorFactKinds)assert.equal(frozen.profile.registered_activity.capabilities[fact],'shared.mjs');
  for (const slot of frozen.contract.activities) assert.deepEqual(slot.acceptance.document.required_host_tools,['stock_count']);
});

test('验收器随发布固定到代码摘要，并与主 Agent 的方法文件分开',()=>{
  const {options,registration}=fixture();
  const entry=root+'registered-activity/verify-delivery.mjs';
  registration.workflow_agent.result_verifier=entry;
  const doc=createRegisteredProfile(options);
  assert.equal(doc.profile.files[entry],hash(options.read(entry)));
  assert.equal(verifyRegisteredProfile(doc,options),true);
  delete doc.profile.files[entry];
  assert.throws(()=>verifyRegisteredProfile(doc,options),/WORKFLOW_AGENT_BINDING/);
  for(const invalid of ['../verify.mjs','/tmp/file.mjs',workflowSkill]){
    registration.workflow_agent.result_verifier=invalid;
    assert.throws(()=>createRegisteredProfile(options),/WORKFLOW_AGENT_VERIFIER/);
  }
});

test('共享业务读回验证器和纯原生工作流共用同一执行配置', () => {
  const {registration, options} = fixture();
  const pure = createRegisteredProfile(options);
  const entry = root + 'registered-activity/business-readback-verifier.mjs';
  registration.workflow_agent.result_verifier = entry;
  const verified = createRegisteredProfile(options);
  assert.equal(verifyRegisteredProfile(verified, options), true);
  assert.deepEqual(verified, {
    ...pure,
    profile: {
      ...pure.profile,
      workflow_agent: {...pure.profile.workflow_agent, result_verifier: entry},
      files: {...pure.profile.files, [entry]: hash(options.read(entry))},
    },
  });
  const changed = structuredClone(verified);
  changed.profile.adapter = registeredAdapter;
  assert.throws(() => verifyRegisteredProfile(changed, options));
  delete changed.profile.adapter;
  changed.profile.files[root + 'unrelated.mjs'] = hash('unexpected');
  assert.throws(() => verifyRegisteredProfile(changed, options));
  registration.workflow_agent.resource_provider = root + 'registered-activity/workflow-resources.mjs';
  assert.throws(() => createRegisteredProfile(options), /REGISTERED_PROFILE_WORKFLOW_AGENT_RESOURCES/);
  delete registration.workflow_agent.resource_provider;
  registration.workflow_agent.result_verifier = root + 'registered-activity/verify-delivery.mjs';
  assert.throws(() => verifyRegisteredProfile(verified, options));
});
