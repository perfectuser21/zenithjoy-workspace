import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const repo = 'perfectuser21/zenithjoy-workspace';
const head = 'a'.repeat(40);
const base = 'b'.repeat(40);
const workflowPath = '.github/workflows/ci-l3-code.yml';
const blob = 'c'.repeat(40);
const moduleUrl = new URL('../workspace-poteto-qa-trigger.mjs', import.meta.url);
const pullsForBranch = branch => 'repos/' + repo + '/pulls?' + new URLSearchParams({
  state: 'open', base: 'main', per_page: '2', head: 'perfectuser21:' + branch,
});
const runsForHead = branch => 'repos/' + repo + '/actions/workflows/248866843/runs?' + new URLSearchParams({
  branch, event: 'pull_request', head_sha: head, per_page: '1',
});

async function implementation() {
  assert.ok(existsSync(moduleUrl), '必须用真实入口核对 L3 run 和当前 PR');
  return import(moduleUrl);
}

function fixture(branch = 'cp-qa-pilot') {
  const eventRun = {
    id: 47050307406, run_attempt: 1, workflow_id: 248866843, path: workflowPath,
    event: 'pull_request', status: 'completed', conclusion: 'success',
    created_at: '2026-12-03T10:00:01Z',
    repository: { full_name: repo }, head_repository: { full_name: repo },
    head_branch: branch, head_sha: head, pull_requests: [],
  };
  const event = { action: 'completed', repository: { full_name: repo }, workflow_run: eventRun };
  const liveRun = structuredClone(eventRun);
  const pull = {
    number: 2666, state: 'open', draft: false, merged: false,
    created_at: '2026-12-03T10:00:00Z',
    base: { ref: 'main', sha: base, repo: { full_name: repo } },
    head: { ref: eventRun.head_branch, sha: head, repo: { full_name: repo } },
  };
  const baseWorkflow = { type: 'file', path: workflowPath, sha: blob };
  const headWorkflow = structuredClone(baseWorkflow);
  const files = {
    ['repos/' + repo + '/actions/runs/' + eventRun.id]: liveRun,
    [pullsForBranch(branch)]: [{ number: 2666 }],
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
  const input = { event, eventName: 'workflow_run', repository: repo, ref: 'refs/heads/main', readGitHub };
  return { input, eventRun, liveRun, pull, baseWorkflow, headWorkflow, requests, files };
}

test('无仓库变量时自动发现唯一当前同仓 PR，兼容 GitHub 空 pull_requests', async () => {
  const { qualifyWorkspaceQa } = await implementation();
  const { input, requests, files } = fixture();
  assert.deepEqual(await qualifyWorkspaceQa(input), { prNumber: 2666, head, base });
  assert.deepEqual(requests.sort(), Object.keys(files).sort());
});

test('签名接受正常的同仓 feature 分支，查询参数仍绑定原分支', async () => {
  const { qualifyWorkspaceQa } = await implementation();
  const branch = 'feature/workspace-check';
  const { input, requests } = fixture(branch);
  assert.deepEqual(await qualifyWorkspaceQa(input), { prNumber: 2666, head, base });
  assert.ok(requests.includes(pullsForBranch(branch)));
});

test('同分支不存在当前 PR 或有歧义时不读取任何候选', async () => {
  const { qualifyWorkspaceQa } = await implementation();
  for (const result of [[], [{ number: 2666 }, { number: 2667 }], [{ number: 0 }], null]) {
    const { input, requests, files, eventRun } = fixture();
    files[pullsForBranch(eventRun.head_branch)] = result;
    assert.equal(await qualifyWorkspaceQa(input), null);
    assert.deepEqual(requests.sort(), ['repos/' + repo + '/actions/runs/' + eventRun.id, pullsForBranch(eventRun.head_branch)].sort());
  }
});

test('关联缺失时拒绝早于当前 PR 的旧运行，并保留同秒创建的有效运行', async () => {
  const { qualifyWorkspaceQa } = await implementation();
  const { input, pull, liveRun } = fixture();
  pull.created_at = '2026-12-03T10:00:02Z';
  assert.equal(await qualifyWorkspaceQa(input), null);
  pull.created_at = liveRun.created_at;
  assert.deepEqual(await qualifyWorkspaceQa(input), { prNumber: 2666, head, base });
});

function lateCandidate() {
  const context = fixture();
  context.input.eventName = 'repository_dispatch';
  context.input.event = {
    action: 'poteto-workspace-candidate-ready-v1',
    repository: { full_name: repo },
    client_payload: { repo, pr: 2666, head },
  };
  context.files[runsForHead(context.eventRun.head_branch)] = { workflow_runs: [context.liveRun] };
  return context;
}

test('候选晚于 L3 落账时重新发现该 PR 最新的可信成功运行', async () => {
  const { qualifyWorkspaceQa } = await implementation();
  const { input, requests, eventRun } = lateCandidate();
  assert.deepEqual(await qualifyWorkspaceQa(input), { prNumber: 2666, head, base });
  assert.ok(requests.includes(runsForHead(eventRun.head_branch)));
  assert.ok(requests.includes('repos/' + repo + '/actions/runs/' + eventRun.id));
});

test('候选通知不接受冒充的仓、分支、提交和运行，也不抢进行中的 L3', async () => {
  const { qualifyWorkspaceQa } = await implementation();
  for (const patch of [
    ({ input }) => { input.event.action = 'other-event'; },
    ({ input }) => { input.event.client_payload.repo = 'other/workspace'; },
    ({ input }) => { input.event.client_payload.pr = '2666'; },
    ({ input }) => { input.event.client_payload.head = head.slice(0, 7); },
    ({ input }) => { input.event.client_payload.head = base; },
    ({ input }) => { input.event.client_payload.run = 47050307406; },
    ({ input }) => { input.ref = 'refs/heads/cp-other'; },
    ({ pull }) => { pull.draft = true; },
    ({ liveRun }) => { liveRun.status = 'in_progress'; },
    ({ liveRun }) => { liveRun.conclusion = 'failure'; },
    ({ liveRun }) => { liveRun.workflow_id++; },
    ({ liveRun }) => { liveRun.head_sha = base; },
    ({ liveRun }) => { liveRun.head_branch = 'cp-other'; },
    ({ eventRun, files }) => { files[runsForHead(eventRun.head_branch)] = { workflow_runs: [] }; },
  ]) {
    const context = lateCandidate();
    patch(context);
    assert.equal(await qualifyWorkspaceQa(context.input), null);
  }
});

function associatedPr() {
  const repoRef = { id: 1149378826, name: 'zenithjoy-workspace', url: `https://api.github.com/repos/${repo}` };
  return {
    number: 2666,
    head: { ref: 'cp-qa-pilot', sha: head, repo: { ...repoRef } },
    base: { ref: 'main', sha: 'd'.repeat(40), repo: { ...repoRef } },
  };
}

test('接受 GitHub 返回的同仓 PR 关联，以及省略、空或可空的关联字段', async () => {
  const { qualifyWorkspaceQa } = await implementation();
  const cases = [
    [undefined, null],
    [[null, associatedPr()], [associatedPr()]],
    [[{ number: 2666, head: null, base: { ref: null, repo: null } }], []],
  ];
  for (const [eventAssociations, liveAssociations] of cases) {
    const { input, eventRun, liveRun } = fixture();
    if (eventAssociations === undefined) delete eventRun.pull_requests;
    else eventRun.pull_requests = eventAssociations;
    liveRun.pull_requests = liveAssociations;
    assert.deepEqual(await qualifyWorkspaceQa(input), { prNumber: 2666, head, base });
  }
});

test('事件和 REST 读回的非空关联列表必须唯一且与当前 PR 一致', async () => {
  const { qualifyWorkspaceQa } = await implementation();
  for (const source of ['eventRun', 'liveRun']) {
    for (const patch of [
      (pr, list) => { list.push({ number: 2667 }); },
      (pr, list) => { list.push(pr); },
      pr => { pr.number = 2667; },
      pr => { pr.head.sha = base; },
      pr => { pr.head.ref = 'cp-drift'; },
      pr => { pr.head.repo.id++; },
      pr => { pr.head.repo.url = 'https://api.github.com/repos/other/zenithjoy-workspace'; },
      pr => { pr.base.ref = 'staging'; },
      pr => { pr.base.repo.name = 'other'; },
      pr => { pr.base.repo.full_name = 'other/zenithjoy-workspace'; },
    ]) {
      const context = fixture();
      const association = associatedPr();
      const associations = [null, association];
      patch(association, associations);
      context[source].pull_requests = associations;
      assert.equal(await qualifyWorkspaceQa(context.input), null);
      assert.equal(context.requests.some(endpoint => endpoint.includes('/pulls/')), false);
    }
  }
});

test('fork、非主线和错误事件均不读取 API', async () => {
  const { qualifyWorkspaceQa } = await implementation();
  for (const patch of [
    ({ input }) => { input.ref = 'refs/heads/cp-untrusted'; },
    ({ input }) => { input.eventName = 'pull_request'; },
    ({ input }) => { input.repository = 'third-party/workspace'; },
    ({ input }) => { input.event.action = 'requested'; },
    ({ eventRun }) => { eventRun.head_repository.full_name = 'third-party/workspace'; },
    ({ eventRun }) => { eventRun.event = 'push'; },
    ({ eventRun }) => { eventRun.status = 'in_progress'; },
    ({ eventRun }) => { eventRun.created_at = null; },
    ({ eventRun }) => { eventRun.conclusion = 'failure'; },
    ({ eventRun }) => { eventRun.workflow_id++; },
    ({ eventRun }) => { eventRun.path = '.github/workflows/foreign.yml'; },
    ({ eventRun }) => { eventRun.id = '../../../other'; },
    ({ eventRun }) => { eventRun.run_attempt = 0; },
  ]) {
    const context = fixture();
    patch(context);
    assert.equal(await qualifyWorkspaceQa(context.input), null);
    assert.deepEqual(context.requests, []);
  }
});

test('拒绝 REST 读回的旧 attempt、分支漂移、fork 和实际未成功 run', async () => {
  const { qualifyWorkspaceQa } = await implementation();
  for (const change of [
    { run_attempt: 2 },
    { head_branch: 'cp-drift' },
    { head_sha: base },
    { head_repository: { full_name: 'third-party/workspace' } },
    { id: 47050307407 },
    { workflow_id: 42 },
    { path: '.github/workflows/foreign.yml' },
    { status: 'in_progress' },
    { created_at: '2026-12-03T10:00:31Z' },
    { conclusion: 'failure' },
  ]) {
    const context = fixture();
    Object.assign(context.liveRun, change);
    assert.equal(await qualifyWorkspaceQa(context.input), null);
  }
});

test('只读唯一 PR，拒绝当前提交、分支、仓库、主干或状态不一致', async () => {
  const { qualifyWorkspaceQa } = await implementation();
  for (const patch of [
    ({ pull }) => { pull.number = 2667; },
    ({ pull }) => { pull.state = 'closed'; },
    ({ pull }) => { pull.draft = true; },
    ({ pull }) => { pull.merged = true; },
    ({ pull }) => { pull.created_at = null; },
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
    assert.equal(await qualifyWorkspaceQa(context.input), null);
    assert.equal(context.requests.filter(endpoint => endpoint.includes('/pulls/')).length, 1);
  }
});

test('签名入口只消费可信 workflow_run，签名阶段固定中央实现与 PR 身份', () => {
  const source = readFileSync(new URL('../../workspace-poteto-qa-pilot.yml', import.meta.url), 'utf8');
  const [qualify, sign] = source.split(/^  sign:$/m);
  assert.match(qualify, /workflow_run:\n\s+workflows: \[L3 Code Gate\]\n\s+types: \[completed\]/);
  assert.match(qualify, /repository_dispatch:\n\s+types: \[poteto-workspace-candidate-ready-v1\]/);
  assert.match(qualify, /github\.ref == 'refs\/heads\/main'/);
  assert.doesNotMatch(source, /POTETO_WORKSPACE_QA_PILOT/);
  assert.doesNotMatch(qualify, /secrets\.|statuses: write|workflow_dispatch:|merge_group:/);
  assert.match(sign, /needs\.qualify\.outputs\.pr_number != ''/);
  assert.match(sign, /repository: perfectuser21\/cecelia\n\s+ref: 4440f498d73665f38d8092758bec3c87f54d39a3/);
  assert.match(sign, /persist-credentials: false/);
  assert.match(sign, /checkPotetoMergeCandidate\(\{/);
  assert.match(sign, /number: process\.env\.POTETO_PR_NUMBER/);
  assert.match(sign, /expectedHead: process\.env\.POTETO_EXPECTED_HEAD/);
  assert.match(sign, /expectedBase: process\.env\.POTETO_EXPECTED_BASE/);
  assert.match(sign, /requireRegisteredCandidate: true/);
  assert.match(sign, /independent: true,\s+launchQa: true/);
  assert.doesNotMatch(sign, /completedCi|pull-requests: write|contents: write|gh pr merge/);
  const actions = [...source.matchAll(/^\s*- uses: (.+)@(\S+) # (v[24])$/gm)].map(([, name, ref, version]) => [name, ref, version]);
  assert.deepEqual(actions, [
    ['actions/checkout', '11d5960a326750d5838078e36cf38b85af677262', 'v4'],
    ['actions/setup-node', '49933ea5288caeca8642d1e84afbd3f7d6820020', 'v4'],
    ['actions/checkout', '11d5960a326750d5838078e36cf38b85af677262', 'v4'],
    ['actions/setup-node', '49933ea5288caeca8642d1e84afbd3f7d6820020', 'v4'],
    ['tailscale/github-action', '4e4c49acaa9818630ce0bd7a564372c17e33fb4d', 'v2'],
  ]);
});
