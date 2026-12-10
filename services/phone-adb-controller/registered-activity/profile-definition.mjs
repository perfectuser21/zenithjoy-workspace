import {actorFactKinds} from './binding.mjs';
import {capabilityKinds} from './workflow-capabilities.mjs';
import {nativeControlKinds, nativeObservationKinds} from './native-adb.mjs';
// Compile the registered contract into the immutable document consumed by Foundation.
import {createHash} from 'node:crypto';
import {parse} from 'yaml';
import {generateAcceptance, resolveActivity, verifyAcceptance} from '../leadgen-foundation/contract-acceptance.mjs';

const prefix = 'services/phone-adb-controller/registered-activity/';
export const registeredAdapter = prefix + 'adapter.mjs';
export const registeredWorkflowResources = prefix + 'workflow-resources.mjs';
const sharedReadbackVerifier = prefix + 'business-readback-verifier.mjs';
const resourceClient = 'services/phone-adb-controller/standalone-skill-ipc.mjs';
export const registeredProfilePath = workflow => prefix + 'profiles/' + workflow + '.json';
const canonical = value => JSON.stringify(value, (_, v) => v && typeof v === 'object' && !Array.isArray(v)
  ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v);
const requireValue = (value, reason) => { if (!value) throw Error('REGISTERED_PROFILE_' + reason); };
const same = (a, b) => canonical(a) === canonical(b);
const list = value => Array.isArray(value) && value.every(s => typeof s === 'string' && s.length) && new Set(value).size === value.length;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

export function sharedWorkflowTools(registration) {
  return registration.workflow_agent?.resource_provider === registeredWorkflowResources ? [...capabilityKinds] : [];
}

export function sharedWorkflowFacts(registration) {
  return registration.workflow_agent?.resource_provider === registeredWorkflowResources ? actorFactKinds : [];
}

function resolveSlot(documents, workflow, slot) {
  const key = slot.key ?? slot.ref?.split('.')[1];
  const {item: source} = resolveActivity(documents, workflow, key);
  const methods = source.implementation_bindings.filter(binding => !binding.purpose);
  requireValue(methods.length === 1 && methods[0].kind === 'skill', 'ACTIVITY_SKILL');
  return {source, key, skill: methods[0].path};
}

function verifyRecordStoreGrants(stores, activities) {
  if (stores === undefined) return;
  requireValue(stores && Object.getPrototypeOf(stores) === Object.prototype, 'RECORD_STORES');
  for (const [activity, grant] of Object.entries(stores)) {
    requireValue(Object.hasOwn(activities, activity) && list(grant?.operations) &&
      grant.operations.length > 0 && grant.operations.every(operation =>
        ['read', 'insert', 'update'].includes(operation) &&
        activities[activity].capability_kinds.includes('record_' + operation)), 'RECORD_GRANT');
    const stores = grant.by_store ? Object.values(grant.by_store) : [grant];
    requireValue(stores.length > 0 && stores.every(store => store?.policy && list(store.operations) &&
      store.operations.length > 0 && store.operations.every(operation => grant.operations.includes(operation))),
    'RECORD_OPERATION_POLICY');
    for (const store of stores) {
      for (const [operation, config] of Object.entries(store.per_operation ?? {})) {
        requireValue(store.operations.includes(operation) && config?.policy &&
          same(config.operations, [operation]), 'RECORD_OPERATION_POLICY');
      }
    }
  }
}

function optionalNativeAdb(config, tools) {
  const observe=config.native_adb_observe, control=config.native_adb_control;
  if(observe===undefined&&control===undefined)return undefined;
  const access=control===true?'control':'observe';
  requireValue(
    (control===true&&observe===undefined&&!tools.includes('dm_commit_once')||observe===true&&control===undefined)
    &&(access==='control'?nativeControlKinds:nativeObservationKinds).every(kind=>tools.includes(kind)),
    'NATIVE_ADB_GRANT',
  );
  return {entry:prefix+'native-adb.mjs',access};
}

