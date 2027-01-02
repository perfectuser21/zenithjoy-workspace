import {execFileSync} from 'node:child_process';
import {readPinnedSkill} from '../deployment-fixed-source.mjs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import Ajv from 'ajv';
import {parse} from 'yaml';
import {freezeRegisteredProfiles} from '../../../scripts/product-map/freeze-registered-profiles.mjs';
import {businessSkillRevision, partitionFoundationBindings, workflowSources} from '../../../scripts/product-map/foundation-host-bindings.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const sources = workflowSources(root, name => readFileSync(join(root, name)));
const read = name => sources.read(name).toString('utf8');
const workflow = 'douyin_inbox_review';
const document = parse(read('product-map/contracts/douyin_inbox_review.yaml'));

const prefix = 'services/phone-adb-controller/skills/douyin-leadgen-';
const index = prefix + '105/references/activity-methods.json';
const roles = ['inputs', 'verification', 'authorization', 'devices', 'cleanup', 'receipt'];
const support = [index, ...roles.map(role => prefix + '105/references/' + role + '.md')];

function frozenInstructions(profile) {
  const {workflow_skill, support_files} = profile.workflow_agent;
  const main = read(workflow_skill);
  assert.deepEqual(support_files, support);
  assert.deepEqual(parse(main.split(/^---\s*$/m)[1]).metadata.support_files, support);
  const links = [...main.matchAll(/^\[[^\]\n]+\]\(references\/([a-z]+)\.md\)/gm)];
  assert.deepEqual(links.map(match => match[1]), roles);
  const references = {};
  for (const [i, role] of roles.entries()) {
    const path = support[i + 1];
    const bytes = sources.read(path);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), profile.files[path], path);
    references[role] = bytes.toString('utf8');
  }
  return {main, ...references};
}

function assertOrder(instructions, steps) {
  let offset = 0;
  for (const step of steps) {
    const position = instructions.indexOf(step, step === 'lock-status' ? offset : 0);
    assert.ok(position >= offset, `指令缺失或顺序错误 ${step}`);
    offset = position + step.length;
  }
}

function checkVersion(version, minimum) {
  assert.match(version, /^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/);
  assert.ok(version.localeCompare(minimum, 'en', {numeric:true}) >= 0, `${version} 低于 ${minimum}`);
}

test('105 只接收绑定账号下已成功触达的单会话只读单', () => {
  const schema = document.runtime.input_schema;
  assert.deepEqual(schema, JSON.parse(read(document.input_schema.$ref)));
  const validate = new Ajv().compile(schema);
  const scope = {
    company_id: 'company1', sender_id: 'sender1', conversation_id: 'thread1',
    source_order_id: 'order1', send_status: 'sent', sent_at: '2026-10-01T00:00:00Z',
    message_version: 'v1', confirmed_watermark: '2026-10-01T01:00:00Z',
    sample_until: '2026-10-09T00:00:00Z', read_only: true, draft_only: true,
  };
  const order = {binding_key: 'fixture', business: {scope}};
  assert.ok(validate(order), JSON.stringify(validate.errors));
  for (const field of Object.keys(scope)) {
    const missing = structuredClone(order);
    delete missing.business.scope[field];
    assert.equal(validate(missing), false, field);
  }
  for (const change of [{send_status: 'pending'}, {conversation_id: ''}, {read_only: false},
    {draft_only: false}, {send_dm: true}, {update_watermark: true}]) {
    assert.equal(validate({...order, business: {scope: {...scope, ...change}}}), false, JSON.stringify(change));
  }
});

test('105 冻结档案只绑定中央工作流、方法索引、六份交接附件和一次 review', async t => {
  const outputRoot = mkdtempSync(join(tmpdir(), 'inbox-review-'));
  t.after(() => rmSync(outputRoot, {recursive: true, force: true}));
  const [path] = await freezeRegisteredProfiles({root, workflows: [workflow], outputRoot});
  assert.equal(path, document.runtime.profile_ref.path);
  assert.equal(readFileSync(join(outputRoot, path), 'utf8'), read(path));
  const {profile, contract} = JSON.parse(read(path));
  const skill = prefix + 'activity-105-review/SKILL.md';
  assert.deepEqual(profile.workflow_agent, {workflow_skill: prefix + '105/SKILL.md', support_files: support});
  assert.deepEqual(profile.skill_runtime, {activities: {review: {skill}}});
  assert.deepEqual(Object.keys(profile.files).sort(), [profile.workflow_agent.workflow_skill, ...support, skill].sort());
  assert.deepEqual(contract.activities.map(a => a.key), ['review']);
  const methods = partitionFoundationBindings({document, repoRoot: root, read});
  assert.deepEqual(methods.get('review').map(m => m.path), [skill]);
  const [binding] = methods.get('review');
  const review = read(skill);
  const {metadata} = parse(review.split(/^---\s*$/m)[1]);
  assert.equal(metadata.activity_version, '0.1.0');
  checkVersion(metadata.version, '0.3.0');
  assert.equal(document.activities[0].version, metadata.activity_version);
  assert.equal(binding.version, metadata.version);
  assert.match(review, /独立读回受管发送凭据.*缺证或不符不操作手机/);
  assert.match(review, /点击前取得本机同一显示面的即时完整截图.*比例不符.*不点/);
  assert.match(review, /禁止猜坐标或沿用旧落点/);
  assert.match(review, /结果未知时立即停止.*不重试、不撤销、不继续补读/);
  const catalog = JSON.parse(read(index));
  assert.equal(catalog.workflow_key, workflow);
  assert.deepEqual(catalog.activities.map(a => [a.activity_ref, a.skill_path, a.skill_version]),
    [[workflow + '.review', skill, binding.version]]);
});

