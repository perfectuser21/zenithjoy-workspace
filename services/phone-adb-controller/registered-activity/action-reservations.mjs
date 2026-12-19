import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const sha256 = /^[a-f0-9]{64}$/;
const namespace = /^[a-z][a-z0-9_-]{0,63}$/;
const table = 'zenithjoy.managed_action_reservations';
const scopeMatch = 'tenant_id=$1 AND company_id=$2 AND quota_namespace=$3';

function requireCondition(condition, reason) {
  if (!condition) {
    const code = 'ACTION_RESERVATION_' + reason;
    throw Object.assign(new Error(code), {code});
  }
}

function valid(value, pattern) {
  return typeof value === 'string' && pattern.test(value);
}

function positiveInteger(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function checkedSelector(input) {
  requireCondition(input !== null && typeof input === 'object','SCOPE');
  const {tenantId,companyId,quotaNamespace,taskId,runId,accountHash,sourceRefSha256,sourceVersionSha256}=input;
  requireCondition([tenantId,companyId,taskId,runId].every(value=>valid(value,uuid)) &&
    [accountHash,sourceRefSha256,sourceVersionSha256].every(value=>valid(value,sha256)) &&
    valid(quotaNamespace,namespace),'SCOPE');
  return {tenantId,companyId,quotaNamespace,taskId,runId,accountHash,sourceRefSha256,sourceVersionSha256};
}

function frozenScope(input) {
  const selector=checkedSelector(input);
  const {approvalSha256,subjectSha256,bodySha256,expiresAtMs}=input;
  requireCondition([approvalSha256,subjectSha256,bodySha256].every(value=>valid(value,sha256)) &&
    positiveInteger(expiresAtMs),'SCOPE');
  return Object.freeze({...selector,approvalSha256,subjectSha256,bodySha256,expiresAtMs});
}

const base = scope => [scope.tenantId,scope.companyId,scope.quotaNamespace];
const approval = scope => [scope.approvalSha256,scope.sourceRefSha256];
const binding = scope => [scope.taskId,scope.runId,scope.accountHash,scope.sourceVersionSha256,
  scope.subjectSha256,scope.bodySha256,String(scope.expiresAtMs)];

async function dbTime(client) {
  const {rows:[{now_ms}]} = await client.query(
    'SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint::text AS now_ms');
  return Number(now_ms);
}

function requireTime(now,scope,policy) {
  requireCondition(now < scope.expiresAtMs,'EXPIRED');
  if (policy) requireCondition(now >= policy.windowStartMs && now < policy.windowEndMs,'WINDOW');
}

async function checkedPolicy(client,scope,loadPolicy) {
  const now = await dbTime(client);
  requireTime(now,scope);
  const policy = await loadPolicy(client,scope,now);
  requireCondition(policy && (policy.paused === undefined || policy.paused === false) &&
    policy.approvalSha256 === scope.approvalSha256 && policy.sourceVersionSha256 === scope.sourceVersionSha256 &&
    policy.expiresAtMs === scope.expiresAtMs &&
    positiveInteger(policy.companyCap) && positiveInteger(policy.accountCap) &&
    valid(policy.quotaDay,/^\d{4}-\d{2}-\d{2}$/) &&
    positiveInteger(policy.windowStartMs) && positiveInteger(policy.windowEndMs) &&
    policy.windowStartMs < policy.windowEndMs,'POLICY');
  requireTime(await dbTime(client),scope,policy);
  const {companyCap,accountCap,quotaDay,windowStartMs,windowEndMs,expiresAtMs} = policy;
  return {companyCap,accountCap,quotaDay,windowStartMs,windowEndMs,expiresAtMs};
}

async function findExisting(client,scope) {
  const {rows} = await client.query(
    `SELECT reservation_id,
       (approval_sha256=$4 AND source_ref_sha256=$5 AND task_id=$6 AND run_id=$7 AND account_hash=$8 AND
        source_version_sha256=$9 AND subject_sha256=$10 AND body_sha256=$11 AND expires_at_ms=$12) AS exact_match
     FROM ${table} WHERE ${scopeMatch} AND (approval_sha256=$4 OR source_ref_sha256=$5)`,
    [...base(scope),...approval(scope),...binding(scope)]);
  if (rows.length === 0) return null;
  const matched = rows.length === 1 && rows[0].exact_match;
  return {reservationId:matched ? rows[0].reservation_id : null};
}

async function checkQuota(client,scope,policy) {
  const {rows:[counts]} = await client.query(
    `SELECT count(*)::text AS company, count(*) FILTER (WHERE account_hash=$5)::text AS account
     FROM ${table} WHERE ${scopeMatch} AND quota_day=$4`,
    [...base(scope),policy.quotaDay,scope.accountHash]);
  requireCondition(Number(counts.company) < policy.companyCap && Number(counts.account) < policy.accountCap,'QUOTA');
}

export function createActionReservations(pool,{loadPolicy,authorize} = {}) {
  requireCondition(typeof pool?.connect === 'function' &&
    typeof loadPolicy === 'function' && typeof authorize === 'function','CONFIG');
  // The host supplies both callbacks. An omitted or negative ownership decision is a denial.
  const authorizeOwner = async scope => requireCondition(await authorize(scope) === true,'OWNER');
  const receipt = (reservationId,firstAttempt) => ({reservation_id:reservationId,first_attempt:firstAttempt});

  async function read(input) {
    const scope=Object.freeze(checkedSelector(input));
    await authorizeOwner(scope);
    const client=await pool.connect();
    try {
      const {rows}=await client.query(`SELECT reservation_id FROM ${table} WHERE ${scopeMatch}
        AND task_id=$4 AND run_id=$5 AND account_hash=$6 AND source_ref_sha256=$7 AND source_version_sha256=$8`,
      [...base(scope),scope.taskId,scope.runId,scope.accountHash,scope.sourceRefSha256,scope.sourceVersionSha256]);
      await authorizeOwner(scope);
      return rows.length===1 ? receipt(rows[0].reservation_id,false) : null;
    } finally {
      client.release();
    }
  }

  async function reserve(input) {
    const scope = frozenScope(input);
    await authorizeOwner(scope);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const remaining = scope.expiresAtMs - await dbTime(client);
      requireCondition(remaining > 0,'EXPIRED');
      await client.query("SELECT set_config('lock_timeout',$1,true)",[String(Math.min(remaining,2147483647))]);
      // All account quotas for a company/namespace share the same lock, including across midnight.
      const lock = JSON.stringify(['managed-action-reservations',...base(scope)]);
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[lock]);
      requireTime(await dbTime(client),scope);
      const existing = await findExisting(client,scope);
      if (existing) {
        requireCondition(existing.reservationId,'CONFLICT');
        await authorizeOwner(scope);
        await client.query('COMMIT');
        return receipt(existing.reservationId,false);
      }
      const policy = await checkedPolicy(client,scope,loadPolicy);
      await checkQuota(client,scope,policy);
      const reservationId = randomUUID();
      await client.query(
        `INSERT INTO ${table}
         (tenant_id,company_id,quota_namespace,approval_sha256,source_ref_sha256,
          task_id,run_id,account_hash,source_version_sha256,subject_sha256,body_sha256,expires_at_ms,quota_day,reservation_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
        [...base(scope),...approval(scope),...binding(scope),policy.quotaDay,reservationId]);
      const currentPolicy = await checkedPolicy(client,scope,loadPolicy);
      requireCondition(isDeepStrictEqual(currentPolicy,policy),'POLICY');
      await authorizeOwner(scope);
      requireTime(await dbTime(client),scope,policy);
      await client.query('COMMIT');
      return receipt(reservationId,true);
    } catch (error) {
      await client.query('ROLLBACK').catch(()=>{});
      throw error;
    } finally {
      client.release();
    }
  }

  return {reserve,read};
}
