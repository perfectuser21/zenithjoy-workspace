import {activeScope, exact, need} from './registered-activity/business-scope.mjs';

const protectedKey = /(?:password|passwd|credential|secret|token|apikey|privatekey|authorization|cookie)/i;
const redactedKey = key => protectedKey.test(key.replace(/[^a-z0-9]/gi, '')) ||
  ['__proto__', 'prototype', 'constructor'].includes(key);
const compactSnapshotLimit = 128 * 1024;
const receiptPayloadLimit = 320 * 1024;

const fieldsPattern = /^(wiki|runtime_config)\.([a-z][a-z0-9_]{0,63})$/;

function projectValue(value) {
  if (Array.isArray(value)) return value.map(projectValue);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) =>
    !redactedKey(key)
  ).map(([key, item]) => [key, projectValue(item)]));
}

function belongsToCompany(account, context) {
  return (!account.company_id || account.company_id === context.company_id) &&
    (!account.tenant_id || account.tenant_id === context.tenant_id);
}

function accountIdentifiers(runtime, context) {
  need(Array.isArray(runtime.platform_accounts), 'FROZEN_DEVICE_ACCOUNT');
  return runtime.platform_accounts.filter(account => account?.enabled === true &&
    account.verification_status === 'verified' && typeof account.douyin_id === 'string' &&
    account.douyin_id.trim() && belongsToCompany(account, context)
  ).map(account => ({douyin_id:account.douyin_id, enabled:true, verification_status:'verified'}));
}

function selectAccount(runtime, context) {
  if (!context.profile || !context.serial || context.serial === 'none') return {};
  const accounts = runtime.platform_accounts?.filter(account =>
    account?.profile === context.profile && account.enabled !== false
  );
  const account = accounts?.[0];
  need(runtime.routing?.profiles?.filter(profile => profile === context.profile).length === 1 &&
    accounts?.length === 1 && account.enabled === true && account.verification_status === 'verified' &&
    account.device_serial === context.serial && typeof account.douyin_id === 'string' && account.douyin_id.trim() &&
    (!context.account || account.douyin_id === context.account) &&
    belongsToCompany(account, context), 'FROZEN_DEVICE_ACCOUNT');
  return {device_binding:{
    profile:account.profile, device_serial:account.device_serial, douyin_id:account.douyin_id,
    verification_status:account.verification_status, enabled:account.enabled,
  }};
}

export async function readNativeCompanySnapshot(scope, principal, input, connect) {
  exact(input, []);
  const settings = scope.resource.native_company_snapshots;
  const grant = settings && Object.hasOwn(settings, scope.workflow) && settings[scope.workflow];
  need(grant, 'COMPANY_SNAPSHOT_GRANT');
  exact(grant, ['fields']);
  const fields = grant.fields;
  need(Array.isArray(fields) && fields.length <= 16 && new Set(fields).size === fields.length &&
    fields.every(field => typeof field === 'string' && fieldsPattern.test(field)), 'COMPANY_SNAPSHOT_FIELDS');

  const {task_id, run_id, tenant_id} = principal;
  const context = activeScope({identity:{task_id,run_id},
    binding:{task_id,run_id,resource:scope.resource,deadline_ms:scope.deadline}}, false, {managedCompany:true});
  need(context.tenant_id === tenant_id, 'COMPANY_BINDING');
  const {company_id, line, verification} = context;
  const version = verification.policy_version, policy_id = verification.policy_id;
  const pool = await connect(context);
  try {
    const {rows} = await pool.query(`SELECT current_database() AS db, v.snapshot
      FROM zenithjoy.tenant_company_profiles p
      JOIN zenithjoy.company_config_versions v ON v.company_id=p.company_id AND v.tenant_id=p.tenant_id AND v.version=p.config_version
      WHERE p.company_id=$1 AND p.tenant_id=$2 AND p.config_version=$3 AND p.config_status='enabled'
        AND p.runtime_config->'routing'->>'line_key'=$4 AND p.runtime_config->>'policy_id'=$5`,
    [company_id,tenant_id,version,line,policy_id]);
    const frozen = rows[0]?.snapshot;
    const runtime = frozen?.runtime_config;
    need(rows.length === 1 && rows[0].db === 'zenithjoy' && frozen?.config_status === 'enabled' &&
      frozen.company_id === company_id && frozen.tenant_id === tenant_id && frozen.version === version &&
      runtime?.routing?.line_key === line && runtime.policy_id === policy_id, 'COMPANY_MISMATCH');
    const result = {task_id, run_id, company_id, tenant_id, version, policy_id,
      wiki:{}, runtime_config:{routing:{line_key:line}}, ...selectAccount(runtime, context)};
    for (const field of fields) {
      const [,root,key] = fieldsPattern.exec(field);
      need(!redactedKey(key) && (root !== 'runtime_config' || key !== 'routing') &&
        frozen[root] && Object.hasOwn(frozen[root], key), 'COMPANY_SNAPSHOT_FIELDS');
      result[root][key] = root === 'runtime_config' && key === 'platform_accounts'
        ? accountIdentifiers(runtime, context) : projectValue(frozen[root][key]);
    }
    const serialized = JSON.stringify(result);
    need(Buffer.byteLength(serialized) <= compactSnapshotLimit, 'COMPANY_SNAPSHOT_OVERSIZED');
    // 宿主回执会将 DEL 及以上的 UTF-16 单元转义为六字节，给 384 KiB 回执预留封套空间。
    const escapedUnits = serialized.match(/[^\x00-\x7e]/g)?.length ?? 0;
    need(serialized.length + 5 * escapedUnits <= receiptPayloadLimit, 'COMPANY_SNAPSHOT_OVERSIZED');
    return result;
  } finally {
    await pool.end();
  }
}