export function workflowResultVerifier(workflowAgent) {
  const verifier=workflowAgent?.result_verifier;
  requireValue(verifier===undefined || typeof verifier==='string' &&
    /^services\/phone-adb-controller\/registered-activity\/[a-z][a-z0-9-]*\.mjs$/.test(verifier), 'WORKFLOW_AGENT_VERIFIER');
  return verifier;
}

function workflowAgentFiles(workflowAgent) {
  if (workflowAgent === undefined) return null;
  requireValue(workflowAgent !== null && Object.getPrototypeOf(workflowAgent) === Object.prototype &&
    Object.keys(workflowAgent).every(key => ['workflow_skill','support_files','resource_provider','result_verifier'].includes(key)) &&
    typeof workflowAgent.workflow_skill === 'string' &&
    /^services\/phone-adb-controller\/skills\/[a-z0-9][a-z0-9-]*\/SKILL\.md$/.test(workflowAgent.workflow_skill),
    'WORKFLOW_AGENT_METHOD');
  const skill = workflowAgent.workflow_skill;
  const root = skill.slice(0, -'SKILL.md'.length);
  const support = workflowAgent.support_files ?? [];
  requireValue(list(support) && support.every(path => path.startsWith(root) &&
    /^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*\.(?:md|json)$/.test(path.slice(root.length)) &&
    path !== skill), 'WORKFLOW_AGENT_SUPPORT');
  const provider = workflowAgent.resource_provider;
  requireValue(provider === undefined || provider === registeredWorkflowResources, 'WORKFLOW_AGENT_RESOURCES');
  const verifier=workflowResultVerifier(workflowAgent);
  requireValue(verifier !== sharedReadbackVerifier || provider === undefined, 'WORKFLOW_AGENT_RESOURCES');
  return {paths: [skill, ...support, ...(provider ? [provider, resourceClient] : []), ...(verifier ? [verifier] : [])]};
}

export function isNativeSkillRegistration(registration) {
  const agent = registration.workflow_agent;
  return Boolean(agent && agent.resource_provider === undefined
    && (agent.result_verifier === undefined || agent.result_verifier === sharedReadbackVerifier));
}

function nativeSkillContract(documents, workflow, registration) {
  const definition = documents[workflow];
  const activities = {};
  const contractActivities = definition.activities.map((slot, index) => {
    const {source, key, skill} = resolveSlot(documents, workflow, slot);
    activities[key] = {skill};
    const phase = definition.always_run?.includes(key) ? 'finalize' : 'source';
    const runtime = {phase, protocol:'json-stdio-v1', entry:'host.mjs', executor_kind:'agent', on_status:registration.on_status};
    return {key, order:index + 1, budget:source.budget, failure:source.failure, runtime};
  });
  return {contract:{workflow, goal:registration.goal, activities:contractActivities}, activities};
}

