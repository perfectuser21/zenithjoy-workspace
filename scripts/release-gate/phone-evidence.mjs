import { readTask, requireTaskActor } from './staging-task.mjs';
import { requiresSkillAcceptance, verifyIndependentTask } from '../../services/phone-adb-controller/deployment-skill-acceptance.mjs';

function need(ok, reason) {
  if (!ok) throw Error('手机原单验收：' + reason);
}

function tenant(task) {
  const id = task.tenant_id ?? task.payload?.tenant_id;
  need(typeof id === 'string' && id.trim() && (!task.payload?.tenant_id || id === task.payload.tenant_id), '租户不明');
  return id;
}

async function bindingOf(run, request) {
  need(typeof run === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/.test(run), '运行 ID 无效');
  const { binding } = await request('/api/brain/runs/' + encodeURIComponent(run) + '/definition');
  need(binding?.run_id === run && binding.id && binding.release_id && binding.observation_id, '运行未绑定');
  return binding;
}

function hostOf(binding, deployments) {
  return Object.keys(deployments).find(host => deployments[host].id === binding.release_id &&
    deployments[host].observation === binding.observation_id);
}

// 原单记录的试跑只能帮助定位缺证，不能替代独立验收。
async function inspectTrials(task, sha, deployments, request, collection) {
  const trial = task.result.business_validation_101_103;
  if (trial === undefined) return;
  need(trial.pr === task.result.ship_candidate.pr_number && trial.merge === sha &&
    Array.isArray(trial.runs) && trial.runs.length <= 32, '原单试跑版本或清单不符');
  collection.trials = { total: trial.runs.length, unmatched: 0 };
  for (const { run } of trial.runs) {
    if (!hostOf(await bindingOf(run, request), deployments)) collection.trials.unmatched++;
  }
}

// 只在已核对的原单下找指针。最终判定仍由 verifyBusinessAdmission 逐项核验。
export async function collectPhoneEvidence({ task, sha, request, deployments, targets, collection }) {
  const owner = requireTaskActor(task, '原单执行者');
  const { ship_candidate: candidate, ship_terminal: terminal } = task.result;
  need(['in_progress', 'completed'].includes(task.status) && candidate.branch === task.payload.branch &&
    (candidate.current_run_id ?? null) === (task.payload.current_run_id ?? null), '原单执行身份不符');
  if (terminal) need(terminal.task_id === task.id && terminal.merge_sha === sha &&
    terminal.head_sha === candidate.head_sha && terminal.pr_number === candidate.pr_number, '原单合并版本不符');
  const chain = await request('/api/brain/tasks/' + task.id + '/chain');
  need(chain.root?.id === task.id && chain.self?.id === task.id && chain.root.kind !== 'project' &&
    Array.isArray(chain.children) && chain.children.length <= 64, '任务链不属于原单或超出范围');
  const children = new Map();
  for (const { id } of chain.children) {
    need(id !== task.id && !children.has(id), '重复子任务');
    const child = await readTask(id, request);
    need(child.parent_task_id === task.id && tenant(child) === tenant(task), '跨原单或租户');
    children.set(id, child);
  }
  collection.task_id = task.id;
  collection.children = children.size;
  await inspectTrials(task, sha, deployments, request, collection);
  const workflows = new Set();
  const accepted = new Map();
  for (const child of children.values()) {
    const v = child.result?.workflow_control?.verification;
    if (v === undefined) continue;
    const binding = await bindingOf(v?.run_id, request);
    const host = hostOf(binding, deployments);
    need(host, '独立验收与本次发布或部署观测不符');
    const expected = targets[host].definitions.workflows.find(w => w.id === binding.workflow_definition_version_id);
    need(expected && expected.workflow_id === binding.workflow_id && binding.snapshot_sha256 === expected.payload_sha256,
      '工作流版本不符');
    need(!workflows.has(expected.workflow_id) && !accepted.has(binding.run_id), '同一流程或运行存在多份验收');
    const actor = requireTaskActor(child, '验收人').trim();
    need(actor !== owner.trim(), '验收人与原单执行者相同');
    verifyIndependentTask(child, { runId: binding.run_id, expected, release: { id: binding.release_id }, binding });
    const rec = await request('/api/brain/runs/' + encodeURIComponent(binding.run_id) + '/reconciliation');
    need(rec?.run_id === binding.run_id && rec.run_binding_id === binding.id && rec.release_id === binding.release_id,
      '运行对账身份不符');
    if (requiresSkillAcceptance(expected.payload.key)) {
      const execution = children.get(v.execution_task_id);
      need(execution && execution.id === rec.links?.task_id && execution.id !== child.id, '缺同原单独立执行任务');
      need(requireTaskActor(execution, '业务执行者').trim() !== actor, '验收人与业务执行者相同');
    } else {
      need(rec?.links?.task_id === child.id, '独立验收与运行任务不符');
    }
    workflows.add(expected.workflow_id);
    accepted.set(binding.run_id, child.id);
  }
  collection.independent_runs = accepted.size;
  need(accepted.size > 0, '缺同版独立验收子任务和真实候选 run ID');
  return { runIds: [...accepted.keys()].sort(), acceptanceTaskIds: Object.fromEntries(accepted) };
}
