import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const repo = 'perfectuser21/zenithjoy-workspace';
const head = 'a'.repeat(40);
const base = 'b'.repeat(40);
const path = '.github/workflows/ci-l3-code.yml';
const github = `https://api.github.com/repos/${repo}/pulls`;
const brain = 'http://100.79.41.61:5221/api/brain/internal/coding-merge/recover-ci';
const binding = { repo, pr: 2666, head, run: 47050307406, attempt: 2 };
const expectedRun = {
  id: binding.run, run_attempt: binding.attempt, status: 'completed', event: 'pull_request',
  conclusion: 'failure', workflow_id: 248866843, path,
  repository: { full_name: repo }, head_repository: { full_name: repo },
  head_branch: 'cp-recovery-pilot', head_sha: head,
};

function fixture() {
  const run = {
    id: binding.run, run_attempt: binding.attempt, workflow_id: 248866843, path,
    event: 'pull_request', status: 'completed', conclusion: 'failure',
    created_at: '2026-12-03T10:00:01Z',
    repository: { full_name: repo }, head_repository: { full_name: repo },
    head_branch: 'cp-recovery-pilot', head_sha: head, pull_requests: [],
  };
  const pull = {
    number: binding.pr, state: 'open', draft: false, merged: false,
    created_at: '2026-12-03T10:00:00Z',
    base: { ref: 'main', sha: base, repo: { full_name: repo } },
    head: { ref: run.head_branch, sha: head, repo: { full_name: repo } },
  };
  const mainWorkflow = { type: 'file', path, sha: 'c'.repeat(40) };
  const headWorkflow = { ...mainWorkflow };
  const liveRun = structuredClone(run);
  const reads = [];
  const readGitHub = async endpoint => {
    reads.push(endpoint);
    const files = {
      [`repos/${repo}/actions/runs/${binding.run}`]: liveRun,
      ['repos/' + repo + '/actions/workflows/248866843/runs?' + new URLSearchParams({
        branch: run.head_branch, event: 'pull_request', head_sha: head, per_page: '1',
      })]: { workflow_runs: [liveRun] },
      ['repos/' + repo + '/pulls?' + new URLSearchParams({
        state: 'open', base: 'main', per_page: '2', head: 'perfectuser21:' + run.head_branch,
      })]: [{ number: binding.pr }],
      [`repos/${repo}/pulls/${binding.pr}`]: pull,
      [`repos/${repo}/contents/${path}?ref=${base}`]: mainWorkflow,
      [`repos/${repo}/contents/${path}?ref=${head}`]: headWorkflow,
    };
    assert.ok(Object.hasOwn(files, endpoint));
    return files[endpoint];
  };
  const input = {
    event: { action: 'completed', repository: { full_name: repo }, workflow_run: run },
    eventName: 'workflow_run', repository: repo, ref: 'refs/heads/main',
    readGitHub,
  };
  return { input, run, liveRun, pull, headWorkflow, reads };
}

test('仅当前可信 L3 失败允许续跑，成功仍由签名验收入口消费', async () => {
  const { qualifyWorkspaceQa, qualifyWorkspaceRecovery } = await import('../workspace-poteto-qa-trigger.mjs');
  const current = fixture();
  assert.deepEqual(await qualifyWorkspaceRecovery(current.input), {
    prNumber: binding.pr, head, base, runId: binding.run, runAttempt: binding.attempt, run: expectedRun,
  });
  assert.equal(await qualifyWorkspaceQa(current.input), null);
  for (const patch of [
    ({ input }) => { input.ref = 'refs/heads/foreign'; },
    ({ run }) => { run.conclusion = 'success'; },
    ({ run }) => { run.head_repository = { full_name: 'other/fork' }; },
    ({ run }) => { run.workflow_id++; },
    ({ run }) => { run.head_branch = 'feature/unmanaged-work'; },
    ({ run }) => { run.pull_requests = [{ number: 2667 }]; },
    ({ liveRun }) => { liveRun.conclusion = 'cancelled'; },
    ({ liveRun }) => { liveRun.run_attempt++; },
    ({ liveRun }) => { liveRun.head_branch = 'cp-other'; },
    ({ pull }) => { pull.state = 'closed'; },
    ({ pull }) => { pull.created_at = '2026-12-03T10:00:02Z'; },
    ({ pull }) => { pull.head.sha = base; },
    ({ headWorkflow }) => { headWorkflow.sha = base; },
  ]) {
    const current = fixture();
    patch(current);
    assert.equal(await qualifyWorkspaceRecovery(current.input), null);
  }
});