export function createRegisteredProfile({documents, workflow, lock, capabilities, read, runtimeFiles}) {
  const definition = documents[workflow];
  const registration = definition.implementation.foundation_registration;
  const workflowMethod = workflowAgentFiles(registration.workflow_agent);
  if (isNativeSkillRegistration(registration)) {
    const {contract, activities} = nativeSkillContract(documents, workflow, registration);
    const paths = new Set(workflowMethod.paths);
    for (const {skill} of Object.values(activities)) {
      const source = read(skill);
      paths.add(skill);
      const front = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(String(source));
      const support = front ? parse(front[1])?.metadata?.support_files ?? [] : [];
      requireValue(Array.isArray(support) && support.every(file =>
        typeof file === 'string' && file.startsWith(skill.slice(0, -'SKILL.md'.length)) &&
        /\.(?:md|json)$/.test(file) && file.split('/').every(part => /^[a-zA-Z0-9_.-]+$/.test(part) && part !== '.' && part !== '..')),
      'NATIVE_SKILL_SUPPORT');
      for (const file of support) paths.add(file);
    }
    const files = Object.fromEntries([...paths].sort().map(file => [file, digest(read(file))]));
    return {schema_version: 1, contract, profile: {
      commander: {provider: 'codex', model: registration.model},
      workflow_agent: structuredClone(registration.workflow_agent),
      skill_source: {repository: lock.repository, revision: lock.revision},
      skill_runtime: {activities}, files,
    }};
  }
  const checkerProvider = {command: '@node', entry: prefix + 'facts.mjs', timeout_ms: 120000};
  const shared = sharedWorkflowTools(registration);
  const required = new Set([...shared,...sharedWorkflowFacts(registration)]), methods = new Set(), contractActivities = [], activities = {};
  for (const [index, slot] of definition.activities.entries()) {
    const {source, key, skill} = resolveSlot(documents, workflow, slot);
    const acceptance = generateAcceptance({documents, workflow, activity:key});
    const config = registration.activities[key];
    const tools = acceptance.document.required_host_tools;
    requireValue(config && source.runtime.entry === registeredAdapter && source.runtime.executor_kind === 'agent', 'ENTRY');
    requireValue(list(tools) && list(config.evidence_kinds) && list(config.context_keys), 'CAPABILITY_SCOPE');
    const inputKeys = Object.keys(definition.runtime.input_schema.properties.business.properties);
    requireValue(config.context_keys.every(key => inputKeys.includes(key)), 'INPUT_SCOPE');
    for (const kind of [...tools, ...config.evidence_kinds]) {
      requireValue(Object.hasOwn(capabilities, kind), 'CAPABILITY_' + kind);
      required.add(kind);
    }
    const facts = Object.values(source.delivery?.report?.facts ?? {});
    requireValue(facts.every(fact => config.evidence_kinds.includes(fact.operation)), 'UNAVAILABLE_REPORT_FACT');
    methods.add(skill);
    const operations = config.evidence_kinds.map(kind => [kind, capabilities[kind].usage].filter(Boolean).join(' '));
    const description = [
      '每条检查的 evidence.source 都逐字复制本次工具返回的完整 evidence_ref。同一回执用于多条判据时复用同一原值。',
      '完工时从该动作的交接归档核业务 outputs。通过时把该对象完整作为 output_json 的内容；证据另列在各判据 evidence。与原件冲突或无法核实的字段应在对应判据记录。',
      ...operations,
    ].join('\n');
    const checker = {mode: 'agent', timeout_ms: 300000,
      evidence: {roots: ['registered-evidence'], provider: {...checkerProvider, description}}};
    if (config.checker_phase_policy) checker.phase_policy = config.checker_phase_policy;
    activities[key] = {skill, capability_kinds: tools, evidence_kinds: config.evidence_kinds,
      context_keys: config.context_keys, handoff_keys: [...new Set(source.inputs.map(input => input.type))],
      checker, allow_empty: source.failure.empty_ok.length > 0};
    const nativeAdb = optionalNativeAdb(config, tools);
    if(nativeAdb) {
      requireValue(runtimeFiles.includes(nativeAdb.entry), 'NATIVE_ADB_UNFROZEN');
      activities[key].native_adb = nativeAdb;
    }
    const phase = definition.always_run?.includes(key) ? 'finalize' : 'source';
    const runtime = {phase, protocol: 'json-stdio-v1', entry: registeredAdapter, executor_kind: 'agent',
      on_status: registration.on_status};
    contractActivities.push({key, order: index + 1, budget: source.budget, acceptance, failure: source.failure, runtime});
  }
  verifyRecordStoreGrants(registration.record_stores, activities);
  for (const activity of Object.keys(registration.link_policies ?? {})) {
    requireValue(Object.hasOwn(activities, activity) && activities[activity].capability_kinds.includes('link_resolve'), 'LINK_GRANT');
  }
  const modules = Object.fromEntries([...required].sort().map(kind => [kind, capabilities[kind].entry]));
  const paths = new Set([...runtimeFiles, ...methods]);
  for (const file of workflowMethod?.paths ?? []) paths.add(file);
  for (const kind of required) {
    paths.add(capabilities[kind].entry);
    for (const file of capabilities[kind].files ?? []) paths.add(file);
  }
  const files = Object.fromEntries([...paths].sort().map(path => [path, digest(read(path))]));
  const kinds = [...new Set([...shared, ...Object.values(activities).flatMap(activity => activity.capability_kinds)])].sort();
  const profile = {adapter: registeredAdapter, commander: {provider: 'codex', model: registration.model},
    ...(workflowMethod ? {workflow_agent: structuredClone(registration.workflow_agent)} : {}),
    registered_activity: {resource_scope: registration.resource_scope, binding_env_prefix: registration.binding_env_prefix, capabilities: modules,
      ...(registration.link_policies ? {link_policies: registration.link_policies} : {}),
      ...(registration.record_stores ? {record_stores: registration.record_stores} : {}),
      ...(registration.task_field_grants ? {task_field_grants: registration.task_field_grants} : {}),
      ...(registration.resource_identity_fields ? {resource_identity_fields: registration.resource_identity_fields} : {})},
    skill_source: {repository: lock.repository, revision: lock.revision},
    skill_runtime: {control_dir: 'control', tool_isolation: 'registered_only', tools: prefix + 'tools.txt',
      codex: {command: '@codex', args: ['-c', 'model=' + JSON.stringify(registration.model), '-c', 'approval_policy="never"'], env_keys: []},
      host_tools: {command: '@node', entry: prefix + 'invoke.mjs', kinds, timeout_ms: 420000, response_paths: kinds.includes('phone_screenshot') ? ['result','result.image_ref'] : ['result']}, activities}, files};
  return {schema_version: 1, contract: {workflow, goal: registration.goal, activities: contractActivities}, profile};
}

