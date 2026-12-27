import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const root = new URL('../../', import.meta.url);
const read = path => readFileSync(new URL(path, root));
const { schema_version, contract, profile, playbook } = JSON.parse(read('workflows/commerce_receipt_review/profile.json'));
const skill = '.claude/skills/commerce-operations/SKILL.md';
const verifier = 'workflows/commerce_receipt_review/verify-native.mjs';

test('中心固定版本的技能和核验器均与宿主加载的字节一致', () => {
  const lock = JSON.parse(read('.skills-source.json'));
  assert.equal(lock.repository, 'perfectuser21/zenithjoy-skills');
  assert.equal(lock.revision, 'b83f17d1dee29c985f48452e8d3232bea737dfd5');
  assert.deepEqual(profile.files, {
    [skill]: '73dc4cc92e089f4d46a87be1c11437d6649cc699544987009212c2b801016d4e',
    [verifier]: 'f49494d2660b92a9029459f116f0368cc31549716331804ce3ab7e8ded53bc0c',
  });
  for (const [path, digest] of Object.entries(profile.files)) {
    assert.equal(createHash('sha256').update(read(path)).digest('hex'), digest, path);
  }
});

test('四项活动只由同一个 Codex 工作流主入口执行', () => {
  assert.equal(schema_version, 1);
  assert.equal(contract.workflow, 'commerce_receipt_review');
  assert.equal(playbook, undefined);
  assert.equal(profile.adapter, undefined);
  assert.deepEqual(profile.commander, { provider: 'codex' });
  assert.deepEqual(profile.workflow_agent, {
    workflow_skill: skill,
    support_files: [],
    result_verifier: verifier,
  });
  assert.deepEqual(contract.activities.map(a => a.key), ['scope', 'compare', 'verification', 'handoff']);
  for (const [index, activity] of contract.activities.entries()) {
    assert.equal(activity.order, index + 1);
    assert.deepEqual(activity.runtime, {
      phase: 'source',
      protocol: 'json-stdio-v1',
      entry: 'packages/brain/scripts/commander-workflow/codex-workflow-parent.mjs',
      executor_kind: 'agent',
    });
    assert.deepEqual(activity.budget, { max_duration_s: 150, heartbeat_s: 1 });
    assert.deepEqual(activity.failure, {
      empty_ok: [], retryable: [], fatal: ['error'], needs_human: { cases: ['unknown'] },
    });
    assert.match(activity.acceptance.description, /\S/);
  }
});

test('四项活动和宿主引用同一版电商技能、档案和核验器', () => {
  const { runtime, activities } = JSON.parse(read('workflows/commerce_receipt_review/workflow.json'));
  const ref = runtime.profile_ref;
  const version = read(skill).toString().match(/^  version: "([^"]+)"$/m)?.[1];
  assert.equal(version, '1.12.0');
  assert.deepEqual(activities.map(a => a.key), contract.activities.map(a => a.key));
  for (const { implementation } of activities) {
    assert.equal(implementation.version, version);
    assert.equal(implementation.path, skill);
    assert.equal(implementation.digest, 'sha256:' + profile.files[skill]);
  }
  assert.equal(ref.path, 'workflows/commerce_receipt_review/profile.json');
  assert.match(ref.revision, /^[0-9a-f]{40}$/);
  assert.equal(ref.digest, 'sha256:' + createHash('sha256').update(read(ref.path)).digest('hex'));
  const bindings = activities.flatMap(a => a.implementation_bindings ?? []);
  assert.equal(bindings.length, 3);
  assert.deepEqual(Object.fromEntries(bindings.map(b => [b.path, b.digest])), {
    [ref.path]: ref.digest,
    [skill]: 'sha256:' + profile.files[skill],
    [verifier]: 'sha256:' + profile.files[verifier],
  });
  for (const binding of bindings) assert.equal(binding.revision, ref.revision);
});
