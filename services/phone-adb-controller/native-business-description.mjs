import {join,isAbsolute} from 'node:path';
import {outboxOperations,resolveOutboxGrants} from './native-outbox-delivery.mjs';
import {exact, need, uuid} from './registered-activity/business-scope.mjs';
import {describeExternalRecords} from './native-external-record.mjs';
import {actionReservationOperations,describeActionReservations} from './native-action-reservation.mjs';

const name = /^[a-z][a-z0-9_]{0,63}$/;
const relationName = /^[a-z][a-z0-9_]{0,62}\.[a-z][a-z0-9_]{0,62}$/;
const kinds = [['read','native_record_reads'],['insert','native_record_inserts'],['update','native_record_updates']];
const sensitive = /password|credential|secret|token|api_?key|private_?key|cookie|authorization/i;
const publicNames = items => Array.isArray(items)
  ? items.filter(item => typeof item === 'string' && name.test(item) && !sensitive.test(item)) : [];
const names = object => publicNames(Object.keys(object ?? {}));
const formats = rule => ['xml','png'].filter(format => Object.hasOwn(rule?.formats ?? {}, format));
const authorized = (scope, field) => {
  const options = scope.resource[field];
  return options && Object.hasOwn(options, scope.workflow) ? options[scope.workflow] : undefined;
};

function describeStore(config, operation, store) {
  if (!config?.operations?.includes(operation)) return;
  const grant = config.per_operation?.[operation] ?? config;
  const policy = grant.policy;
  if (!grant.operations?.includes(operation) || !relationName.test(policy?.relation ?? '')) return;
  const key = publicNames(policy.key);
  const fields = publicNames(operation === 'update' ? policy.update?.fields : policy.fields);
  const {evidence, receipts, artifacts} = operation === 'read' ? {} : grant;
  const hasExtras = evidence || receipts || artifacts;
  const base = operation === 'update' ? ['key','expected','changes']
    : operation === 'insert' && hasExtras ? ['record'] : [...key,...(operation === 'insert' ? fields : [])];
  return {
    ...(store === undefined ? {} : {store}),
    relation:policy.relation, key, fields,
    payload_keys:[...(store === undefined ? [] : ['store']),...base,
      ...(evidence ? ['evidence'] : []),...(receipts ? ['receipts'] : []),
      ...(artifacts ? ['artifacts'] : [])],
    ...(operation === 'update' ? {expected_fields:publicNames(policy.update?.expected)} : {}),
    ...(evidence ? {evidence_formats:formats(evidence)} : {}),
    ...(artifacts ? {artifact_formats:Object.fromEntries(names(artifacts).map(label => [label,formats(artifacts[label])]))} : {}),
    ...(receipts ? {receipt_names:names(receipts)} : {}),
  };
}

function describeResources(resources, operation) {
  const result = [];
  for (const resource of names(resources)) {
    const entry = resources[resource];
    if (!entry?.operations?.includes(operation)) continue;
    const stores = entry.by_store
      ? names(entry.by_store).map(store => describeStore(entry.by_store[store],operation,store)).filter(Boolean)
      : [describeStore(entry,operation)].filter(Boolean);
    if (stores.length) result.push({record_resource:resource,stores});
  }
  return result;
}

export function describeNativeBusiness(scope, input, principal) {
  exact(input, []);
  const operations = {};
  for (const [operation, field] of kinds) {
    const resources = describeResources(authorized(scope,field),operation);
    if (resources.length) operations['record_'+operation] = resources;
  }
  const deliveryResources=names(resolveOutboxGrants(scope));
  if (deliveryResources.length) {
    for (const operation of outboxOperations) {
      const payloadKeys=operation==='outbox_deliver'?['key','outbox_id','payload_sha256','qualification_status','fields']:[];
      operations[operation]=deliveryResources.map(delivery_resource=>({delivery_resource,payload_keys:payloadKeys}));
    }
  }
  const actionReservations=describeActionReservations(scope);
  if (actionReservations.length) {
    for (const operation of actionReservationOperations) operations[operation]=actionReservations;
  }
  const externalRecords = describeExternalRecords(scope);
  if (externalRecords.length) operations.external_record_read = externalRecords;
  const company = authorized(scope,'native_company_snapshots');
  if (Array.isArray(company?.fields)) operations.company_snapshot={fields:company.fields.filter(field =>
    typeof field === 'string' && /^(wiki|runtime_config)\.[a-z][a-z0-9_]{0,63}$/.test(field) && !sensitive.test(field))};
  const audio=authorized(scope,'native_asr');
  const recordings=names(audio).filter(resource=>audio[resource]?.source==='managed_recording');
  const witnessed=names(audio).filter(resource=>audio[resource]?.source==='agent_recording');
  if (witnessed.length) operations.witness_audio_original={audio_resources:witnessed.map(resource=>{
    const {audio_dir,max_seconds}=audio[resource];
    need(isAbsolute(audio_dir)&&[principal?.task_id,principal?.run_id].every(id=>typeof id==='string'&&uuid.test(id)),'ASR_OWNER');
    const dir=join(audio_dir,principal.task_id,principal.run_id,resource);
    return {audio_resource:resource,max_seconds,input_fields:['audio_resource','seconds'],recording_path:join(dir,'recording.mkv'),ready_path:join(dir,'started'),
      instructions:'提交本资源名和录制秒数，保持见证请求在途。等本轮 ready_path 出现，核实任务、运行、设备后由 Agent 按现场选择参数，使用声明的客户端和设备环境直接录到 recording_path。用 --serial 指定设备、--record 指定新 MKV、--audio-source=playback、--time-limit 指定本轮秒数，保留画面和设备音轨。服务只见证实时写入；取得回执后再用同一资源调用 asr。未知状态先查原进程与原请求。'};
  })};
  const asr=names(audio).filter(resource=>recordings.includes(resource)||witnessed.includes(resource)
    || Object.hasOwn(scope.business?.scope?.audio_resources ?? {},resource));
  if (asr.length) operations.asr={audio_resources:asr};
  if (recordings.length) operations.capture_audio_original={audio_resources:recordings.map(resource=>({
    audio_resource:resource,max_seconds:audio[resource].max_seconds,
  }))};
  if (typeof scope.resource.context?.adb_host_config === 'string' && /^[a-f0-9]{64}$/.test(scope.resource.context.adb_host_config_sha256 ?? '')) {
    operations.capture_adb_original={formats:['xml','png']};
  }
  const result = {protocol:'foundation-business-capabilities/v1',operations};
  need(Buffer.byteLength(JSON.stringify(result)) <= 24 * 1024,'DESCRIPTION_OVERSIZED');
  return result;
}
