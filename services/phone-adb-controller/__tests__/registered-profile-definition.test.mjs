import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parse} from 'yaml';
import {partitionFoundationBindings} from '../../../scripts/product-map/foundation-host-bindings.mjs';
import {freezeRegisteredProfiles} from '../../../scripts/product-map/freeze-registered-profiles.mjs';
import {createRegisteredProfile, verifyRegisteredProfile} from '../registered-activity/profile-definition.mjs';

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
    runtime: {entry: 'legacy.mjs', executor_kind: 'agent'},
  };
  const definition = {activities: [first], runtime: {input_schema: {properties: {business: {properties: {shelf: {type: 'string'}}}}}},
    implementation: {foundation_registration: {goal: '盘点货架', model: 'codex-model', resource_scope: 'warehouse',
      binding_env_prefix: 'INVENTORY', activities: {count_items: {context_keys: ['shelf'], evidence_kinds: ['stock_read']}},
      on_status: {done: 'next', needs_review: 'pause'}}}};
  const options = {documents: {[workflow]: definition}, workflow, lock: {repository: 'inventory/skills', revision: '1'.repeat(40)},
    capabilities: {stock_count: {entry: 'warehouse.mjs'}, stock_read: {entry: 'warehouse.mjs'}}, read: file => file, runtimeFiles};
  return {options, activity: first, config: definition.implementation.foundation_registration.activities.count_items};
}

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
  doc.profile.files['services/phone-adb-controller/registered-activity/adapter.mjs'] = '1'.repeat(64);
  assert.throws(() => verifyRegisteredProfile(doc, options), /NATIVE_SKILL_FILES/);
});


test('通用 Skill 禁止夹带旧 verifier 或业务代码',()=>{
  const f=fixture(),registration=f.options.documents[f.options.workflow].implementation.foundation_registration;
  registration.workflow_agent={workflow_skill:'services/phone-adb-controller/skills/warehouse/SKILL.md',result_verifier:'services/phone-adb-controller/registered-activity/business-readback-verifier.mjs'};
  assert.throws(()=>createRegisteredProfile(f.options),/NATIVE_SKILL_VERIFIER/);
  delete registration.workflow_agent.result_verifier;
  f.activity.implementation_bindings.push({kind:'code',path:'legacy.mjs'});
  assert.throws(()=>createRegisteredProfile(f.options),/ACTIVITY_SKILL/);
});

test('正式发行器、固定 Git 包和发布绑定均只包含四条 Workflow Skill 及 Activity Skills', async t => {
  const workflows = ['douyin_video_discovery', 'douyin_video_processing', 'douyin_comment_scoring', 'douyin_lead_outreach'];
  const counts = [3, 5, 2, 4];
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const outputRoot = mkdtempSync(join(tmpdir(), 'native-skill-release-'));
  t.after(() => rmSync(outputRoot, {recursive: true, force: true}));
  const read = path => readFileSync(join(root, path), 'utf8');
  const sha = contents => 'sha256:' + createHash('sha256').update(contents).digest('hex');
  const documents = Object.fromEntries(workflows.map(key => [key, parse(read('product-map/contracts/' + key + '.yaml'))]));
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
      assert.equal(sha(readFileSync(join(root, path))), 'sha256:' + digest);
    }

    const bindings = partitionFoundationBindings({document:source, repoRoot:root, read,
      resolveActivity: ref => {
        const [key, activity] = ref.split('.');
        return documents[key].activities.find(slot => slot.key === activity);
      }});
    for (const methods of bindings.values()) {
      assert.equal(methods.length, 1);
      assert.equal(methods[0].kind, 'skill');
    }
  }
});
