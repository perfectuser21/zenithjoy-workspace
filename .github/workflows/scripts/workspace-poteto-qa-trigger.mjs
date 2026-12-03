import { appendFile, readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const repo = 'perfectuser21/zenithjoy-workspace';
const apiPath = `repos/${repo}`;
const apiBase = 'https://api.github.com/';
const repoId = 1149378826;
const workflowId = 248866843;
const workflowPath = '.github/workflows/ci-l3-code.yml';
const sha = /^[a-f0-9]{40}$/;
const pilotBinding = /^([1-9][0-9]{0,8})@([a-f0-9]{40})$/;

function isCompletedL3Run(run, head, conclusion) {
  return Number.isSafeInteger(run?.id) && run.id > 0
    && Number.isSafeInteger(run.run_attempt) && run.run_attempt > 0
    && run.workflow_id === workflowId && run.path === workflowPath
    && run.event === 'pull_request' && run.status === 'completed' && run.conclusion === conclusion
    && run.repository?.full_name === repo && run.head_repository?.full_name === repo
    && run.head_sha === head && typeof run.head_branch === 'string'
    && run.head_branch.length > 0 && run.head_branch.length <= 255;
}

function isSameRepoPilot(pull, number, head, branch) {
  return pull?.number === number && pull.state === 'open' && pull.draft === false && pull.merged === false
    && pull.head?.repo?.full_name === repo && pull.head.sha === head && pull.head.ref === branch
    && pull.base?.repo?.full_name === repo && pull.base.ref === 'main' && sha.test(pull.base.sha ?? '');
}

function matchesKnownFields(object, expected) {
  return Object.entries(expected).every(([key, value]) => object?.[key] == null || object[key] === value);
}

function matchesAssociatedPilot(run, number, head) {
  const associations = run.pull_requests;
  if (associations == null) return true;
  if (!Array.isArray(associations)) return false;
  if (associations.length === 0) return true;

  // GitHub 的关联对象通常只有最小仓库数据，缺失字段由后续直接读取 PR 补证。
  const expectedRepo = { id: repoId, url: `${apiBase}${apiPath}`, name: 'zenithjoy-workspace', full_name: repo };
  const listedPilot = associations.filter(association => association?.number === number);
  return listedPilot.length > 0 && listedPilot.every(association =>
    matchesKnownFields(association.head, { sha: head, ref: run.head_branch })
    && matchesKnownFields(association.base, { ref: 'main' })
    && matchesKnownFields(association.head?.repo, expectedRepo)
    && matchesKnownFields(association.base?.repo, expectedRepo));
}

function isWorkflowBlob(file) {
  return file?.type === 'file' && file.path === workflowPath && sha.test(file.sha ?? '');
}

async function qualifyWorkspacePilot({ event, eventName, repository, ref, pilot, readGitHub }, conclusion) {
  const binding = pilotBinding.exec(pilot ?? '');
  if (!binding || eventName !== 'workflow_run' || ref !== 'refs/heads/main'
    || repository !== repo || event?.action !== 'completed' || event.repository?.full_name !== repo) return null;
  const prNumber = Number(binding[1]);
  const head = binding[2];
  const eventRun = event.workflow_run;
  if (!isCompletedL3Run(eventRun, head, conclusion) || !matchesAssociatedPilot(eventRun, prNumber, head)) return null;

  const liveRun = await readGitHub(`${apiPath}/actions/runs/${eventRun.id}`);
  if (!isCompletedL3Run(liveRun, head, conclusion) || liveRun.id !== eventRun.id
    || liveRun.run_attempt !== eventRun.run_attempt || liveRun.head_branch !== eventRun.head_branch
    || !matchesAssociatedPilot(liveRun, prNumber, head)) return null;

  const pull = await readGitHub(`${apiPath}/pulls/${prNumber}`);
  if (!isSameRepoPilot(pull, prNumber, head, liveRun.head_branch)) return null;

  // 同一个工作流 ID 也可以在 PR 中改写流程文件，必须比对固定提交中的内容。
  const [baseWorkflow, headWorkflow] = await Promise.all([pull.base.sha, head].map(revision =>
    readGitHub(`${apiPath}/contents/${workflowPath}?ref=${revision}`)));
  if (!isWorkflowBlob(baseWorkflow) || !isWorkflowBlob(headWorkflow) || baseWorkflow.sha !== headWorkflow.sha) return null;
  return { prNumber, head, runId: liveRun.id, runAttempt: liveRun.run_attempt };
}

export async function qualifyWorkspaceQaPilot(input) {
  const matched = await qualifyWorkspacePilot(input, 'success');
  return matched && { prNumber: matched.prNumber, head: matched.head };
}

export function qualifyWorkspaceRecoveryPilot(input) {
  return qualifyWorkspacePilot(input, 'failure');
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
    const qualify = recover ? qualifyWorkspaceRecoveryPilot : qualifyWorkspaceQaPilot;
    const qualified = await qualify({
      event: JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, 'utf8')),
      eventName: process.env.GITHUB_EVENT_NAME,
      repository: process.env.GITHUB_REPOSITORY,
      ref: process.env.GITHUB_REF,
      pilot: recover ? process.env.POTETO_WORKSPACE_CI_RECOVERY_PILOT : process.env.POTETO_WORKSPACE_QA_PILOT,
      readGitHub,
    });
    if (qualified) {
      const candidate = `pr_number=${qualified.prNumber}\nhead=${qualified.head}\n`;
      const failure = recover ? `run_id=${qualified.runId}\nrun_attempt=${qualified.runAttempt}\n` : '';
      await appendFile(process.env.GITHUB_OUTPUT, candidate + failure);
    } else {
      console.log('当前事件不在 Workspace 试点范围内');
    }
  } catch {
    console.error('无法核验 Workspace L3 完成事件和试点 PR');
    process.exitCode = 1;
  }
}
