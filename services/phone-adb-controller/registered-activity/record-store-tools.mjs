import {isDeepStrictEqual} from 'node:util';
import {isRecord, requireBinding} from './binding.mjs';
import {attachRecordMetadata, importRecordReceipts} from './record-receipts.mjs';
import {bindRecordEvidence, importRecordArtifacts} from './record-evidence.mjs';
import {createDataProvider} from './data-provider.mjs';
import {verifyUpstreamRecord} from './upstream-record.mjs';
import {createScopedRecordStore, readScopedRelatedRecord} from './scoped-record-store.mjs';

const operations = {record_read: 'read', record_insert: 'insert', record_update: 'update'};
function selectStore(config, operation, input) {
  let selected=config, payload=input;
  if (isRecord(config.by_store)) {
    const {store,...fields}=input;
    requireBinding(typeof store==='string' && Object.hasOwn(config.by_store,store),'record_grant');
    selected=config.by_store[store];
    payload=fields;
  }
  requireBinding(Array.isArray(selected?.operations) && selected.operations.includes(operation),'record_grant');
  if (isRecord(selected.per_operation) && Object.hasOwn(selected.per_operation,operation)) {
    selected=selected.per_operation[operation];
  }
  requireBinding(isRecord(selected.policy) && selected.operations.includes(operation),'record_grant');
  return {grant:selected,input:payload};
}


export function createRecordTools(dependencies) {
  const invoke = createDataProvider(Object.keys(operations), async (request, deps) => {
    const {pool, configuration, c, operation, binding} = request;
    const {grant,input}=selectStore(configuration,operation,request.input);
    const context = {...binding.business, ...c, run_id: binding.run_id};
    const store = createScopedRecordStore(pool, grant.policy, context);
    if (grant.upstream) {
      requireBinding(operation === 'read' || operation === 'update', 'upstream_operation');
      const recordKey = operation === 'read' ? input : input.key;
      const row = await store.read(recordKey);
      await verifyUpstreamRecord({binding, row, recordKey, declaration: grant.upstream, readTask: deps.readTask});
      if (operation === 'read') {
        if (!grant.related) return row;
        const related = await readScopedRelatedRecord(pool, grant.related, {...context, selected: row});
        return {row, related};
      }

      // All columns used to authorize the row must still match in the UPDATE.
      const checkedColumns = grant.upstream.matching_fields.map(field => (typeof field === 'string' ? field : field.row).split('.')[0]);
      requireBinding(checkedColumns.every(column => grant.policy.update?.expected.includes(column)), 'upstream_guard');
      requireBinding(isRecord(input.expected), 'record_fields');
      if (Object.entries(input.expected).some(([column, value]) => !isDeepStrictEqual(row[column], value))) {
        return {updated: false, row};
      }
    }
    if (operation === 'read' || (!grant.evidence && !grant.receipts && !grant.metadata && !grant.artifacts)) return store[operation](input);
    const actionIdentity={...binding,action:{...request.identity,tool_action:request.actionName}};
    if (operation==='insert' && grant.metadata && !grant.evidence && !grant.receipts && !grant.artifacts) {
      return store.insert(attachRecordMetadata(input,grant.metadata,actionIdentity));
    }
    const field = operation === 'insert' ? 'record' : 'changes';
    const required = [field, ...(operation === 'update' ? ['key', 'expected'] : []),
      ...(grant.evidence ? ['evidence'] : []), ...(grant.receipts ? ['receipts'] : []),
      ...(grant.artifacts ? ['artifacts'] : [])];
    requireBinding(Object.keys(input).length === required.length &&
      required.every(name => Object.hasOwn(input, name)), 'record_fields');
    const authority = {
      binding, activityKey: request.activityKey, cwd: request.cwd, identity: request.identity,
      readArtifact: deps.readArtifact, readHistory: deps.readHistory,
    };
    let record = input[field];
    if (grant.receipts) record = importRecordReceipts(record, input.receipts, grant.receipts, authority, deps.readReceipt);
    if (grant.evidence) record = bindRecordEvidence({record, evidence: input.evidence}, grant.evidence, authority);
    if (grant.artifacts) record = importRecordArtifacts(record, input.artifacts, grant.artifacts, authority);
    if (grant.metadata) record = attachRecordMetadata(record, grant.metadata, actionIdentity);
    if (operation === 'insert') return store.insert(record);
    return store.update({key: input.key, expected: input.expected, changes: record});
  }, dependencies);
  return async request => {
    const {binding, activityKey, kind} = request;
    const activities = binding.record_stores;
    const configured = isRecord(activities) && Object.hasOwn(activities, activityKey) && activities[activityKey];
    const operation = Object.hasOwn(operations, kind) && operations[kind];
    requireBinding(operation && Array.isArray(configured?.operations) &&
      configured.operations.includes(operation),'record_grant');
    return invoke({...request, configuration:configured, operation});
  };
}

export const invokeCapability = createRecordTools();
