import assert from 'node:assert/strict';
import test from 'node:test';
import { collectPhoneEvidence } from '../phone-evidence.mjs';
import { criterion, isPhoneReadPath, replay } from '../../pstack-delivery.mjs';
import { REPO } from '../acceptance-record.mjs';
import { fixtureSkill, fixtureSkillTasks } from '../../../services/phone-adb-controller/__tests__/fixtures/full-skill-acceptance.mjs';
import { verifyFullSkillTask } from '../../../services/phone-adb-controller/deployment-skill-acceptance.mjs';

const uuid = digit => digit.repeat(8) + '-0000-4000-8000-000000000001';
const sha = '1'.repeat(40);
const taskId = uuid('1');
const branch = 'cp-phone';
const head = '2'.repeat(40);
const runId = 'test:101';

function fixture() {
  const owner = { id: taskId, claimed_by: 'owner', status: 'in_progress', payload: { branch, tenant_id: 'a' },
    result: { coding_pathway_selection: { acceptance: [criterion], actor: 'owner' },
      ship_terminal: { task_id: taskId, merge_sha: sha, head_sha: head, pr_number: 10 },
      ship_candidate: { actor: 'owner', branch, task_id: taskId, head_sha: head, pr_number: 10, repo: REPO } } };
  const workflow = { id: 'version', workflow_id: '101', payload_sha256: 'digest', payload: { key: 'douyin_video_discovery' } };
  const binding = { id: uuid('2'), run_id: runId, workflow_id: workflow.workflow_id, workflow_definition_version_id: workflow.id,
    snapshot_sha256: workflow.payload_sha256, runtime_snapshot_sha256: '3'.repeat(64), release_id: uuid('4'), observation_id: uuid('5') };
  const [execution, report] = fixtureSkillTasks({ n: 101, taskId: uuid('a'), proof: { binding, workflow }, sha });
  const children = [execution, report];
  for (const child of children) Object.assign(child, {
    claimed_by: child === report ? 'verifier' : 'executor', tenant_id: 'a', parent_task_id: taskId,
  });
  const rec = { run_id: runId, release_id: binding.release_id, run_binding_id: binding.id, links: { task_id: execution.id } };
  const taskPath = '/api/brain/tasks/';
  const chain = { root: { id: taskId }, self: { id: taskId }, children };
  const request = async path => {
    assert.ok(isPhoneReadPath(path), path);
    if (path === taskPath + taskId + '/chain') return chain;
    if (path === '/api/brain/runs/test%3A101/definition') return { binding };
    if (path === '/api/brain/runs/test%3A101/reconciliation') return rec;
    return [owner, ...children].find(child => path === taskPath + child.id);
  };
  const args = { task: owner, sha, request, collection: {},
    deployments: { 'xian-m4': { id: binding.release_id, observation: binding.observation_id } },
    targets: { 'xian-m4': { definitions: { workflows: [workflow] } } } };
  return { args, owner, execution, report, binding, workflow, rec, chain };
}

test('只按原单任务链定位同版运行和独立验收，原完整 Skill 核验仍拒绝缺证', async () => {
  const f = fixture();
  const found = await collectPhoneEvidence(f.args);
  assert.deepEqual(found, { runIds: [runId], acceptanceTaskIds: { [runId]: f.report.id } });
  const verify = () => verifyFullSkillTask({ task: f.report, runId, sha, expected: f.workflow,
    release: { id: f.binding.release_id }, binding: f.binding, request: f.args.request, readFile: () => Buffer.from(fixtureSkill(101)) });
  assert.equal((await verify()).execution_task_id, f.execution.id);
  f.report.result.workflow_control.verification.assertions.pop();
  await assert.rejects(verify(), /断言/);
});

test('原单试跑不替代同发布和观测的独立凭据', async () => {
  const f = fixture();
  f.owner.result.business_validation_101_103 = { merge: sha, pr: 10, runs: [{ run: runId }] };
  f.binding.observation_id = uuid('9');
  f.chain.children.length = 0;
  await assert.rejects(collectPhoneEvidence(f.args), /缺同版/);
  assert.deepEqual(f.args.collection.trials, { total: 1, unmatched: 1 });
});

