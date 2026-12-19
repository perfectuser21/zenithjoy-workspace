import {createHash} from 'node:crypto';
import {checkCompany,exact,loadPool,need} from './registered-activity/business-scope.mjs';

export const actionReservationOperations=['action_reserve','action_reservation_read'];
const name=/^[a-z][a-z0-9_]{0,62}$/;
const relation=/^[a-z][a-z0-9_]{0,62}\.[a-z][a-z0-9_]{0,62}$/;
const digest=/^[a-f0-9]{64}$/;
const timezone=/^[A-Za-z_]+(?:\/[A-Za-z_+-]+){0,3}$/;
const reservedNames=new Set(['constructor','prototype','__proto__']);
const sha=value=>createHash('sha256').update(value).digest('hex');

function resources(scope) {
  const entries=scope.resource.native_action_reservations;
  return entries && Object.hasOwn(entries,scope.workflow) ? entries[scope.workflow] : {};
}

function authorizedGrant(grant) {
  exact(grant,['quota_namespace','prepared_relation','quota_relation','time_zone','source_fields','account_field']);
  need([[name,grant.quota_namespace],[relation,grant.prepared_relation],[relation,grant.quota_relation],[timezone,grant.time_zone]]
    .every(([pattern,value])=>typeof value==='string' && pattern.test(value)) &&
    Array.isArray(grant.source_fields) && grant.source_fields.length>0 && grant.source_fields.length<=8 &&
    new Set(grant.source_fields).size===grant.source_fields.length &&
    [grant.account_field,...grant.source_fields].every(field=>typeof field==='string' && name.test(field) && !reservedNames.has(field)),
  'ACTION_RESERVATION_GRANT');
  return grant;
}

export function describeActionReservations(scope) {
  if (scope.skillOnly!==true) return [];
  return Object.entries(resources(scope)).flatMap(([action_resource,grant])=>{
    if(!name.test(action_resource)||reservedNames.has(action_resource))return [];
    authorizedGrant(grant);
    return [{action_resource,payload_keys:['action_resource','source_version_sha256']}];
  });
}

function prepareScope(scope,principal,input) {
  exact(input,['action_resource','source_version_sha256']);
  const {action_resource:resource,source_version_sha256}=input;
  const entries=resources(scope);
  need(typeof resource==='string' && name.test(resource) && Object.hasOwn(entries,resource) && !reservedNames.has(resource),'ACTION_RESERVATION_GRANT');
  const grant=authorizedGrant(entries[resource]);
  const frozen=scope.business?.scope??{};
  const context=scope.resource.context;
  const account=context && Object.hasOwn(context,grant.account_field) && context[grant.account_field];
  need(context?.tenant_id===principal.tenant_id && typeof account==='string' && account.length>0 && account.length<=240,
    'ACTION_RESERVATION_TENANT');
  const selected=[...grant.source_fields].sort().map(field=>[field,Object.hasOwn(frozen,field)?frozen[field]:undefined]);
  need(selected.every(([,value])=>typeof value==='string' && value.length>0 && value.length<=240) &&
    typeof source_version_sha256==='string' && digest.test(source_version_sha256),'ACTION_RESERVATION_SCOPE');
  return {context,grant,selector:{tenantId:principal.tenant_id,companyId:context.company_id,
    taskId:principal.task_id,runId:principal.run_id,quotaNamespace:grant.quota_namespace,
    accountHash:sha(account),sourceRefSha256:sha(JSON.stringify(selected)),sourceVersionSha256:source_version_sha256}};
}

async function readPreparedSource(client,relationName,selector) {
  const {rows}=await client.query(`SELECT approval_sha256,subject_sha256,body_sha256,
      floor(extract(epoch FROM approval_expires_at)*1000)::text AS approval_expires_at_ms
    FROM ${qualified(relationName)}
    WHERE tenant_id=$1 AND company_id=$2 AND quota_namespace=$3 AND source_ref_sha256=$4
      AND source_version_sha256=$5 AND account_hash=$6`,[selector.tenantId,selector.companyId,selector.quotaNamespace,
      selector.sourceRefSha256,selector.sourceVersionSha256,selector.accountHash]);
  need(rows.length===1,'ACTION_RESERVATION_SOURCE');
  const source=rows[0];
  return {...selector,approvalSha256:source.approval_sha256,subjectSha256:source.subject_sha256,
    bodySha256:source.body_sha256,expiresAtMs:Number(source.approval_expires_at_ms)};
}

