import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const repo = 'perfectuser21/zenithjoy-workspace';
const head = 'a'.repeat(40);
const base = 'b'.repeat(40);
const workflowPath = '.github/workflows/ci-l3-code.yml';
const blob = 'c'.repeat(40);
const moduleUrl = new URL('../workspace-poteto-qa-trigger.mjs', import.meta.url);

async function implementation() {
  assert.ok(existsSync(moduleUrl), '必须用真实入口核对 L3 run 和试点 PR');
  return import(moduleUrl);
}

function fixture() {
  const eventRun = {
    id: 47050307406, run_attempt: 1, workflow_id: 248866843, path: workflowPath,
    event: 'pull_request', status: 'completed', conclusion: 'success',
    repository: { full_name: repo }, head_repository: { full_name: repo },
    head_branch: 'cp-qa-pilot', head_sha: head, pull_requests: [],
  };
  const event = { action: 'completed', repository: { full_name: repo }, workflow_run: eventRun };
  const liveRun = structuredClone(eventRun);
  const pull = {
    number: 2666, state: 'open', draft: false, merged: false,
    base: { ref: 'main', sha: base, repo: { full_name: repo } },
    head: { ref: eventRun.head_branch, sha: head, repo: { full_name: repo } },
  };
  const baseWorkflow = { type: 'file', path: workflowPath, sha: blob };
  const headWorkflow = structuredClone(baseWorkflow);
  const files = {
    ['repos/' + repo + '/actions/runs/' + eventRun.id]: liveRun,
    ['repos/' + repo + '/pulls/2666']: pull,
    ['repos/' + repo + '/contents/' + workflowPath + '?ref=' + base]: baseWorkflow,
    ['repos/' + repo + '/contents/' + workflowPath + '?ref=' + head]: headWorkflow,
  };
  const requests = [];
  const readGitHub = async endpoint => {
    requests.push(endpoint);
    assert.ok(Object.hasOwn(files, endpoint), '不应读取未绑定的 GitHub 对象');
    return files[endpoint];
  };
  const input = { event, eventName: 'workflow_run', repository: repo, ref: 'refs/heads/main', pilot: '2666@' + head, readGitHub };
  return { input, eventRun, liveRun, pull, baseWorkflow, headWorkflow, requests, files };
}

test('同仓精确授权试点只接受当前 L3 成功 run，兼容 GitHub 空 pull_requests', async () => {
  const { qualifyWorkspaceQaPilot } = await implementation();
  const { input, requests, files } = fixture();
  assert.deepEqual(await qualifyWorkspaceQaPilot(input), { prNumber: 2666, head });
  assert.deepEqual(requests.sort(), Object.keys(files).sort());
});

test('变量为空或错误、fork、非主线和错误事件均不读取 API', async () => {
  const { qualifyWorkspaceQaPilot } = await implementation();
  for (const patch of [
    ({ input }) => { input.pilot = ''; },
    ({ input }) => { input.pilot = '2666'; },
    ({ input }) => { input.pilot = '2666@' + base; },
    ({ input }) => { input.ref = 'refs/heads/cp-untrusted'; },
    ({ input }) => { input.eventName = 'pull_request'; },
    ({ input }) => { input.repository = 'third-party/workspace'; },
    ({ input }) => { input.event.action = 'requested'; },
    ({ eventRun }) => { eventRun.head_repository.full_name = 'third-party/workspace'; },
    ({ eventRun }) => { eventRun.event = 'push'; },
    ({ eventRun }) => { eventRun.status = 'in_progress'; },
    ({ eventRun }) => { eventRun.conclusion = 'failure'; },
    ({ eventRun }) => { eventRun.workflow_id++; },
    ({ eventRun }) => { eventRun.path = '.github/workflows/foreign.yml'; },
    ({ eventRun }) => { eventRun.id = '../../../other'; },
    ({ eventRun }) => { eventRun.run_attempt = 0; },
  ]) {
    const context = fixture();
    patch(context);
    assert.equal(await qualifyWorkspaceQaPilot(context.input), null);
    assert.deepEqual(context.requests, []);
  }
});

test('拒绝 REST 读回的旧 attempt、分支漂移、fork 和实际未成功 run', async () => {
  const { qualifyWorkspaceQaPilot } = await implementation();
  for (const change of [
    { run_attempt: 2 },
    { head_branch: 'cp-drift' },
    { head_sha: base },
    { head_repository: { full_name: 'third-party/workspace' } },
    { id: 47050307407 },
    { workflow_id: 42 },
    { path: '.github/workflows/foreign.yml' },
    { status: 'in_progress' },
    { conclusion: 'failure' },
  ]) {
    const context = fixture();
    Object.assign(context.liveRun, change);
    assert.equal(await qualifyWorkspaceQaPilot(context.input), null);
  }
});

test('只读授权的 PR，拒绝当前提交、分支、仓库、主干或状态不一致', async () => {
  const { qualifyWorkspaceQaPilot } = await implementation();
  for (const patch of [
    ({ pull }) => { pull.number = 2667; },
    ({ pull }) => { pull.state = 'closed'; },
    ({ pull }) => { pull.draft = true; },
    ({ pull }) => { pull.merged = true; },
    ({ pull }) => { pull.head.ref = 'cp-drift'; },
    ({ pull }) => { pull.head.sha = base; },
    ({ pull }) => { pull.head.repo.full_name = 'third-party/workspace'; },
    ({ pull }) => { pull.base.ref = 'staging'; },
    ({ pull }) => { pull.base.repo.full_name = 'third-party/workspace'; },
    ({ pull }) => { pull.base.sha = undefined; },
    ({ headWorkflow }) => { headWorkflow.sha = head; },
    ({ headWorkflow }) => { headWorkflow.type = 'symlink'; },
    ({ baseWorkflow }) => { baseWorkflow.path = '.github/workflows/foreign.yml'; },
  ]) {
    const context = fixture();
    patch(context);
    assert.equal(await qualifyWorkspaceQaPilot(context.input), null);
    assert.equal(context.requests.filter(endpoint => endpoint.includes('/pulls/')).length, 1);
  }
});

test('试点入口只消费可信 workflow_run，签名阶段固定中央实现与 PR 身份', () => {
  const source = readFileSync(new URL('../../workspace-poteto-qa-pilot.yml', import.meta.url), 'utf8');
  const [qualify, sign] = source.split(/^  sign:$/m);
  assert.match(qualify, /workflow_run:\n\s+workflows: \[L3 Code Gate\]\n\s+types: \[completed\]/);
  assert.match(qualify, /github\.ref == 'refs\/heads\/main'/);
  assert.match(qualify, /vars\.POTETO_WORKSPACE_QA_PILOT != ''/);
  assert.doesNotMatch(qualify, /secrets\.|statuses: write|workflow_dispatch:|merge_group:/);
  assert.match(sign, /needs\.qualify\.outputs\.pr_number != ''/);
  assert.match(sign, /repository: perfectuser21\/cecelia\n\s+ref: 10e94d72a80d4db150a0911328c55250c7225917/);
  assert.match(sign, /persist-credentials: false/);
  assert.match(sign, /checkPotetoMergeCandidate\(\{/);
  assert.match(sign, /number: process\.env\.POTETO_PR_NUMBER/);
  assert.match(sign, /expectedHead: process\.env\.POTETO_EXPECTED_HEAD/);
  assert.match(sign, /independent: true,\s+launchQa: true/);
  assert.doesNotMatch(sign, /completedCi|pull-requests: write|contents: write|gh pr merge/);
});
