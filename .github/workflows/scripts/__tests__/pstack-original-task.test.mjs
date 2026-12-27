import test from 'node:test';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import assert from 'node:assert/strict';
import { checkOriginalTask } from '../pstack-original-task.mjs';

const repo = 'perfectuser21/zenithjoy-workspace';
const env = {
  PR_NUMBER: '123', GITHUB_RUN_ID: '45', GH_TOKEN: 'github-fixture',
  BRAIN_URL: 'http://brain.invalid:5221', CECELIA_INTERNAL_TOKEN: 'brain-fixture',
};
const head = 'a'.repeat(40), base = 'b'.repeat(40), revision = 'c'.repeat(40), digest = 'd'.repeat(64);
const branch = 'cp-12272239-original', id = '00000000-1111-2222-3333-444444444444';

function fixture() {
  const pull = {
    number: 123, state: 'open', base: { repo: { full_name: repo }, ref: 'main', sha: base },
    head: { repo: { full_name: repo }, ref: branch, sha: head },
  };
  const receipt = {
    verdict: 'pass', repo, pr: 123, head, base, task_id: id, playbook: 'feature', source_revision: revision,
  };
  const report = { verifier: 'independent', head_sha: head, base_sha: base, result: 'PASS', sha256: digest };
  const candidate = {
    schema_version: 1, stage: 'candidate', pr_state: 'OPEN', merged: false, task_id: id, actor: 'owner',
    repo, branch, pr_number: 123, pr_url: 'https://github.com/' + repo + '/pull/123',
    head_sha: head, evidence: [report], dod_evidence: { implemented: digest },
  };
  const selection = {
    playbook: 'feature', source_revision: revision, actor: 'owner', intent: 'test',
    acceptance: ['implemented', 'after merge deployment'],
  };
  const task = {
    id, status: 'in_progress', task_type: 'dev', claimed_by: 'owner', payload: { branch, repo: 'zenithjoy-workspace' },
    result: { coding_pathway_selection: selection, ship_candidate: candidate },
  };
  const statuses = [], waits = [];
  const samples = { pull, receipt, task, candidate, selection, report, statuses, waits };
  let reads = 0;
  async function fetchImpl(url, options) {
    const { origin, pathname, searchParams } = new URL(url);
    assert.equal(options.redirect, 'error');
    assert.ok(options.signal instanceof AbortSignal);
    if (origin === 'https://api.github.com') {
      assert.equal(options.headers.Authorization, 'Bearer github-fixture');
      if (options.method === 'GET') {
        assert.equal(pathname, '/repos/' + repo + '/pulls/123');
        return Response.json((reads++ && samples.changed) || pull);
      }
      assert.equal(options.method, 'POST');
      assert.equal(pathname, '/repos/' + repo + '/statuses/' + head);
      const body = JSON.parse(options.body);
      assert.equal(body.context, 'P-Stack original task');
      assert.equal(body.target_url, 'https://github.com/' + repo + '/actions/runs/45');
      statuses.push(body.state);
      return Response.json({}, { status: 201 });
    }
    assert.equal(origin, env.BRAIN_URL);
    assert.equal(options.headers.Authorization, 'Bearer brain-fixture');
    assert.equal(options.method, 'GET');
    if (pathname === '/api/brain/tasks/' + id) return Response.json(task);
    assert.equal(pathname, '/api/brain/internal/coding-merge/candidate');
    assert.deepEqual(Object.fromEntries(searchParams), { repo, pr: '123', head, base });
    if (samples.unavailable) return new Response(null, { status: 503 });
    if (samples.missing) return new Response(null, { status: 409 });
    return Response.json(receipt);
  }
  samples.run = (attempts = 1) => checkOriginalTask(env, {
    fetchImpl, attempts, wait: ms => { waits.push(ms); samples.onWait?.(); },
  });
  return samples;
}

test('同版原单已有独立验证即可通过，允许合并后继续验收部署', async () => {
  const f = fixture();
  f.missing = true;
  f.onWait = () => { f.missing = false; };
  await f.run(2);
  assert.deepEqual(f.waits, [30000]);
  assert.deepEqual(f.statuses, ['pending', 'success']);
});

test('受管任务支持同运行的 PASS+NOTES 和 Brain 已绑定的补充报告', async () => {
  const f = fixture();
  f.task.task_type = 'codex_dev';
  f.task.payload.current_run_id = f.candidate.current_run_id = 'run';
  f.report.result = 'PASS+NOTES';
  f.candidate.dod_evidence.implemented = 'e'.repeat(64);
  f.candidate.dod_report_links = [{
    criterion: 'implemented', original_sha256: 'e'.repeat(64), report_sha256: digest,
    head_sha: head, base_sha: base, verifier: 'independent',
  }];
  await f.run();
  assert.deepEqual(f.statuses, ['pending', 'success']);
  f.candidate.dod_report_links[0].criterion = 'unrelated';
  await assert.rejects(f.run());
  assert.equal(f.statuses.at(-1), 'failure');
});

