import { randomUUID } from 'node:crypto';
import { exact, need } from './registered-activity/business-scope.mjs';
import { invokeManagedRecord } from './registered-activity/record-store-tools.mjs';

export function readNativeRecord(scope, principal, input, {invoke=invokeManagedRecord}={}) {
  return invokeNativeRecord(scope, principal, input, 'read', invoke);
}

export function updateNativeRecord(scope, principal, input, {authorizeUpdate, managedReceipts, invoke=invokeManagedRecord}={}) {
  need(typeof authorizeUpdate==='function','RECORD_UPDATE_AUTHORITY');
  return invokeNativeRecord(scope, principal, input, 'update', invoke, {authorizeUpdate,managedReceipts});
}

export function insertNativeRecord(scope, principal, input, {authorizeInsert, managedReceipts, invoke=invokeManagedRecord}={}) {
  need(typeof authorizeInsert==='function','RECORD_INSERT_AUTHORITY');
  return invokeNativeRecord(scope, principal, input, 'insert', invoke, {authorizeInsert,managedReceipts});
}

async function invokeNativeRecord(scope, principal, input, operation, invoke, authorization) {
  const kind='record_'+operation;
  const errorPrefix=kind.toUpperCase();
  exact(input,['record_resource','payload']);
  const name=input.record_resource;
  need(typeof name==='string' && /^[a-z][a-z0-9_]{0,63}$/.test(name),errorPrefix+'_RESOURCE');
  const policies=scope.resource['native_record_'+operation+'s'];
  const stores=policies && Object.hasOwn(policies,scope.workflow) && policies[scope.workflow];
  need(stores && Object.hasOwn(stores,name) && stores[name]?.operations?.includes(operation),errorPrefix+'_GRANT');
  const {task_id,run_id}=principal;
  const action_id=randomUUID();
  return invoke({
    kind,activityKey:name,actionName:action_id,...authorization,nativeOriginal:principal,
    identity:{task_id,run_id,activity_key:name,action_id},
    binding:{task_id,run_id,deadline_ms:scope.deadline,business:scope.business,
      resource:scope.resource,record_stores:{[name]:stores[name]}},
    args:[JSON.stringify(input)],
  });
}
