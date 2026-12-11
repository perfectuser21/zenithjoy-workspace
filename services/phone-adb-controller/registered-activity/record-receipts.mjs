import {digest, isRecord, requireBinding} from './binding.mjs';
import {readOwnedToolOutput} from './run-facts.mjs';

function validPath(path) {
  return Array.isArray(path) && path.length > 0 && path.length <= 12 && path.every(key =>
    typeof key === 'string' && /^[a-zA-Z0-9_]+$/.test(key) &&
    !['__proto__', 'prototype', 'constructor'].includes(key),
  );
}
function from(value, path) {
  requireBinding(validPath(path), 'record_receipt_projection');
  return path.reduce((parent, key) => {
    requireBinding((isRecord(parent) || Array.isArray(parent) && /^[0-9]+$/.test(key)) && Object.hasOwn(parent,key), 'record_receipt_projection');
    return parent[key];
  }, value);
}
export function assignRecordField(target, path, value) {
  const keys = path.split('.');
  requireBinding(validPath(keys), 'record_receipt_projection');
  const last = keys.pop();
  const parent = keys.reduce((object, key) => {
    if (!Object.hasOwn(object, key)) object[key] = {};
    requireBinding(isRecord(object[key]), 'record_receipt_reserved');
    return object[key];
  }, target);
  requireBinding(!Object.hasOwn(parent, last), 'record_receipt_reserved');
  parent[last] = value;
}

export function attachRecordMetadata(changes, declaration, binding) {
  const record=structuredClone(changes);
  for (const [field,source] of Object.entries(declaration.context ?? {})) {
    assignRecordField(record,field,from(binding,source));
  }
  for (const [field,value] of Object.entries(declaration.values ?? {})) {
    assignRecordField(record,field,value);
  }
  for (const [field,policy] of Object.entries(declaration.join ?? {})) {
    requireBinding(typeof policy.separator==='string' && Array.isArray(policy.parts) && policy.parts.length>0,
      'record_receipt_projection');
    const parts=policy.parts.map(part=>{
      const value=from(record,part.path);
      requireBinding(typeof value==='string','record_receipt_projection');
      if(part.max===undefined)return value;
      requireBinding(Number.isSafeInteger(part.max) && part.max>0,'record_receipt_projection');
      return value.slice(0,part.max);
    });
    assignRecordField(record,field,parts.join(policy.separator));
  }
  for (const [field,source] of Object.entries(declaration.record ?? {})) {
    assignRecordField(record,field,from(record,source));
  }
  for (const [field,source] of Object.entries(declaration.utf8_hashes ?? {})) {
    const raw=from(record,source);
    requireBinding(typeof raw==='string','record_receipt_projection');
    assignRecordField(record,field,digest(raw));
  }
  for (const [field,source] of Object.entries(declaration.canonical_hashes ?? {})) {
    const sorted = JSON.stringify(from(record,source), (_, value) => isRecord(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
      : value);
    assignRecordField(record,field,digest(sorted));
  }
  for (const [field,source] of Object.entries(declaration.hashes ?? {})) {
    assignRecordField(record,field,digest(JSON.stringify(from(record,source))));
  }
  return record;
}

export function readManagedReceipt(receipts) {
  const byReference = new Map(Object.values(receipts).map(receipt => [receipt.reference, receipt]));
  return ({actionName,kind}) => {
    const receipt = byReference.get(actionName);
    requireBinding(receipt?.kind === kind && digest(JSON.stringify(receipt.result)) === receipt.sha256,
      'record_receipt_scope');
    return receipt;
  };
}

export function importRecordReceipts(changes, names, declaration, request, read = readOwnedToolOutput) {
  requireBinding(isRecord(changes) && isRecord(names) && isRecord(declaration) &&
    Object.keys(names).length === Object.keys(declaration).length, 'record_receipt_input');
  const record = structuredClone(changes);
  for (const [label, policy] of Object.entries(declaration)) {
    requireBinding(Object.hasOwn(names, label) && typeof names[label] === 'string', 'record_receipt_input');
    const receipt = read({...request, actionName: names[label], kind: policy.kind});
    for (const [destination, selector] of Object.entries(policy.fields)) {
      let value;
      if (selector === 'receipt_sha256') value = receipt.sha256;
      else if (isRecord(selector)) {
        const raw = from(receipt.result, selector.sha256);
        requireBinding(typeof raw === 'string', 'record_receipt_projection');
        value = digest(raw);
      } else value = from(receipt.result, selector);
      assignRecordField(record, destination, value);
    }
  }
  return record;
}