for (const [reason, mutate, expected] of [
  ['错误合并提交', f => f.owner.result.ship_terminal.merge_sha = head, /合并版本/],
  ['原单执行权', f => f.owner.payload.current_run_id = uuid('5'), /执行身份/],
  ['非原单任务链', f => f.chain.root.id = uuid('6'), /任务链/],
  ['外部子单', f => f.report.parent_task_id = uuid('7'), /跨原单/],
  ['不同租户', f => f.execution.tenant_id = 'b', /跨原单/],
  ['代码作者自验', f => f.report.claimed_by = 'owner', /验收人与原单执行者相同/],
  ['原执行者自验', f => f.report.claimed_by = 'executor', /验收人与业务执行者相同/],
  ['发布漂移', f => f.binding.release_id = uuid('8'), /部署观测/],
  ['观测漂移', f => f.binding.observation_id = uuid('8'), /部署观测/],
  ['冻结版本漂移', f => f.binding.snapshot_sha256 = 'old', /版本不符/],
  ['对账任务错配', f => f.rec.links.task_id = uuid('c'), /独立执行/],
  ['验收重复', f => f.chain.children.push({ ...f.report, id: uuid('c') }), /多份/],
  ['验收未完', f => f.report.status = 'blocked', /未完整/],
]) test('缺证或歧义保留待验 · ' + reason, async () => {
  const f = fixture();
  mutate(f);
  await assert.rejects(collectPhoneEvidence(f.args), expected);
});

test('报告或发布任务须与 Brain 本次运行对账中的独立任务相同', async () => {
  const f = fixture();
  f.workflow.payload.key = 'workflow_report.internal';
  await assert.rejects(collectPhoneEvidence(f.args), /运行任务不符/);
  f.rec.links.task_id = f.report.id;
  assert.deepEqual((await collectPhoneEvidence(f.args)).runIds, [runId]);
});

test('本机任务链读取只接受精确的任务子路径', () => {
  const path = '/api/brain/tasks/' + taskId + '/chain';
  assert.ok(isPhoneReadPath(path));
  for (const suffix of ['?limit=1', '/child', '/../other', '%2Fother']) assert.ok(!isPhoneReadPath(path + suffix));
});

test('手机归集前对照 GitHub 核对原单的完整合并 SHA', async () => {
  const f = fixture();
  const pr = { number: 10, headRefOid: head, state: 'MERGED', headRefName: branch,
    baseRefName: 'main', isCrossRepository: false, mergeCommit: { oid: head } };
  await assert.rejects(replay(sha, ['phone'], { origin_task_id: taskId }, {
    localPhone: true, request: f.args.request, prReader: () => pr,
  }), /合并版本/);
});

// Brain 的 buildTerminalUpdate 在 completed 时清空领取字段。
for (const [field, role] of [['owner', '原单执行者'], ['report', '验收人'], ['execution', '业务执行者']]) {
  test(role + '终态身份缺证时要求可信回执，不把自报字段当身份', async () => {
    for (const value of [null, undefined, '  ', 7, {}]) {
      const f = fixture();
      const task = f[field];
      Object.assign(task, { status: 'completed', claimed_by: value, claimed_at: null });
      task.result.actor = 'self-reported';
      task.result.lease_receipt = { claimer: 'other' };
      await assert.rejects(collectPhoneEvidence(f.args), error => {
        assert.match(error.message, new RegExp(role + '身份缺证'));
        assert.ok(error.message.includes(task.id));
        assert.match(error.message, /Brain.*运行.*回执/);
        return true;
      });
      assert.equal(f.args.collection.independent_runs, undefined);
    }
  });
}

test('已结原单缺领取人时回放明确报缺证，保留执行权校验', async () => {
  const f = fixture();
  Object.assign(f.owner, { status: 'completed', claimed_by: null, claimed_at: null });
  const pr = { number: 10, headRefOid: head, state: 'MERGED', headRefName: branch,
    baseRefName: 'main', isCrossRepository: false, mergeCommit: { oid: sha } };
  await assert.rejects(replay(sha, ['phone'], { origin_task_id: taskId }, {
    localPhone: true, request: f.args.request, prReader: () => pr,
  }), /原单执行者身份缺证/);
});

test('已知同人不报缺证，执行任务错配优先于身份检查', async () => {
  const f = fixture();
  f.report.claimed_by = ' owner ';
  await assert.rejects(collectPhoneEvidence(f.args), /验收人与原单执行者相同/);
  f.report.claimed_by = ' executor ';
  await assert.rejects(collectPhoneEvidence(f.args), /验收人与业务执行者相同/);
  f.execution.claimed_by = null;
  f.rec.links.task_id = uuid('c');
  await assert.rejects(collectPhoneEvidence(f.args), /缺同原单独立执行任务/);
});
