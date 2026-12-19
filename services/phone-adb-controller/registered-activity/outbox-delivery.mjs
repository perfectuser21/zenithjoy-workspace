import {isDeepStrictEqual} from 'node:util';
import {digest, isRecord, requireBinding} from './binding.mjs';

export function deliveryDigest(fields) {
  const canonical = JSON.stringify(fields, (_, value) => isRecord(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
    : value);
  return digest(canonical);
}

// The database reservation is committed before the single external create.
// A lost reply leaves an attempted slot that can only be read back.
export async function deliverOnce({
  store, key, fields, external, idField, attemptField, authorize, expectedFields = ['state', 'fields', 'fields_sha256', idField],
}) {
  requireBinding(isRecord(fields) && Object.keys(fields).length > 0, 'delivery_fields');
  const sha256 = deliveryDigest(fields);
  let row = await store.read(key);
  requireBinding(isRecord(row) && ['pending', 'attempted', 'confirmed', 'protected'].includes(row.state), 'delivery_state');
  requireBinding(row.fields === null ||
    (row.fields_sha256 === sha256 && deliveryDigest(row.fields) === sha256), 'delivery_fields');

  const unknown = {state: 'unknown', [idField]: null};
  const update = changes => store.update({
    key, expected: Object.fromEntries(expectedFields.map(field => [field, row[field]])), changes,
  });
  const exactMatch = candidate => typeof candidate?.id === 'string' && candidate.id && isRecord(candidate.fields) &&
    Object.entries(fields).every(([name,value]) => isDeepStrictEqual(candidate.fields[name], value));

  let existing = await external.find(fields);
  requireBinding(Array.isArray(existing.matches) && Array.isArray(existing.duplicates), 'delivery_readback');
  if (row.state === 'protected') return {state: row.state, [idField]: row[idField]};
  if (row.state === 'pending' && existing.matches.length === 0 && existing.duplicates.length === 1) {
    const prior = existing.duplicates[0];
    requireBinding(typeof prior.id === 'string' && prior.id, 'delivery_readback');
    const protectedRow = await update({state:'protected',[idField]:prior.id});
    return protectedRow.updated ? {state:'protected',[idField]:prior.id} : unknown;
  }
  if (existing.matches.length > 1 || existing.duplicates.length > 0 ||
    (existing.matches.length === 1 && !exactMatch(existing.matches[0]))) return unknown;
  if (row.state === 'confirmed') {
    return existing.matches[0]?.id === row[idField] ? {state:'confirmed',[idField]:row[idField]} : unknown;
  }
  if (row.state === 'pending') {
    if (existing.matches.length !== 0) return unknown;
    const reserved = await update({state:'attempted',fields,fields_sha256:sha256,
      ...(attemptField ? {[attemptField]:new Date().toISOString()} : {})});
    if (!reserved.updated) return unknown;
    row = reserved.row;
    if (authorize) await authorize();
    try { await external.create(fields); }
    catch { /* The request may have succeeded. Verify without issuing a second create. */ }
    try { existing = await external.find(fields); }
    catch { return unknown; }
  }
  if (existing.matches.length !== 1 || existing.duplicates.length > 0 || !exactMatch(existing.matches[0])) return unknown;
  const id = existing.matches[0].id;
  const confirmed = await update({state:'confirmed',[idField]:id});
  return confirmed.updated ? {state:'confirmed',[idField]:id} : unknown;
}