test('105 冻结工作流先核验发送凭据，再取中央租约和本机锁后委派，归还顺序相反', () => {
  const {profile} = JSON.parse(read(document.runtime.profile_ref.path));
  assert.match(sources.pins[workflow], /^[0-9a-f]{40}$/);
  assert.equal(profile.skill_source.revision, sources.pins[workflow]);
  const path = profile.workflow_agent.workflow_skill;
  const {main: instructions, authorization, devices, cleanup} = frozenInstructions(profile);
  checkVersion(parse(instructions.split(/^---\s*$/m)[1]).metadata.version, '0.4.0');
  assert.equal(createHash('sha256').update(instructions).digest('hex'), profile.files[path]);
  assertOrder(instructions, [
    '](references/authorization.md)', '](references/devices.md)', '召唤子 Agent',
    '](references/cleanup.md)', '](references/receipt.md)',
  ]);
  assertOrder(authorization, ['从受管只读来源核对杭州已发送原单', '独立核验回执', '不申请锁、不委派、不操作手机']);
  assertOrder(devices, ['POST /api/brain/device-locks/acquire', 'lock-acquire-new', 'lock-status']);
  assertOrder(cleanup, ['lock-release-exact', 'lock-status', 'POST /api/brain/device-locks/release']);
});

test('105 完成时交一份真实 review，未决和失败不冒充已完成', () => {
  const {profile} = JSON.parse(read(document.runtime.profile_ref.path));
  const {receipt} = frozenInstructions(profile);
  const examples = receipt.match(/```jsonl\n([\s\S]*?)\n```/);
  assert.ok(examples, '缺少 105 回执样例');
  const receipts = examples[1].split('\n').map(line => JSON.parse(line));
  assert.deepEqual(receipts.map(r => r.status), ['completed', 'failed', 'needs_review', 'needs_review']);
  const validate = new Ajv().compile(document.activities[0].delivery.schema.properties.outputs);
  assert.deepEqual(receipts.map(receipt => receipt.deliveries.length), [1, 0, 1, 0]);
  for (const receipt of receipts) {
    assert.deepEqual(Object.keys(receipt).sort(), ['deliveries', 'evidence', 'run_id', 'status', 'summary', 'task_id']);
    if (receipt.deliveries.length) {
      const [delivery] = receipt.deliveries;
      assert.deepEqual(Object.keys(delivery).sort(), ['activity_key', 'outputs']);
      assert.equal(delivery.activity_key, 'review');
      assert.ok(validate(delivery.outputs), JSON.stringify(validate.errors));
      assert.equal(delivery.outputs.Run.metrics.coverage_complete, true);
    }
    assert.equal(receipt.task_id, 'T');
    assert.equal(receipt.run_id, 'R');
    assert.ok(receipt.summary.trim() && receipt.summary.length <= 2000);
    assert.ok(Array.isArray(receipt.evidence) && receipt.evidence.length > 0 && receipt.evidence.length <= 24);
    for (const item of receipt.evidence) {
      assert.deepEqual(Object.keys(item), ['ref']);
      assert.ok(item.ref.trim() && item.ref.length <= 500);
    }
  }
});

test('105 回执允许脱敏拟答和局部覆盖，拒绝发送、推进水位、拒收后拟答或计留资', () => {
  const validate = new Ajv().compile(document.activities[0].delivery.schema);
  const observed = {
    replied: true, consented_lead: false, refused: false, drafted: false,
    attributed: true, coverage_complete: true, watermark_advanced: false, sent: false,
  };
  const receipt = metrics => ({
    outputs: {Run: {metrics: {...observed, ...metrics}}},
    evidence: {review: 'sha256:' + 'a'.repeat(64)},
  });
  for (const result of [{consented_lead: true, drafted: true}, {refused: true},
    {coverage_complete: false}, {attributed: false}, {replied: false}]) {
    assert.ok(validate(receipt(result)), JSON.stringify(validate.errors));
  }
  for (const result of [{sent: true}, {watermark_advanced: true}, {refused: true, drafted: true},
    {refused: true, consented_lead: true}, {refused: true, replied: false},
    {attributed: false, consented_lead: true}, {replied: false, drafted: true}, {raw_message: 'fixture'}]) {
    assert.equal(validate(receipt(result)), false, JSON.stringify(result));
  }
  assert.equal(validate({...receipt({}), evidence: {review: 'fixture'}}), false);
});

test('105 业务绑定随独立来源切换，宿主和中央来源与冻结档案一致', () => {
  const {revision, path, digest} = document.runtime.profile_ref;
  const archived = file => execFileSync('git', ['--no-replace-objects', 'show', revision + ':' + file], {cwd: root});
  const lock = JSON.parse(archived('.skills-source.json'));
  const current = JSON.parse(read('.skills-source.json'));
  const pin = sources.pins[workflow];
  assert.deepEqual(lock, {...current, revision:pin});
  const business = businessSkillRevision(document, pin, current.revision);
  assert.equal(JSON.parse(archived('product-map/workflow-skill-sources.json'))[workflow], lock.revision);
  const sha = bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
  assert.equal(sha(archived(path)), digest);
  assert.equal(sha(read(path)), digest);
  for (const binding of document.activities[0].implementation_bindings) {
    assert.equal(binding.revision, binding.purpose === 'foundation_host' ? revision : business);
    assert.equal(binding.repo, document.source_repo);
    const bytes = binding.kind === 'skill' ? readPinnedSkill(sources.cache, lock, binding.path) : archived(binding.path);
    if (binding.purpose === 'foundation_host') assert.equal(sha(bytes), binding.digest);
    else {
      const {name, metadata} = parse(bytes.toString().split(/^---\s*$/m)[1]);
      assert.equal(name, binding.name);
      assert.equal(metadata.version, binding.version);
    }
  }
});