test('候选晚登记按实际失败任务而非通知内容找回原运行及 attempt', async () => {
  const { qualifyWorkspaceRecovery } = await import('../workspace-poteto-qa-trigger.mjs');
  const current = fixture();
  current.input.eventName = 'repository_dispatch';
  current.input.event = {
    action: 'poteto-workspace-candidate-ready-v1', repository: { full_name: repo },
    client_payload: { repo, pr: binding.pr, head },
  };
  const observed = await qualifyWorkspaceRecovery(current.input);
  assert.equal(observed?.prNumber, binding.pr);
  assert.equal(observed?.runId, binding.run);
  assert.equal(observed?.runAttempt, binding.attempt);
  assert.deepEqual(observed?.run, expectedRun);
  current.liveRun.status = 'in_progress';
  assert.equal(await qualifyWorkspaceRecovery(current.input), null);
});

test('中央客户端按分支选到重开 PR 时阻止唯一的 Brain 出站 POST', async () => {
  const { wakeQualifiedWorkspaceRecovery } = await import('../workspace-poteto-ci-recovery.mjs');
  const { run } = fixture();
  for (const numbers of [2666, 2667]) {
    const outbound = [];
    const fetchFn = async (url, options) => {
      outbound.push({ url, method: options.method, body: options.body });
      if (url === github) return Response.json([{ number: numbers }]);
      return Response.json({ status: 'launched', pr: numbers }, { status: 202 });
    };
    const wakeRecovery = async ({ fetchFn }) => {
      const prs = await (await fetchFn(github, { redirect: 'error' })).json();
      const response = await fetchFn(brain, {
        method: 'POST', redirect: 'error', body: JSON.stringify({ ...binding, pr: prs[0].number }),
      }).catch(() => null);
      return response.json();
    };
    const observed = await wakeQualifiedWorkspaceRecovery({ run, binding, wakeRecovery, fetchFn });
    if (numbers === binding.pr) {
      assert.deepEqual(observed, { status: 'launched', pr: binding.pr });
      assert.deepEqual(JSON.parse(outbound[1].body), binding);
    } else {
      assert.deepEqual(observed, { code: 'MANAGED_CI_RECOVERY_INELIGIBLE' });
      assert.deepEqual(outbound.map(request => request.url), [github]);
    }
  }
});

test('出站边界拒绝五项身份中任一漂移，以及意外写入目标', async () => {
  const { wakeQualifiedWorkspaceRecovery } = await import('../workspace-poteto-ci-recovery.mjs');
  const { run } = fixture();
  for (const changedRun of [
    { ...run, id: binding.run + 1 },
    { ...run, run_attempt: binding.attempt + 1 },
    { ...run, head_sha: base },
  ]) {
    const wakeRecovery = () => assert.fail('当前事件必须与资格结果一致');
    assert.deepEqual(await wakeQualifiedWorkspaceRecovery({ run: changedRun, binding, wakeRecovery }), {
      outcome: 'MANAGED_CI_RECOVERY_INELIGIBLE',
    });
  }
  for (const [url, method, body] of [
    [brain, 'POST', { ...binding, repo: 'other/workspace' }],
    [brain, 'POST', { ...binding, pr: 2667 }],
    [brain, 'POST', { ...binding, head: base }],
    [brain, 'POST', { ...binding, run: binding.run + 1 }],
    [brain, 'POST', { ...binding, attempt: binding.attempt + 1 }],
    [brain, 'POST', { ...binding, extra: true }],
    [brain, 'POST', 'bad JSON'],
    [brain, 'GET', binding],
    [github, 'POST', binding],
    [`${brain}/other`, 'POST', binding],
  ]) {
    const wakeRecovery = ({ fetchFn }) => fetchFn(url, {
      method, redirect: 'error', body: typeof body === 'string' ? body : JSON.stringify(body),
    });
    const fetchFn = () => assert.fail('资格未授权的请求不得出站');
    const response = await wakeQualifiedWorkspaceRecovery({ run, binding, wakeRecovery, fetchFn });
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { code: 'MANAGED_CI_RECOVERY_INELIGIBLE' });
  }
});

