import { releaseContract, REPO } from './acceptance-record.mjs';

const prefix = 'workspace-staging-tasks/';
const web = names => ['api', 'dashboard'].filter(name => names.includes(name));

export function usesTaskContract(selection, names) {
  const markers = (selection.intent ?? '').split(/[\r\n\u2028\u2029]/).filter(line => line.trimStart().startsWith(prefix));
  if (!markers.length) return false;
  const targets = web(names);
  need(markers.length === 1 && targets.length && markers[0] === prefix + 'v1 ' + releaseContract(targets).spec_sha,
    '冻结预发合同与实际目标或规程不符，仅支持 replay 诊断');
  return true;
}

function need(ok, message) {
  if (!ok) throw Error(message);
}

const uuid = id => typeof id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id);
export async function readTask(id, request) {
  need(uuid(id), '缺有效 Brain 任务 UUID');
  const task = await request('/api/brain/tasks/' + id);
  need(task?.id === id, 'Brain 任务读回身份不符');
  return task;
}

export function requireTaskActor(task, role) {
  const actor = task?.claimed_by;
  need(typeof actor === 'string' && actor.trim(),
    role + '身份缺证（任务 ' + task?.id + '），需由 Brain 提供绑定该任务与本次运行的受保护身份回执');
  return actor;
}

export function verifyOrigin(task, pr, sha) {
  const owner = requireTaskActor(task, '原单执行者');
  const candidate = task.result?.ship_candidate;
  need(uuid(task.id) && candidate?.task_id === task.id && candidate.repo === REPO &&
    typeof candidate.actor === 'string' && candidate.actor.trim() &&
    candidate.actor === task.result.coding_pathway_selection.actor && candidate.actor === owner &&
    Number.isSafeInteger(candidate.pr_number) && candidate.pr_number > 0 &&
    pr.number === candidate.pr_number && pr.headRefOid === candidate.head_sha && pr.state === 'MERGED' &&
    pr.headRefName === task.payload?.branch && pr.isCrossRepository === false && pr.baseRefName === 'main' &&
    pr.mergeCommit?.oid === sha, '原单候选与合并版本不符');
}

async function verifyChild(task, id, request) {
  need(id !== task.id, '验收任务与原单相同');
  const child = await readTask(id, request);
  need(child.parent_task_id === task.id && child.tenant_id === task.tenant_id && task.tenant_id, '验收任务不属于原单或租户');
  need(child.status === 'completed', '验收任务未完成');
  const actor = child.claimed_by;
  need(typeof actor === 'string' && actor.trim() && typeof task.claimed_by === 'string' && task.claimed_by.trim() &&
    actor.trim() !== task.claimed_by.trim(), '执行者缺失或不独立');
  return child.id;
}

export function matchDeployment(target, sha, deployment, history) {
  const live = target === 'api' ? { api: deployment } : deployment;
  need(live?.[target]?.sha === sha, '预发目标版本不符');
  for (const name of target === 'api' ? ['api'] : ['api', 'dashboard']) {
    const current = live[name];
    const saved = history.staging?.[name];
    need(current && saved && (target === 'api' || current.target === name) &&
      current.sha === saved.sha && current.run_id === saved.run_id && current.run_attempt === saved.run_attempt,
    '业务工件与预发版本、运行或尝试不符');
  }
}

export async function stagingTaskEvidence({ task, names, target, sha, id, request, deploy, discover, evidence }) {
  const contract = releaseContract(web(names));
  const checks = releaseContract([target]).checks;
  const formal = evidence.formal = {
    verified: false, task_id: task.id, spec_sha: contract.spec_sha,
    missing_checks: checks, reason: '缺可信签发者对同一业务工件的独立逐格裁定',
  };
  try {
    formal.acceptance_task_id = await verifyChild(task, id, request);
  } catch (error) {
    formal.task_error = error.message;
  }
  try {
    evidence.history = await discover(sha, target);
  } catch (error) {
    evidence.history = { pending: error.message };
  }
  evidence.deployment = await deploy({ sha });
  evidence.stage = 'deployed';
  if (evidence.history.pending) throw Error(evidence.history.pending);
  matchDeployment(target, sha, evidence.deployment, evidence.history);
  throw Error(formal.task_error || formal.reason);
}

export function verifyStagingOrigin(task, pr, sha) {
  verifyOrigin(task, pr, sha);
  const candidate = task.result.ship_candidate;
  need((candidate.current_run_id ?? null) === (task.payload.current_run_id ?? null), '原单执行运行不符');
}

function candidateReports(task) {
  const { ship_candidate: candidate, coding_pathway_selection: selection } = task.result;
  const reports = [];
  for (const report of candidate.evidence ?? []) {
    const { verifier, result, head_sha, base_sha, sha256 } = report;
    if (typeof verifier !== 'string' || !verifier.trim() || verifier.trim() === candidate.actor.trim() ||
        !['PASS', 'PASS+NOTES'].includes(result) || !/^[a-f0-9]{64}$/.test(sha256) ||
        head_sha !== candidate.head_sha || !/^[a-f0-9]{40}$/.test(base_sha) || head_sha === base_sha) continue;
    const criteria = selection.acceptance.filter(key => candidate.dod_evidence?.[key] === sha256);
    if (criteria.length) reports.push({ verifier, result, head_sha, base_sha, sha256, criteria });
  }
  return reports;
}

export async function readStagingHistory(evidence, sha, target, discover) {
  try {
    const record = await discover(sha, target);
    if (evidence.deployment) matchDeployment(target, sha, evidence.deployment, record);
    evidence.history = record;
  } catch (error) {
    evidence.history = { pending: error.message };
  }
}

export function missingAdjudication(origin, names, target, key) {
  return {
    verified: false, run_key: key == null ? 'missing' : 'invalid', original: 'not_requested',
    ...(origin && { task_id: origin.id, candidate_reports: candidateReports(origin) }),
    spec_sha: releaseContract(web(names)).spec_sha,
    missing_checks: releaseContract([target]).checks,
    reason: '缺独立验收者对本次预发部署及业务工件的逐项裁定',
  };
}
