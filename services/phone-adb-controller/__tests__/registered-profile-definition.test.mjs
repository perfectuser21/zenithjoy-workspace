import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parse} from 'yaml';
import {partitionFoundationBindings,workflowSources} from '../../../scripts/product-map/foundation-host-bindings.mjs';
import {freezeRegisteredProfiles} from '../../../scripts/product-map/freeze-registered-profiles.mjs';
import {createRegisteredProfile, verifyRegisteredProfile, registeredAdapter} from '../registered-activity/profile-definition.mjs';

const prefix = 'services/phone-adb-controller/registered-activity/';
const runtimeFiles = ['adapter.mjs', 'tools.txt', 'invoke.mjs', 'facts.mjs', 'binding.mjs'].map(f => prefix + f);

function fixture() {
  const workflow = 'warehouse_inventory';
  const first = {
    key: 'count_items', version: '1.0.0', budget: {max_duration_s: 30, heartbeat_s: 2},
    inputs: [{type: 'Shelf'}], outputs: [{type: 'Count'}], preconditions: [{asserts: 'Shelf assigned'}],
    postconditions: [{asserts: 'Count recorded'}], side_effects: [], idempotency: {dedupe_key: 'shelf'},
    failure: {empty_ok: []}, required_host_tools: ['stock_count'],
    implementation_bindings: [{kind: 'skill', path: 'inventory/SKILL.md'}],
    runtime: {entry: registeredAdapter, executor_kind: 'agent'},
  };
  const definition = {activities: [first], runtime: {input_schema: {properties: {business: {properties: {shelf: {type: 'string'}}}}}},
    implementation: {foundation_registration: {goal: '盘点货架', model: 'codex-model', resource_scope: 'warehouse',
      binding_env_prefix: 'INVENTORY', activities: {count_items: {context_keys: ['shelf'], evidence_kinds: ['stock_read']}},
      on_status: {done: 'next', needs_review: 'pause'}}}};
  const options = {documents: {[workflow]: definition}, workflow, lock: {repository: 'inventory/skills', revision: '1'.repeat(40)},
    capabilities: {stock_count: {entry: 'warehouse.mjs'}, stock_read: {entry: 'warehouse.mjs'}}, read: file => file, runtimeFiles};
  return {options, activity: first, config: definition.implementation.foundation_registration.activities.count_items};
}

test('无业务分支也能为新注册的仓库流程构建单 Activity 方法和证据授权', () => {
  const {options} = fixture(), doc = createRegisteredProfile(options);
  assert.equal(verifyRegisteredProfile(doc, options), true);
  assert.deepEqual(doc.profile.skill_runtime.host_tools.kinds, ['stock_count']);
  const spec = doc.profile.skill_runtime.activities.count_items;
  assert.deepEqual(spec.evidence_kinds, ['stock_read']);
  assert.deepEqual(spec.handoff_keys, ['Shelf']);
  assert.deepEqual(spec.context_keys, ['shelf']);
  assert.equal(spec.skill, 'inventory/SKILL.md');
  const mutated = structuredClone(doc);
  mutated.profile.skill_runtime.activities.count_items.capability_kinds = [...spec.capability_kinds, 'stock_read'];
  assert.throws(() => verifyRegisteredProfile(mutated, options), /REGISTERED_PROFILE_SCOPE/);
});

test('未注册能力、超出输入范围和额外挂载业务代码均不能冻结', () => {
  for (const [mutate, error] of [
    [({activity}) => activity.required_host_tools.push('missing'), /CAPABILITY_missing/],
    [({config}) => config.context_keys.push('other_tenant'), /INPUT_SCOPE/],
    [({activity}) => activity.implementation_bindings.push({kind: 'code', path: 'legacy.mjs'}), /ACTIVITY_SKILL/],
  ]) {
    const input = fixture(); mutate(input);
    assert.throws(() => createRegisteredProfile(input.options), error);
  }
});

