import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const repo = 'perfectuser21/zenithjoy-workspace';
const api = 'https://api.github.com/repos/' + repo;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const sha = value => typeof value === 'string' && /^[0-9a-f]{40}$/.test(value);
const text = value => typeof value === 'string' && value.trim().length > 0;

function requireMatch(condition, message) {
  if (!condition) throw Error(message);
}

function matchesReport(report, candidate, selection, pr) {
  if (!text(report?.verifier) || report.verifier.trim() === selection.actor.trim() ||
      !['PASS', 'PASS+NOTES'].includes(report.result) ||
      report.head_sha !== pr.head || report.base_sha !== pr.base ||
      !/^[0-9a-f]{64}$/.test(report.sha256)) return false;
  return selection.acceptance.some(key => {
    const digest = candidate.dod_evidence?.[key];
    if (!/^[0-9a-f]{64}$/.test(digest)) return false;
    if (digest === report.sha256) return true;
    return candidate.dod_report_links?.some(link =>
      link.criterion === key && link.original_sha256 === digest && link.report_sha256 === report.sha256 &&
      link.head_sha === pr.head && link.base_sha === pr.base && link.verifier === report.verifier);
  });
}

function matchesTask(task, receipt, pr) {
  const { payload, result, claimed_by: actor } = task;
  const selection = result?.coding_pathway_selection;
  const candidate = result?.ship_candidate;
  return task.id === receipt.task_id && task.status === 'in_progress' &&
    ['dev', 'codex_dev'].includes(task.task_type) && payload?.delivery_scope !== 'pr_only' &&
    [repo, 'zenithjoy-workspace'].includes(payload?.repo) && payload.branch === pr.branch &&
    text(actor) && selection?.actor === actor && selection.playbook === receipt.playbook &&
    selection.source_revision === receipt.source_revision && text(selection.intent) &&
    Array.isArray(selection.acceptance) && selection.acceptance.length && selection.acceptance.every(text) &&
    candidate?.schema_version === 1 && candidate.stage === 'candidate' && candidate.task_id === task.id &&
    candidate.actor === actor && (candidate.current_run_id ?? null) === (payload.current_run_id ?? null) &&
    candidate.pr_state === 'OPEN' && candidate.merged === false && candidate.repo === repo &&
    candidate.pr_number === pr.number && candidate.pr_url === `https://github.com/${repo}/pull/${pr.number}` &&
    candidate.head_sha === pr.head && (candidate.branch ?? payload.branch) === pr.branch &&
    Array.isArray(candidate.evidence) &&
    candidate.evidence.some(report => matchesReport(report, candidate, selection, pr));
}

export async function checkOriginalTask(env, { fetchImpl = fetch, wait = sleep, attempts = 61 } = {}) {
  const { PR_NUMBER, GITHUB_RUN_ID, GH_TOKEN, BRAIN_URL, CECELIA_INTERNAL_TOKEN } = env;
  requireMatch(/^[1-9]\d{0,8}$/.test(PR_NUMBER) && /^[1-9]\d*$/.test(GITHUB_RUN_ID) &&
    text(GH_TOKEN) && text(CECELIA_INTERNAL_TOKEN) && text(BRAIN_URL), '缺少原单核验参数');
  const brain = new URL(BRAIN_URL);
  requireMatch(['http:', 'https:'].includes(brain.protocol) && !brain.username && !brain.password, 'Brain 地址无效');

  async function request(url, token, body, timeout = 15000) {
    return fetchImpl(url, {
      method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(timeout),
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
  }

  async function readPull() {
    const response = await request(api + '/pulls/' + PR_NUMBER, GH_TOKEN);
    requireMatch(response.ok, '无法读取 PR');
    const pull = await response.json();
    requireMatch(pull.number === Number(PR_NUMBER) && pull.state === 'open' &&
      pull.base?.repo?.full_name === repo && pull.head?.repo?.full_name === repo && pull.base.ref === 'main' &&
      sha(pull.base.sha) && sha(pull.head.sha) && pull.head.sha !== pull.base.sha &&
      text(pull.head.ref), '需要同仓且目标为 main 的开放 PR');
    return { number: pull.number, head: pull.head.sha, base: pull.base.sha, branch: pull.head.ref };
  }

  const pr = await readPull();
  async function status(state, description) {
    const response = await request(api + '/statuses/' + pr.head, GH_TOKEN, {
      context: 'P-Stack original task', state, description,
      target_url: `https://github.com/${repo}/actions/runs/${GITHUB_RUN_ID}`,
    });
    requireMatch(response.ok, '无法登记原单核验状态');
  }

  const query = new URLSearchParams({ repo, pr: PR_NUMBER, head: pr.head, base: pr.base });
  const deadline = Date.now() + 30 * 60 * 1000;
  async function readBrain(path) {
    const remaining = deadline - Date.now();
    requireMatch(remaining > 0, '等待原单超时');
    const response = await request(new URL('/api/brain/' + path, brain), CECELIA_INTERNAL_TOKEN,
      undefined, Math.min(remaining, 15000));
    if (response.status === 409) return null;
    requireMatch(response.ok, '无法读取原单');
    return response.json();
  }

  await status('pending', '等待 P-Stack 原单和同版独立验证');
  try {
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (attempt > 0) {
        if (Date.now() + 30000 >= deadline) break;
        await wait(30000);
      }
      const receipt = await readBrain('internal/coding-merge/candidate?' + query);
      if (!receipt) continue;
      requireMatch(receipt.verdict === 'pass' && receipt.repo === repo && receipt.pr === pr.number &&
        receipt.head === pr.head && receipt.base === pr.base && uuid.test(receipt.task_id) &&
        text(receipt.playbook) && sha(receipt.source_revision), '候选回执身份不一致');
      const task = await readBrain('tasks/' + receipt.task_id);
      if (!task || !matchesTask(task, receipt, pr)) continue;
      const current = await readPull();
      requireMatch(current.head === pr.head && current.base === pr.base && current.branch === pr.branch,
        '核验期间 PR 已变化');
      await status('success', 'P-Stack 原单、执行者和同版独立验证一致');
      return;
    }
    throw Error('未取得匹配的 P-Stack 原单和独立验证');
  } catch (error) {
    await status('failure', 'P-Stack 原单或独立验证未通过，请核对当前候选并重试');
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  checkOriginalTask(process.env).catch(() => {
    console.error('P-Stack 原单检查失败，请核对原单执行权、候选、独立验收与服务状态。');
    process.exitCode = 1;
  });
}
