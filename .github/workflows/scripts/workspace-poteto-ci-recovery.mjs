const workspaceRepo = 'perfectuser21/zenithjoy-workspace';
const githubPulls = `https://api.github.com/repos/${workspaceRepo}/pulls`;
const brainRecovery = 'http://100.79.41.61:5221/api/brain/internal/coding-merge/recover-ci';
const ineligible = 'MANAGED_CI_RECOVERY_INELIGIBLE';
const oldRunUnconfirmed = 'MANAGED_CI_RECOVERY_OLD_RUN_UNCONFIRMED';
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

  let lastRecoveryCode;
  const guardedFetch = async (url, options) => {
    const target = String(url);
    const method = options?.method ?? 'GET';
    if (options?.redirect === 'error' && method === 'GET' && target.split('?')[0] === githubPulls) {
      return fetchFn(url, options);
    }
    if (options?.redirect === 'error' && method === 'POST' && target === brainRecovery
      && matchesRecoveryBody(options.body, expected)) {
      lastRecoveryCode = undefined;
      const response = await fetchFn(url, options);
      if (response.status === 409) {
        const receipt = await response.clone().json().catch(() => null);
        lastRecoveryCode = receipt?.code;
      }
      return response;
    }
    // 中央客户端可能在资格检查后找到同分支重开的 PR。只让原资格的身份出站。
    return Response.json({ code: ineligible }, { status: 409 });
  };

  try {
    return await wakeRecovery({ repo: expected.repo, run, githubToken, brainToken, fetchFn: guardedFetch });
  } catch (error) {
    if (error?.message === 'POTETO_CI_RECOVERY_DEADLINE' && lastRecoveryCode === oldRunUnconfirmed) {
      return { outcome: oldRunUnconfirmed };
    }
    throw error;
  }
}
