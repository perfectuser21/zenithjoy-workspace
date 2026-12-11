import { randomUUID } from 'node:crypto';
import { exact, need } from './registered-activity/business-scope.mjs';
import { invokeManagedRecord } from './registered-activity/record-store-tools.mjs';

export async function readNativeRecord(scope, principal, input, {invoke=invokeManagedRecord}={}) {
  exact(input,['record_resource','payload']);
  const name=input.record_resource;
  need(typeof name==='string' && /^[a-z][a-z0-9_]{0,63}$/.test(name),'RECORD_READ_RESOURCE');
  const policies=scope.resource.native_record_reads;
  const stores=policies && Object.hasOwn(policies,scope.workflow) && policies[scope.workflow];
  need(stores && Object.hasOwn(stores,name) && stores[name]?.operations?.includes('read'),'RECORD_READ_GRANT');
  const {task_id,run_id}=principal;
  const action_id=randomUUID();
  return invoke({
    kind:'record_read',activityKey:name,actionName:action_id,
    identity:{task_id,run_id,activity_key:name,action_id},
    binding:{task_id,run_id,deadline_ms:scope.deadline,business:scope.business,
      resource:scope.resource,record_stores:{[name]:stores[name]}},
    args:[JSON.stringify(input)],
  });
}
