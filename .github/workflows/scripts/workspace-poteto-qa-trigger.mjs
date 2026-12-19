import { appendFile, readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const repo = 'perfectuser21/zenithjoy-workspace';
const apiPath = `repos/${repo}`;
const apiBase = 'https://api.github.com/';
const repoId = 1149378826;
const workflowId = 248866843;
const workflowPath = '.github/workflows/ci-l3-code.yml';
const candidateEvent = 'poteto-workspace-candidate-ready-v1';
const sha = /^[a-f0-9]{40}$/;
const managedBranch = /^cp-[A-Za-z0-9_-]{1,120}$/;
const validPr = number => Number.isSafeInteger(number) && number > 0 && number <= 999999999;
const validBranch = branch => typeof branch === 'string' && branch.length > 0 && branch.length <= 255;

function isCompletedL3Run(run, conclusion) {
  return Number.isSafeInteger(run?.id) && run.id > 0
    && Number.isSafeInteger(run.run_attempt) && run.run_attempt > 0
    && typeof run.created_at === 'string' && Number.isFinite(Date.parse(run.created_at))
    && run.workflow_id === workflowId && run.path === workflowPath
    && run.event === 'pull_request' && run.status === 'completed' && run.conclusion === conclusion
    && run.repository?.full_name === repo && run.head_repository?.full_name === repo
    && sha.test(run.head_sha ?? '') && validBranch(run.head_branch);
}

function isCurrentPull(pull, number, head, branch) {
  return pull?.number === number && pull.state === 'open' && pull.draft === false && pull.merged === false
    && pull.head?.repo?.full_name === repo && pull.head.sha === head && pull.head.ref === branch
    && pull.base?.repo?.full_name === repo && pull.base.ref === 'main' && sha.test(pull.base.sha ?? '');
}

function matchesKnownFields(object, expected) {
  return Object.entries(expected).every(([key, value]) => object?.[key] == null || object[key] === value);
}

function matchesAssociatedPull(run, number, head) {
  const associations = run.pull_requests;
  if (associations == null) return true;
  if (!Array.isArray(associations)) return false;
  if (associations.length === 0) return true;

  // GitHub 的关联对象通常只有最小仓库数据，缺失字段由后续直接读取 PR 补证。
  const expectedRepo = { id: repoId, url: `${apiBase}${apiPath}`, name: 'zenithjoy-workspace', full_name: repo };
  const listed = associations.filter(association => association != null);
  const [association] = listed;
  return listed.length === 1 && association.number === number
    && matchesKnownFields(association.head, { sha: head, ref: run.head_branch })
    && matchesKnownFields(association.base, { ref: 'main' })
    && matchesKnownFields(association.head?.repo, expectedRepo)
    && matchesKnownFields(association.base?.repo, expectedRepo);
}

function isWorkflowBlob(file) {
  return file?.type === 'file' && file.path === workflowPath && sha.test(file.sha ?? '');
}

async function readCandidateRun(event, readGitHub) {
  const candidate = event.client_payload;
  if (event.action !== candidateEvent || !candidate || Object.keys(candidate).sort().join(',') !== 'head,pr,repo'
    || candidate.repo !== repo || !validPr(candidate.pr)
    || typeof candidate.head !== 'string' || !sha.test(candidate.head)) return null;
  const pull = await readGitHub(apiPath + '/pulls/' + candidate.pr);
  const branch = pull?.head?.ref;
  if (!validBranch(branch) || !isCurrentPull(pull, candidate.pr, candidate.head, branch)) return null;

  const search = new URLSearchParams({ branch, event: 'pull_request', head_sha: candidate.head, per_page: '1' });
  const report = await readGitHub(apiPath + '/actions/workflows/' + workflowId + '/runs?' + search);
  if (!Array.isArray(report?.workflow_runs) || report.workflow_runs.length !== 1) return null;
  const [run] = report.workflow_runs;
  return run?.head_sha === candidate.head && run.head_branch === branch ? { pr: candidate.pr, run } : null;
}

async function qualifyWorkspaceL3({ event, eventName, repository, ref, readGitHub }, conclusion) {
  if (ref !== 'refs/heads/main' || repository !== repo || event?.repository?.full_name !== repo) return null;
  // A candidate notification is only a hint to find the current L3 source.
  const notified = eventName === 'repository_dispatch' ? await readCandidateRun(event, readGitHub) : null;
  const eventRun = eventName === 'workflow_run' && event.action === 'completed' ? event.workflow_run : notified?.run;
  if (!isCompletedL3Run(eventRun, conclusion)
    || (conclusion === 'failure' && !managedBranch.test(eventRun.head_branch))) return null;
  const { head_sha: head, head_branch: branch } = eventRun;

  const liveRun = await readGitHub(apiPath + '/actions/runs/' + eventRun.id);
  if (!isCompletedL3Run(liveRun, conclusion) || liveRun.id !== eventRun.id
    || liveRun.run_attempt !== eventRun.run_attempt || liveRun.created_at !== eventRun.created_at
    || liveRun.head_sha !== head
    || liveRun.head_branch !== branch) return null;

  const search = new URLSearchParams({ state: 'open', base: 'main', per_page: '2', head: 'perfectuser21:' + branch });
  const pulls = await readGitHub(apiPath + '/pulls?' + search);
  if (!Array.isArray(pulls) || pulls.length !== 1) return null;
  const prNumber = pulls[0]?.number;
  if (!validPr(prNumber) || (notified && prNumber !== notified.pr)
    || !matchesAssociatedPull(eventRun, prNumber, head)
    || !matchesAssociatedPull(liveRun, prNumber, head)) return null;

  const pull = await readGitHub(apiPath + '/pulls/' + prNumber);
  if (!isCurrentPull(pull, prNumber, head, branch) || typeof pull.created_at !== 'string'
    || !(Date.parse(pull.created_at) <= Date.parse(liveRun.created_at))) return null;
  const base = pull.base.sha;

  // GitHub's workflow ID is unchanged when a PR edits the workflow file.
  const [baseWorkflow, headWorkflow] = await Promise.all([base, head].map(revision =>
    readGitHub(apiPath + '/contents/' + workflowPath + '?ref=' + revision)));
  if (!isWorkflowBlob(baseWorkflow) || !isWorkflowBlob(headWorkflow) || baseWorkflow.sha !== headWorkflow.sha) return null;
  return { prNumber, head, base, branch, runId: liveRun.id, runAttempt: liveRun.run_attempt };
}

export async function qualifyWorkspaceQa(input) {
  const matched = await qualifyWorkspaceL3(input, 'success');
  return matched && { prNumber: matched.prNumber, head: matched.head, base: matched.base };
}

export async function qualifyWorkspaceRecovery(input) {
  const matched = await qualifyWorkspaceL3(input, 'failure');
  if (!matched) return null;
  const { prNumber, head, base, branch, runId, runAttempt } = matched;
  return { prNumber, head, base, runId, runAttempt, run: {
    id: runId, run_attempt: runAttempt, workflow_id: workflowId, path: workflowPath,
    status: 'completed', event: 'pull_request', conclusion: 'failure',
    repository: { full_name: repo }, head_repository: { full_name: repo }, head_branch: branch, head_sha: head,
  } };
}

async function readGitHub(endpoint) {
  const token = process.env.GH_TOKEN;
  if (!token) throw Error('缺少 GitHub 只读令牌');
  const response = await fetch(`${apiBase}${endpoint}`, {
    redirect: 'error',
    headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw Error(`GitHub 读回失败（HTTP ${response.status}）`);
  return response.json();
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const recover = process.argv[2] === 'recovery';
    const qualify = recover ? qualifyWorkspaceRecovery : qualifyWorkspaceQa;
    const qualified = await qualify({
      event: JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, 'utf8')),
      eventName: process.env.GITHUB_EVENT_NAME,
      repository: process.env.GITHUB_REPOSITORY,
      ref: process.env.GITHUB_REF,
      readGitHub,
    });
    if (qualified) {
      const candidate = `pr_number=${qualified.prNumber}\nhead=${qualified.head}\nbase=${qualified.base}\n`;
      const failure = recover
        ? `run_id=${qualified.runId}\nrun_attempt=${qualified.runAttempt}\nrun_source=${JSON.stringify(qualified.run)}\n` : '';
      await appendFile(process.env.GITHUB_OUTPUT, candidate + failure);
    } else {
      console.log('当前事件没有符合约束的 Workspace PR');
    }
  } catch {
    console.error('无法核验 Workspace L3 完成事件和当前 PR');
    process.exitCode = 1;
  }
}