test('只有同时获得控件树和截图授权的 Activity 才可冻结原生 ADB 观察',()=>{
  const f=fixture();
  f.config.native_adb_observe=true;
  assert.throws(()=>createRegisteredProfile(f.options),/NATIVE_ADB_GRANT/);
  f.activity.required_host_tools.push('phone_tree','phone_screenshot');
  for(const kind of ['phone_tree','phone_screenshot'])f.options.capabilities[kind]={entry:'mobile.mjs'};
  f.options.runtimeFiles=[...runtimeFiles,prefix+'native-adb.mjs'];
  const document=createRegisteredProfile(f.options);
  assert.deepEqual(document.profile.skill_runtime.activities.count_items.native_adb,{entry:prefix+'native-adb.mjs',access:'observe'});
  assert.equal(verifyRegisteredProfile(document,f.options),true);
});

test('原生触控必须逐项声明，不能替代已批准发送动作的业务保护',()=>{
  const f=fixture();
  f.config.native_adb_control=true;
  const kinds=['phone_tree','phone_screenshot','phone_tap','phone_swipe','phone_back','dm_commit_once'];
  for(const kind of kinds)f.options.capabilities[kind]={entry:'mobile.mjs'};
  f.activity.required_host_tools.push(...kinds.slice(0,4));
  f.options.runtimeFiles=[...runtimeFiles,prefix+'native-adb.mjs'];
  assert.throws(()=>createRegisteredProfile(f.options),/NATIVE_ADB_GRANT/);
  f.activity.required_host_tools.push('phone_back');
  const doc=createRegisteredProfile(f.options);
  assert.equal(doc.profile.skill_runtime.activities.count_items.native_adb.access,'control');
  assert.equal(verifyRegisteredProfile(doc,f.options),true);
  f.activity.required_host_tools.push('dm_commit_once');
  assert.throws(()=>createRegisteredProfile(f.options),/NATIVE_ADB_GRANT/);
});

test('原生主 Agent 发布包只固定 Skill，拒绝夹带旧执行层', () => {
  const {options, activity} = fixture();
  delete activity.preconditions;
  delete activity.postconditions;
  delete activity.required_host_tools;
  const registration = options.documents[options.workflow].implementation.foundation_registration;
  const workflowSkill = 'services/phone-adb-controller/skills/warehouse/SKILL.md';
  const index = 'services/phone-adb-controller/skills/warehouse/references/activity-methods.json';
  registration.workflow_agent = {workflow_skill: workflowSkill, support_files: [index]};
  const doc = createRegisteredProfile(options);
  assert.equal(verifyRegisteredProfile(doc, options), true);
  assert.equal(doc.profile.adapter, undefined);
  assert.equal(doc.profile.registered_activity, undefined);
  assert.deepEqual(doc.profile.skill_runtime, {activities: {count_items: {skill:'inventory/SKILL.md'}}});
  assert.deepEqual(Object.keys(doc.profile.files).sort(), ['inventory/SKILL.md', workflowSkill, index].sort());
  assert.equal(doc.contract.activities[0].runtime.entry, 'host.mjs');
  assert.equal(doc.contract.activities[0].acceptance, undefined);
  assert.doesNotMatch(JSON.stringify(doc), /adapter\.mjs|checker|host_tools/);
  doc.profile.files[registeredAdapter] = '1'.repeat(64);
  assert.throws(() => verifyRegisteredProfile(doc, options), /NATIVE_SKILL_FILES/);
});