test('中央有限等待结束时保留精确的未确认退出回执，未知故障仍报错', async () => {
  const { wakeQualifiedWorkspaceRecovery } = await import('../workspace-poteto-ci-recovery.mjs');
  const { run } = fixture();
  const code = 'MANAGED_CI_RECOVERY_OLD_RUN_UNCONFIRMED';
  for (const lastReceipt of [code, 'unavailable']) {
    const posted = [];
    const fetchFn = async (url, request) => {
      assert.equal(url, brain);
      posted.push(JSON.parse(request.body));
      if (posted.length === 1 || lastReceipt === code) return Response.json({ code }, { status: 409 });
      throw Error('network unavailable');
    };
    const wakeRecovery = async ({ fetchFn }) => {
      const request = { method: 'POST', redirect: 'error', body: JSON.stringify(binding) };
      for (const index of [1, 2]) {
        const response = await fetchFn(brain, request).catch(() => null);
        if (index === 1) assert.deepEqual(await response.json(), { code });
      }
      throw Error('POTETO_CI_RECOVERY_DEADLINE');
    };
    const wake = () => wakeQualifiedWorkspaceRecovery({ run, binding, wakeRecovery, fetchFn });
    if (lastReceipt === code) assert.deepEqual(await wake(), { outcome: code });
    else await assert.rejects(wake, /POTETO_CI_RECOVERY_DEADLINE/);
    assert.deepEqual(posted, [binding, binding]);
  }
});

test('失败续跑由工作流隔离权限和秘密，仅运行固定可信代码', () => {
  const source = readFileSync(new URL('../../workspace-poteto-ci-recovery-pilot.yml', import.meta.url), 'utf8');
  const [qualify, recover] = source.split(/^  recover:$/m);
  assert.match(qualify, /workflow_run:\n\s+workflows: \[L3 Code Gate\]\n\s+types: \[completed\]/);
  assert.match(qualify, /repository_dispatch:\n\s+types: \[poteto-workspace-candidate-ready-v1\]/);
  assert.doesNotMatch(source, /POTETO_WORKSPACE_CI_RECOVERY_PILOT/);
  assert.match(qualify, /github\.event\.workflow_run\.conclusion == 'failure'/);
  assert.doesNotMatch(qualify, /secrets\./);
  assert.match(qualify, /ref: \$\{\{ github\.sha \}\}/);
  assert.match(recover, /ref: \$\{\{ github\.sha \}\}/);
  assert.match(recover, /repository: perfectuser21\/cecelia\n\s+ref: [a-f0-9]{40}/);
  assert.match(recover, /wakeQualifiedWorkspaceRecovery\(/);
  assert.match(recover, /needs\.qualify\.outputs\.run_attempt/);
  assert.match(recover, /JSON\.parse\(process\.env\.POTETO_L3_RUN_SOURCE\)/);
  assert.doesNotMatch(recover, /actions: read|GITHUB_EVENT_PATH/);
  assert.doesNotMatch(source, /\bwrite:|: write|gh pr merge|github\.event\.workflow_run\.head_sha|workflow_dispatch:/);
});
