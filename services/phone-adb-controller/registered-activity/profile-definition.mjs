// Compile the registered contract into the immutable document consumed by Foundation.
import {createHash} from 'node:crypto';
import {parse} from 'yaml';
import {resolveActivity} from '../leadgen-foundation/contract-acceptance.mjs';

const prefix = 'services/phone-adb-controller/registered-activity/';
export const registeredProfilePath = workflow => prefix + 'profiles/' + workflow + '.json';
const canonical = value => JSON.stringify(value, (_, v) => v && typeof v === 'object' && !Array.isArray(v)
  ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v);
const requireValue = (value, reason) => { if (!value) throw Error('REGISTERED_PROFILE_' + reason); };
const same = (a, b) => canonical(a) === canonical(b);
const list = value => Array.isArray(value) && value.every(s => typeof s === 'string' && s.length) && new Set(value).size === value.length;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

export function sharedWorkflowTools() { return []; }

export function sharedWorkflowFacts() { return []; }

function resolveSlot(documents, workflow, slot) {
  const key = slot.key ?? slot.ref?.split('.')[1];
  const {item: source} = resolveActivity(documents, workflow, key);
  const methods = source.implementation_bindings.filter(binding => !binding.purpose);
  requireValue(methods.length === 1 && methods[0].kind === 'skill', 'ACTIVITY_SKILL');
  return {source, key, skill: methods[0].path};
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
  requireValue(provider === undefined, 'WORKFLOW_AGENT_RESOURCES');
  const verifier=workflowResultVerifier(workflowAgent);
  requireValue(provider !== undefined || verifier === undefined, 'NATIVE_SKILL_VERIFIER');
  return {paths: [skill, ...support, ...(verifier ? [verifier] : [])]};
}

export function isNativeSkillRegistration(registration) {
  const agent = registration.workflow_agent;
  return Boolean(agent && agent.resource_provider === undefined
    && agent.result_verifier === undefined);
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
  requireValue(isNativeSkillRegistration(registration), 'NATIVE_SKILL_REQUIRED');
  {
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
}

export function verifyRegisteredProfile(document, {documents, workflow}) {
  const {contract, profile} = document, source = documents[workflow];
  const registration = source.implementation.foundation_registration;
  const workflowMethod = workflowAgentFiles(registration.workflow_agent);
  requireValue(isNativeSkillRegistration(registration), 'NATIVE_SKILL_REQUIRED');
  {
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
}
