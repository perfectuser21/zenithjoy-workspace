import {resolveCopiedShareLink} from '../resolve-copied-share-link.mjs';
import {isDeepStrictEqual} from 'node:util';
import {isRecord, requireBinding} from './binding.mjs';
import {readBrainAuthority} from './brain-read.mjs';
import {uuid} from './business-scope.mjs';
import {readVerifiedWorkflowDelivery} from './verified-workflow-delivery.mjs';

function at(value, path) {
  return path.reduce((parent, field) =>
    isRecord(parent) && Object.hasOwn(parent, field) ? parent[field] : undefined, value);
}

function matchesBindings(record, bindings, context) {
  return Object.entries(bindings).every(([path, name]) => {
    const expected = at(context, name.split('.'));
    return expected != null && at(record, path.split('.')) === expected;
  });
}

export async function verifyUpstreamRecord({
  binding, row, recordKey, declaration,
  resolveLink = resolveCopiedShareLink,
  readTask = (id, authority) => readBrainAuthority(authority, '/tasks/' + id),
}) {
  const {task_input, task_map_input, ids_input, runs_input, run_field, workflow, activity, collection, key,
    output_scope, row_bindings, matching_fields, host_aliases, direct_record} = declaration;
  const input = binding.business;
  const id = at(recordKey, [key]);
  const taskId = at(input, task_map_input ? [...task_map_input,id] : task_input);
  const ids = at(input, ids_input);
  const runId = at(input, run_field ? [...runs_input,id,run_field] : [...runs_input,id]);
  requireBinding(typeof id === 'string' && Array.isArray(ids) && ids.includes(id), 'upstream_input');
  const context = binding.resource.context;
  requireBinding(isRecord(row) && row[key] === id && matchesBindings(row, row_bindings, context), 'upstream_scope');
  if (direct_record && at(input, direct_record.mode_input) === direct_record.mode) {
    const url = at(input, direct_record.url_input);
    const recordedRun = at(row, direct_record.source_run);
    const hashes = direct_record.seals.map(path => at(row,path));
    requireBinding(taskId === undefined && at(input,runs_input) === undefined &&
      typeof url === 'string' && url === at(row,direct_record.row_url) &&
      typeof recordedRun === 'string' && uuid.test(recordedRun) && recordedRun !== binding.run_id &&
      at(row,direct_record.binding_run) === recordedRun &&
      hashes.every(value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)), 'upstream_direct_record');
    const identity = direct_record.link_identity;
    if (identity) {
      const canonical = identity.canonical_prefix + id;
      const share = identity.share_prefix + id;
      if (url !== canonical && url !== share && url !== share + '/') {
        requireBinding(new RegExp(identity.short_pattern).test(url), 'upstream_link');
        const proof = await resolveLink(url);
        requireBinding(proof?.content_type === identity.content_type &&
          proof.content_id === id && proof.resolved_url === canonical, 'upstream_link');
      }
    }
    return {source_mode:direct_record.mode,run_id:recordedRun};
  }
  requireBinding(typeof taskId === 'string' && typeof runId === 'string' && runId !== binding.run_id, 'upstream_input');
  const approved = host_aliases && at(binding.resource, [...host_aliases.path, taskId]);
  if (approved) {
    const sourceRun = at(approved, [host_aliases.run_id]);
    requireBinding(at(approved, [host_aliases.run_tag]) === runId && typeof sourceRun === 'string' &&
      uuid.test(sourceRun) && sourceRun !== binding.run_id &&
      matchesBindings(row, host_aliases.row_bindings, approved), 'upstream_alias');
    return {run_id: sourceRun, alias: taskId};
  }
  requireBinding(uuid.test(taskId) && taskId !== binding.task_id && uuid.test(runId), 'upstream_input');

  const upstreamTask = await readTask(taskId, binding);
  const outputs = readVerifiedWorkflowDelivery(upstreamTask, {taskId, runId, tenantId: context.tenant_id, workflow, activityKey: activity});
  const items = Array.isArray(outputs?.[collection]) ? outputs[collection].filter(item => at(item, [key]) === id) : [];
  requireBinding(items.length === 1, 'upstream_output');
  const [item] = items;
  requireBinding(matchesBindings(item, output_scope, context), 'upstream_scope');
  requireBinding(matching_fields.every(field => {
    const outputPath = typeof field === 'string' ? field : field.output;
    const rowPath = typeof field === 'string' ? field : field.row;
    const observed = at(item, outputPath.split('.'));
    return observed !== undefined && observed !== null && isDeepStrictEqual(observed, at(row, rowPath.split('.')));
  }), 'upstream_record');
  return {task_id: taskId, run_id: runId};
}
