import {need} from './business-scope.mjs';
export function originalApprovalScope(binding) {
  const resource=binding.resource,c=resource.context;
  const scope=Object.fromEntries(['company_id','tenant_id','line','account','host','profile','serial','adb_serial'].map(k=>[k,c[k]]));
  Object.assign(scope,{sender_id:c.sender_id??c.account,policy_id:c.verification.policy_id,policy_version:c.verification.policy_version,
    scope:binding.business.scope,message_sha256:resource.authorization_message_sha256});
  need(scope.sender_id===scope.account && /^[a-f0-9]{40}$/.test(c.source_commit),'SENDER_BINDING');
  return scope;
}