function qualified(relationName) {
  return relationName.split('.').map(identifier=>'"'+identifier+'"').join('.');
}

function loadAuthority(grant) {
  const prepared=qualified(grant.prepared_relation);
  const limits=qualified(grant.quota_relation);
  return async (client,bound,nowMs)=>{
    const identity=[bound.tenantId,bound.companyId,bound.quotaNamespace];
    const {rows:sources}=await client.query(`
      SELECT source_version_sha256,approval_sha256,
        floor(extract(epoch FROM approval_expires_at)*1000)::text AS approval_expires_at_ms
      FROM ${prepared}
      WHERE tenant_id=$1 AND company_id=$2 AND quota_namespace=$3 AND source_ref_sha256=$4
        AND account_hash=$5 AND subject_sha256=$6 AND body_sha256=$7 AND state='prepared'
      FOR SHARE`,[...identity,bound.sourceRefSha256,bound.accountHash,bound.subjectSha256,bound.bodySha256]);
    need(sources.length===1,'ACTION_SOURCE_NOT_PREPARED');
    const {rows:policies}=await client.query(`
      WITH local_time AS (SELECT to_timestamp($6::double precision / 1000) AT TIME ZONE $5 AS observed)
      SELECT policy.company_cap,account.account_cap,policy.paused OR account.paused AS paused,
        (observed::date)::text AS quota_day,
        floor(extract(epoch FROM ((CASE WHEN policy.start_local=policy.end_local THEN observed::date::timestamp
          WHEN policy.end_local<policy.start_local AND observed::time<policy.end_local THEN observed::date+policy.start_local-interval '1 day'
          ELSE observed::date+policy.start_local END) AT TIME ZONE $5))*1000)::text AS start_ms,
        floor(extract(epoch FROM ((CASE WHEN policy.start_local=policy.end_local THEN observed::date+interval '1 day'
          WHEN policy.end_local<policy.start_local AND observed::time>=policy.end_local THEN observed::date+policy.end_local+interval '1 day'
          ELSE observed::date+policy.end_local END) AT TIME ZONE $5))*1000)::text AS end_ms
      FROM ${limits} AS policy JOIN ${limits} AS account USING (tenant_id,company_id,quota_namespace) CROSS JOIN local_time
      WHERE policy.tenant_id=$1 AND policy.company_id=$2 AND policy.quota_namespace=$3
        AND policy.account_hash IS NULL AND account.account_hash=$4
      FOR SHARE OF policy,account`,[...identity,bound.accountHash,grant.time_zone,nowMs]);
    need(policies.length===1 && policies[0].paused===false,'ACTION_QUOTA_NOT_ENABLED');
    const source=sources[0],policy=policies[0];
    return {companyCap:policy.company_cap,accountCap:policy.account_cap,quotaDay:policy.quota_day,
      windowStartMs:Number(policy.start_ms),windowEndMs:Number(policy.end_ms),
      sourceVersionSha256:source.source_version_sha256,approvalSha256:source.approval_sha256,
      expiresAtMs:Number(source.approval_expires_at_ms)};
  };
}

export function createNativeActionReservationInvoker({connect=loadPool,company=checkCompany,reservations}={}) {
  return async (scope,principal,request,{authorize})=>{
    need(scope.skillOnly===true && actionReservationOperations.includes(request.operation) &&
      typeof authorize==='function','ACTION_RESERVATION_GRANT');
    const {context,grant,selector}=prepareScope(scope,principal,request.input);
    const create=reservations??(await import('./registered-activity/action-reservations.mjs')).createActionReservations;
    const pool=await connect(context);
    try {
      const validate=async()=>{
        await authorize();
        await company(pool,context,{managedCompany:true});
        return true;
      };
      const service=create(pool,{loadPolicy:loadAuthority(grant),authorize:validate});
      if (request.operation==='action_reservation_read') return await service.read(selector);
      await validate();
      const bound=await readPreparedSource(pool,grant.prepared_relation,selector);
      return await service.reserve(bound);
    } finally {await pool.end();}
  };
}
export const invokeNativeActionReservation=createNativeActionReservationInvoker();