test('正式发行器、固定 Git 包和发布绑定均只包含五条 Workflow Skill 及 Activity Skills', async t => {
  const workflows = ['douyin_video_discovery', 'douyin_video_processing', 'douyin_comment_scoring', 'douyin_lead_outreach', 'douyin_inbox_review'];
  const counts = [3, 5, 2, 2, 1];
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const outputRoot = mkdtempSync(join(tmpdir(), 'native-skill-release-'));
  t.after(() => rmSync(outputRoot, {recursive: true, force: true}));
  const read = path => readFileSync(join(root, path), 'utf8');
  const sha = contents => 'sha256:' + createHash('sha256').update(contents).digest('hex');
  const documents = Object.fromEntries(workflows.map(key => [key, parse(read('product-map/contracts/' + key + '.yaml'))]));
  const lock = JSON.parse(read('.skills-source.json'));
  const pins = JSON.parse(read('product-map/workflow-skill-sources.json'));
  const {read: readPinned} = workflowSources(root, file => readFileSync(join(root, file)));
  const output = await freezeRegisteredProfiles({root, workflows, outputRoot});
  assert.equal(output.length, workflows.length);

  for (const [index, workflow] of workflows.entries()) {
    const source = documents[workflow];
    const ref = source.runtime.profile_ref;
    const frozen = execFileSync('git', ['--no-replace-objects', '-C', root, 'show', ref.revision + ':' + ref.path]);
    assert.equal(output[index], ref.path);
    assert.equal(sha(frozen), ref.digest);
    assert.deepEqual(readFileSync(join(outputRoot, ref.path)), frozen, workflow);

    const {contract, profile} = JSON.parse(frozen);
    assert.match(pins[workflow], /^[a-f0-9]{40}$/, workflow);
    assert.equal(profile.skill_source.revision, pins[workflow]);
    const archived = execFileSync('git', ['--no-replace-objects', '-C', root, 'show', ref.revision + ':.skills-source.json']);
    assert.deepEqual(JSON.parse(archived), {...lock,revision:pins[workflow]});
    const main = readPinned(profile.workflow_agent.workflow_skill).toString();
    const {workflow_skill, support_files} = profile.workflow_agent;
    const indexPath = workflow_skill.replace(/SKILL\.md$/, 'references/activity-methods.json');
    assert.equal(support_files[0], indexPath);
    assert.ok(profile.files[indexPath]);
    const {workflow_key, verification} = JSON.parse(readPinned(indexPath));
    assert.equal(workflow_key, workflow);
    assert.equal(verification.skill, 'workflow-verification');
    assert.equal(verification.entry, 'workflow-verification/scripts/local.mjs#runActivity');
    const expected = [['verify_final', 'verification', contract.activities.at(-1).key]];
    if (workflow === 'douyin_video_processing') expected.unshift(['verify_stage', 'verification', 'qualification']);
    assert.deepEqual(verification.instances.map(({key, activity_key, after}) => [key, activity_key, after]), expected, workflow);

    let instructions = main;
    if (workflow !== 'douyin_lead_outreach') {
      assert.match(main, /\[[^\]\n]+\]\(references\/verification\.md\)/);
      const file = indexPath.replace('activity-methods.json', 'verification.md');
      assert.ok(support_files.includes(file), file);
      assert.ok(profile.files[file], file);
      instructions = readPinned(file).toString();
    }
    if (workflow === 'douyin_video_discovery') {
      assert.match(main, /verify_final.*cleanup.*references\/verification\.md/);
    }
    assert.match(instructions, /004.*`verification`/);
    assert.ok(instructions.includes('`' + verification.entry + '`'), workflow);
    assert.equal(profile.commander.provider, 'codex');
    assert.deepEqual(Object.keys(profile.workflow_agent).sort(), ['support_files', 'workflow_skill']);
    const hostBindings = source.activities.flatMap(activity => activity.implementation_bindings ?? [])
      .filter(binding => binding.purpose === 'foundation_host');
    assert.deepEqual(hostBindings.filter(binding => binding.kind === 'code'), [{
      kind: 'code', repo: ref.repo, revision: ref.revision, path: ref.path,
      digest: ref.digest, purpose: 'foundation_host',
    }]);
    assert.deepEqual(Object.keys(profile).sort(), ['commander', 'files', 'skill_runtime', 'skill_source', 'workflow_agent']);
    assert.equal(contract.activities.length, counts[index]);
    assert.equal(Object.keys(profile.skill_runtime.activities).length, counts[index]);
    for (const activity of contract.activities) {
      const method = profile.skill_runtime.activities[activity.key];
      assert.deepEqual(Object.keys(method), ['skill']);
      assert.match(method.skill, /\/SKILL\.md$/);
      assert.ok(profile.files[method.skill]);
      assert.equal(activity.acceptance, undefined);
      assert.equal(activity.runtime.entry, 'host.mjs');
    }
    for (const [path, digest] of Object.entries(profile.files)) {
      assert.match(path, /^services\/phone-adb-controller\/skills\/.*\.(md|json)$/);
      assert.equal(sha(readPinned(path)), 'sha256:' + digest);
    }

    const bindings = partitionFoundationBindings({document:source, repoRoot:root, read,
      resolveDocument: key => documents[key]});
    for (const methods of bindings.values()) {
      assert.equal(methods.length, 1);
      assert.equal(methods[0].kind, 'skill');
      assert.equal(methods[0].revision, pins[workflow] === lock.revision ? 'contract' : ref.revision);
    }
  }
});