export function verifyRegisteredProfile(document, {documents, workflow}) {
  const {contract, profile} = document, source = documents[workflow];
  const registration = source.implementation.foundation_registration;
  const workflowMethod = workflowAgentFiles(registration.workflow_agent);
  if (isNativeSkillRegistration(registration)) {
    const expected = nativeSkillContract(documents, workflow, registration);
    requireValue(document.schema_version === 1 && same(contract, expected.contract), 'NATIVE_SKILL_CONTRACT');
    requireValue(same(Object.keys(profile).sort(), ['commander','files','skill_runtime','skill_source','workflow_agent']) &&
      same(profile.commander, {provider:'codex', model:registration.model}) &&
      same(profile.workflow_agent, registration.workflow_agent) &&
      same(profile.skill_runtime, {activities:expected.activities}), 'NATIVE_SKILL_ENTRY');
    const skills = Object.values(expected.activities).map(item => item.skill);
    const required = new Set([...workflowMethod.paths, ...skills]);
    const directories = [registration.workflow_agent.workflow_skill, ...skills].map(file => file.slice(0, -'SKILL.md'.length));
    requireValue([...required].every(file => Object.hasOwn(profile.files, file)) &&
      Object.entries(profile.files).every(([file, hash]) =>
        /^[a-f0-9]{64}$/.test(hash) && (required.has(file) ||
          directories.some(dir => file.startsWith(dir + 'references/') && /^[a-zA-Z0-9/_-]+\.(?:md|json)$/.test(file)))),
    'NATIVE_SKILL_FILES');
    return true;
  }
  requireValue(document.schema_version === 1 && contract.workflow === workflow && profile.adapter === registeredAdapter &&
    profile.files[profile.adapter] && !profile.leadgen, 'ENTRY');
  requireValue(same(profile.workflow_agent, registration.workflow_agent) &&
    (!workflowMethod || workflowMethod.paths.every(file =>
      Object.hasOwn(profile.files, file) && /^[a-f0-9]{64}$/.test(profile.files[file]))),
    'WORKFLOW_AGENT_BINDING');
  requireValue(same(profile.registered_activity.task_field_grants ?? {},registration.task_field_grants ?? {}), 'TASK_FIELD_GRANTS');
  requireValue(profile.registered_activity.resource_scope === registration.resource_scope &&
    profile.registered_activity.binding_env_prefix === registration.binding_env_prefix &&
    same(profile.registered_activity.resource_identity_fields, registration.resource_identity_fields), 'RESOURCE_SCOPE');
  const slots = source.activities.map(slot => slot.key ?? slot.ref.split('.')[1]);
  requireValue(same(slots, contract.activities.map(a => a.key)) && same(slots, Object.keys(profile.skill_runtime.activities)), 'SLOTS');
  const runtime = profile.skill_runtime;
  requireValue(same(profile.registered_activity.record_stores, registration.record_stores), 'RECORD_STORES');
  verifyRecordStoreGrants(profile.registered_activity.record_stores, runtime.activities);
  requireValue(same(profile.registered_activity.link_policies, registration.link_policies), 'LINK_POLICIES');
  const shared = sharedWorkflowTools(registration);
  const granted = new Set([...shared,...sharedWorkflowFacts(registration),...Object.values(runtime.activities).flatMap(spec => [...spec.capability_kinds, ...spec.evidence_kinds])]);
  requireValue(same([...granted].sort(), Object.keys(profile.registered_activity.capabilities).sort()), 'MODULE_SCOPE');
  requireValue(runtime.tool_isolation === 'registered_only', 'ISOLATION');
  for (const file of [runtime.tools, runtime.host_tools.entry, ...Object.values(profile.registered_activity.capabilities)]) {
    requireValue(profile.files[file], 'UNFROZEN');
  }
  for (const [i, slot] of source.activities.entries()) {
    const {source: activity, key, skill} = resolveSlot(documents, workflow, slot);
    const entry = contract.activities[i], spec = runtime.activities[key], config = source.implementation.foundation_registration.activities[key];
    verifyAcceptance(entry.acceptance, {documents, workflow, activity: key});
    const nativeAdb = optionalNativeAdb(config, entry.acceptance.document.required_host_tools);
    requireValue(same(spec.native_adb, nativeAdb) && (!nativeAdb || profile.files[nativeAdb.entry]), 'NATIVE_ADB_BINDING');
    requireValue(entry.order === i + 1 && same(entry.budget, activity.budget) && same(entry.failure, activity.failure), 'CONTRACT');
    requireValue(entry.runtime.executor_kind === 'agent' && entry.runtime.entry === registeredAdapter &&
      activity.runtime.entry === registeredAdapter && entry.runtime.protocol === 'json-stdio-v1' && spec.skill === skill && profile.files[skill], 'BINDING');
    const expectedChecker = spec.checker?.mode === 'agent' &&
      spec.checker.phase_policy === config.checker_phase_policy && profile.files[spec.checker.evidence.provider.entry];
    requireValue(same(spec.capability_kinds, entry.acceptance.document.required_host_tools) && same(spec.context_keys, config.context_keys) &&
      same(spec.evidence_kinds, config.evidence_kinds) && Object.values(activity.delivery?.report?.facts ?? {}).every(fact => spec.evidence_kinds.includes(fact.operation)) &&
      expectedChecker && same(spec.handoff_keys, [...new Set(activity.inputs.map(input => input.type))]), 'SCOPE');
    requireValue([...spec.capability_kinds, ...spec.evidence_kinds].every(k => Object.hasOwn(profile.registered_activity.capabilities, k)), 'CAPABILITY');
  }
  requireValue(same([...new Set([...shared,...Object.values(runtime.activities).flatMap(a => a.capability_kinds)])].sort(), runtime.host_tools.kinds), 'HOST_KINDS');
  return true;
}
