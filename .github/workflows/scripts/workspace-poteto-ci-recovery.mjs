const workspaceRepo = 'perfectuser21/zenithjoy-workspace';
const githubPulls = `https://api.github.com/repos/${workspaceRepo}/pulls`;
const brainRecovery = 'http://100.79.41.61:5221/api/brain/internal/coding-merge/recover-ci';
const ineligible = 'MANAGED_CI_RECOVERY_INELIGIBLE';
const sha = /^[a-f0-9]{40}$/;
const positiveInteger = value => Number.isSafeInteger(value) && value > 0;

function matchesRecoveryBody(body, binding) {
  if (typeof body !== 'string') return false;
  try {
    const payload = JSON.parse(body);
    const fields = Object.keys(binding);
    return payload && Object.keys(payload).length === fields.length && fields.every(field => payload[field] === binding[field]);
  } catch {
    return false;
  }
}

export async function wakeQualifiedWorkspaceRecovery({ run, binding, wakeRecovery, githubToken, brainToken, fetchFn = fetch }) {
  const expected = { repo: binding.repo, pr: binding.pr, head: binding.head, run: binding.run, attempt: binding.attempt };
  if (expected.repo !== workspaceRepo || typeof expected.head !== 'string' || !sha.test(expected.head)
    || ![expected.pr, expected.run, expected.attempt].every(positiveInteger)
    || run?.id !== expected.run || run.run_attempt !== expected.attempt || run.head_sha !== expected.head) {
    return { outcome: ineligible };
  }

  const guardedFetch = async (url, options) => {
    const target = String(url);
    const method = options?.method ?? 'GET';
    if (options?.redirect === 'error' && (
      (method === 'GET' && target.split('?')[0] === githubPulls)
      || (method === 'POST' && target === brainRecovery && matchesRecoveryBody(options.body, expected))
    )) return fetchFn(url, options);
    // 中央客户端可能在资格检查后找到同分支重开的 PR。只让原资格的身份出站。
    return Response.json({ code: ineligible }, { status: 409 });
  };

  return wakeRecovery({ repo: expected.repo, run, githubToken, brainToken, fetchFn: guardedFetch });
}
