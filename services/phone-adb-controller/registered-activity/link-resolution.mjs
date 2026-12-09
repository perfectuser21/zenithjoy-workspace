import {isRecord, requireBinding} from './binding.mjs';

const redirects = new Set([301, 302, 303, 307, 308]);
const hostname = /^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]*$/;

function trustedLink(raw, hosts) {
  requireBinding(typeof raw === 'string' && raw.length <= 2048 &&
    /^https:\/\//.test(raw) && !/[\s\\\x00-\x1f]/.test(raw), 'link_input');
  let url;
  try { url = new URL(raw); }
  catch { throw new Error('registered_activity_link_input'); }
  requireBinding(url.protocol === 'https:' && !url.username && !url.password && !url.port &&
    hosts.includes(url.hostname), 'link_host');
  return url;
}

export function createLinkResolutionTool({fetchHead = fetch} = {}) {
  return async ({kind, args, binding}) => {
    const policies = isRecord(binding.link_policies) ? Object.values(binding.link_policies) : [];
    requireBinding(kind === 'link_resolve' && policies.length && policies.every(policy =>
      isRecord(policy) && [policy.entry_hosts, policy.redirect_hosts].every(hosts =>
        Array.isArray(hosts) && hosts.length > 0 && hosts.length <= 16 &&
        hosts.every(host => typeof host === 'string' && hostname.test(host)))), 'link_grant');
    const remaining = binding.deadline_ms - Date.now();
    requireBinding(Number.isSafeInteger(remaining) && remaining > 0 && Array.isArray(args) && args.length === 1,
      'link_scope');
    const input = trustedLink(args[0], policies.flatMap(policy => policy.entry_hosts));
    let routes = policies.filter(policy => policy.entry_hosts.includes(input.hostname));
    const signal = AbortSignal.timeout(Math.min(12000, remaining));
    let url = input;
    const hops = [];
    for (let count = 0; count < 2; count++) {
      const response = await fetchHead(url, {method: 'HEAD', redirect: 'manual', signal});
      requireBinding(redirects.has(response.status), 'link_redirect');
      const next = trustedLink(response.headers.get('location'), routes.flatMap(policy => policy.redirect_hosts));
      routes = routes.filter(policy => policy.redirect_hosts.includes(next.hostname));
      requireBinding(next.href !== input.href && !hops.includes(next.href), 'link_cycle');
      hops.push(next.href);
      if (routes.some(policy => !policy.entry_hosts.includes(next.hostname))) {
        return {input_url: input.href, resolved_url: next.href, hops};
      }
      url = next;
    }
    throw new Error('registered_activity_link_hop_limit');
  };
}

export const invokeCapability = createLinkResolutionTool();