test('未登记、服务不可用和任务身份或证据不符均不能放行', async () => {
  for (const change of [
    f => { f.missing = true; }, f => { f.unavailable = true; },
    f => { f.receipt.verdict = 'blocked'; }, f => { f.receipt.task_id = '../wrong'; },
    f => { f.receipt.base = head; }, f => { f.receipt.repo = 'different'; },
    f => { f.task.id = 'wrong'; }, f => { f.task.status = 'completed'; },
    f => { f.task.claimed_by = 'other'; }, f => { f.task.payload.delivery_scope = 'pr_only'; },
    f => { f.task.payload.branch = 'other'; }, f => { f.task.payload.current_run_id = 'different'; },
    f => { f.selection.source_revision = head; }, f => { f.selection.actor = 'other'; },
    f => { f.candidate.head_sha = base; }, f => { f.candidate.pr_number = 456; },
    f => { f.candidate.pr_url += '0'; }, f => { f.candidate.task_id = 'wrong'; },
    f => { f.candidate.dod_evidence = { unrelated: digest }; },
    f => { f.report.verifier = 'owner'; }, f => { f.report.result = 'FAIL'; },
    f => { f.report.head_sha = base; }, f => { f.report.base_sha = revision; },
    f => { f.report.sha256 = 'e'.repeat(64); },
  ]) {
    const f = fixture();
    change(f);
    await assert.rejects(f.run(), undefined, String(change));
    assert.deepEqual(f.statuses, ['pending', 'failure'], String(change));
  }
});

test('拒绝跨仓、关闭或目标分支错误的候选，验收期间改版不会发布成功', async () => {
  for (const change of [
    pr => { pr.head.repo.full_name = 'other/repo'; }, pr => { pr.base.ref = 'other'; },
    pr => { pr.state = 'closed'; }, pr => { pr.head.sha = head.slice(0, 8); },
  ]) {
    const f = fixture();
    change(f.pull);
    await assert.rejects(f.run());
    assert.deepEqual(f.statuses, []);
  }
  for (const side of ['base', 'head']) {
    const f = fixture();
    f.changed = structuredClone(f.pull);
    f.changed[side].sha = revision;
    await assert.rejects(f.run());
    assert.deepEqual(f.statuses, ['pending', 'failure']);
  }
});

test('工作流只运行主干核验脚本，权限限定为读仓、读 PR 和写状态，允许人工重核', () => {
  const file = new URL('../../pstack-original-task.yml', import.meta.url);
  const workflow = parse(readFileSync(file, 'utf8'));
  assert.deepEqual(workflow.permissions, { contents: 'read', 'pull-requests': 'read', statuses: 'write' });
  assert.deepEqual(Object.keys(workflow.on).sort(), ['workflow_dispatch', 'workflow_run']);
  const source = parse(readFileSync(new URL('../../ci-l1-process.yml', import.meta.url), 'utf8'));
  assert.deepEqual(workflow.on.workflow_run, { workflows: [source.name], types: ['in_progress'] });
  assert.equal(workflow.on.workflow_dispatch.inputs.pr.required, true);
  const job = workflow.jobs.verify;
  assert.equal(job.permissions, undefined);
  assert.equal(job.if.replace(/\s+/g, ' '), [
    "github.repository == 'perfectuser21/zenithjoy-workspace' &&",
    "github.ref == 'refs/heads/main' &&",
    "(github.event_name == 'workflow_dispatch' ||",
    "(github.event.workflow_run.event == 'pull_request' &&",
    "github.event.workflow_run.path == '.github/workflows/ci-l1-process.yml' &&",
    "github.event.workflow_run.head_repository.full_name == github.repository &&",
    "github.event.workflow_run.pull_requests[0].base.ref == 'main'))",
  ].join(' '));
  const [checkout, , run] = job.steps;
  assert.match(checkout.uses, /^actions\/checkout@/);
  assert.equal(checkout.with.ref, 'refs/heads/main');
  assert.equal(checkout.with['persist-credentials'], false);
  assert.equal(job.steps.filter(s => s.uses?.startsWith('actions/checkout@')).length, 1);
  assert.deepEqual(job.steps.filter(s => s.run).map(s => s.run), ['node .github/workflows/scripts/pstack-original-task.mjs']);
  assert.equal(workflow.concurrency.group, 'pstack-origin-' + run.env.PR_NUMBER);
  assert.equal(run.env.PR_NUMBER, '${{ github.event.workflow_run.pull_requests[0].number || inputs.pr }}');
});
