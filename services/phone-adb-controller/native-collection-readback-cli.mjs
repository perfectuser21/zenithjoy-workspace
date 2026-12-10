#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { activeCollection, boundCompany, requireBusiness } from './native-business-task.mjs';
import { readCommittedCollection } from './native-collection-readback.mjs';
import { exact, loadPool, uuid } from './registered-activity/business-scope.mjs';

async function readCollectionEvidence(pool, context, frozen, principal) {
  const { task_id, run_id, comments, verified } = await readCommittedCollection(pool, context, frozen, principal);
  requireBusiness(verified === true && task_id === principal.task_id && run_id === principal.run_id && comments.length > 0);
  const bytes = JSON.stringify({ task_id, run_id, comments });
  const hash = createHash('sha256').update(bytes).digest('hex');
  return { task_id, run_id, verified: true, evidence: [{ ref: 'business-readback:sha256:' + hash }] };
}

export async function runCollectionReadback(principal) {
  const frozen = await activeCollection(principal, process.env);
  const context = boundCompany(process.env.LEADGEN_HOST_CONFIG, process.env.LEADGEN_HOST_CONFIG_SHA256,
    principal, frozen.binding_key);
  const pool = await loadPool(context);
  try {
    const receipt = await readCollectionEvidence(pool, context, frozen, principal);
    requireBusiness(isDeepStrictEqual(frozen, await activeCollection(principal, process.env)), 'BUSINESS_SCOPE_CHANGED');
    return receipt;
  } finally {
    await pool.end();
  }
}

async function main() {
  const input = JSON.parse(readFileSync(0, 'utf8'));
  exact(input, ['principal']);
  const { principal } = input;
  exact(principal, ['task_id', 'run_id', 'tenant_id', 'machine_id']);
  requireBusiness([principal.task_id, principal.run_id, principal.tenant_id].every(id => typeof id === 'string' && uuid.test(id))
    && typeof principal.machine_id === 'string' && principal.machine_id.length > 0);
  process.stdout.write(JSON.stringify(await runCollectionReadback(principal)));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(() => { process.exitCode = 1; });
}
