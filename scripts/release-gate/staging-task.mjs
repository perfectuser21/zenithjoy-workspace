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
