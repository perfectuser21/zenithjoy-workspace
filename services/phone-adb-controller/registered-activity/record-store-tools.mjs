import {isDeepStrictEqual} from 'node:util';
import {isRecord, requireBinding} from './binding.mjs';
import {attachRecordMetadata, importRecordReceipts, readManagedReceipt} from './record-receipts.mjs';
import {bindRecordEvidence, importRecordArtifacts} from './record-evidence.mjs';
import {createDataProvider, inputObject} from './data-provider.mjs';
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


export function createRecordTools(dependencies,companyOptions) {
  const invoke = createDataProvider(Object.keys(operations), async (request, deps) => {
    const {pool, configuration, c, operation, binding} = request;
    const {grant,input}=selectStore(configuration,operation,request.input);
    const context = {...binding.business, ...c, run_id: binding.run_id};
    if (request.authorizeInsert) {
      const scopes=Object.values(grant.policy.scope??{});
      requireBinding(scopes.length>0 && scopes.every(field=>Object.hasOwn(c,field)), 'record_insert_scope');
    }
    const store=createScopedRecordStore(pool,grant.policy,context,{
      authorizeUpdate:request.authorizeUpdate,authorizeInsert:request.authorizeInsert,
    });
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
      nativeOriginal: request.nativeOriginal, originalRoot: deps.originalRoot,
    };
    let record = input[field];
    if (grant.receipts) {
      const read = request.managedReceipts === undefined ? deps.readReceipt : readManagedReceipt(request.managedReceipts);
      record = importRecordReceipts(record, input.receipts, grant.receipts, authority, read);
    }
    if (grant.evidence) record = bindRecordEvidence({record, evidence: input.evidence}, grant.evidence, authority);
    if (grant.artifacts) record = importRecordArtifacts(record, input.artifacts, grant.artifacts, authority);
    if (grant.metadata) record = attachRecordMetadata(record, grant.metadata, actionIdentity);
    if (operation === 'insert') return store.insert(record);
    return store.update({key: input.key, expected: input.expected, changes: record});
  }, dependencies, [], companyOptions);
  return async request => {
    const {binding, activityKey, kind} = request;
    const resources = binding.record_stores ?? {};
    const operation = Object.hasOwn(operations, kind) && operations[kind];
    const candidates = Object.keys(resources).filter(key => resources[key]?.operations?.includes(operation));
    requireBinding(operation && candidates.length, 'record_grant');
    const input = inputObject(request.args);
    let resource;
    let args = request.args;
    if (Object.hasOwn(input,'record_resource') && Object.hasOwn(input,'payload')) {
      requireBinding(Object.keys(input).length === 2 && isRecord(input.payload), 'record_fields');
      resource = input.record_resource;
      args = [JSON.stringify(input.payload)];
    } else if (candidates.includes(activityKey)) {
      resource = activityKey; // Compatibility with calls that used their own default destination.
    } else {
      requireBinding(candidates.length === 1, 'record_resource_required');
      [resource] = candidates;
    }
    requireBinding(candidates.includes(resource), 'record_grant');
    return invoke({...request, args, configuration:resources[resource], operation});
  };
}

export const invokeCapability = createRecordTools();
export const invokeManagedRecord = createRecordTools(undefined,{managedCompany:true});
