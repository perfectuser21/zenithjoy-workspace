// Offline packaging only. Generate immutable profile bytes before pinning their Git commit.
import {readFileSync, writeFileSync, mkdirSync, realpathSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {parse} from 'yaml';
import {workflowSources} from './foundation-host-bindings.mjs';
import {generateAcceptance} from '../../services/phone-adb-controller/leadgen-foundation/contract-acceptance.mjs';
import {createRegisteredProfile, isNativeSkillRegistration, registeredProfilePath, registeredWorkflowResources, sharedWorkflowFacts, sharedWorkflowTools, workflowResultVerifier, verifyRegisteredProfile} from '../../services/phone-adb-controller/registered-activity/profile-definition.mjs';

const controller = 'services/phone-adb-controller/';
const prefix = controller + 'registered-activity/';
const src = file => {
  if (typeof file !== 'string' || !/^[a-zA-Z0-9_./-]+$/.test(file) || file.split('/').some(part => !part || part === '.' || part === '..'))
    throw Error('REGISTERED_SOURCE_PATH');
  return file;
};

export async function localDependencies(root, entry) {
  const graph = await build({entryPoints: [src(entry)], absWorkingDir: root, format: 'esm', write: false,
    logLevel: 'silent', metafile: true, bundle: true, platform: 'node', packages: 'external'});
  for (const [file, metadata] of Object.entries(graph.metafile.inputs)) {
    for (const dependency of metadata.imports) {
      if (dependency.external && dependency.path.startsWith('.')) {
        throw Error('REGISTERED_DEPENDENCY_MISSING: ' + file + ' -> ' + dependency.path);
      }
    }
  }
  return Object.keys(graph.metafile.inputs).map(src);
}

export async function freezeRegisteredProfiles({root, workflows, outputRoot = root}) {
  root = realpathSync(root);
  const {read, pins} = workflowSources(root, file => readFileSync(path.join(root, src(file))));
  const defaults = JSON.parse(read('.skills-source.json'));
  const documents = Object.create(null);
  function load(key) {
    if (Object.hasOwn(documents, key)) return;
    if (!/^[a-z][a-z0-9_]+$/.test(key)) throw Error('REGISTERED_WORKFLOW_KEY');
    const document = parse(read('product-map/contracts/' + key + '.yaml').toString());
    documents[key] = document;
    for (const slot of document.activities) if (slot.ref) load(slot.ref.split('.')[0]);
  }
  workflows.forEach(load);
  let catalog, runtimeFiles;
  const providers = new Map();
  const outputs = [];
  for (const workflow of workflows) {
    const document = documents[workflow], registration = document.implementation.foundation_registration;
    if (pins[workflow] && document.contract_key !== workflow) throw Error('SKILL_WORKFLOW');
    const lock = {...defaults, revision:pins[workflow] ?? defaults.revision};
    const file = registeredProfilePath(workflow);
    if (isNativeSkillRegistration(registration)) {
      const profile = createRegisteredProfile({documents, workflow, lock, read});
      verifyRegisteredProfile(profile, {documents, workflow});
      outputs.push({file, bytes:JSON.stringify(profile, null, 2) + '\n'});
      continue;
    }
    catalog ??= JSON.parse(read(prefix + 'capability-catalog.json'));
    runtimeFiles ??= [...new Set((await Promise.all(['adapter.mjs', 'invoke.mjs', 'facts.mjs']
      .map(name => localDependencies(root, prefix + name)))).flat().concat(prefix + 'tools.txt'))];
    const capabilities = Object.create(null);
    const extra = [];
    if (Object.values(registration.activities).some(activity=>activity.native_adb_observe===true||activity.native_adb_control===true))
      extra.push(prefix+'native-adb.mjs');
    if (registration.workflow_agent?.resource_provider===registeredWorkflowResources)
      extra.push(registeredWorkflowResources);
    const verifier=workflowResultVerifier(registration.workflow_agent);
    if(verifier) extra.push(verifier);
    const assets = [...new Set([...runtimeFiles,...(await Promise.all(extra.map(entry=>localDependencies(root,entry)))).flat()])];
    for (const slot of document.activities) {
      const key = slot.key ?? slot.ref.split('.')[1];
      const {document: activity} = generateAcceptance({documents, workflow, activity: key});
      const config = registration.activities[key];
      for (const [role, kinds] of [['tools', new Set([...activity.required_host_tools, ...sharedWorkflowTools(registration)])], ['facts', new Set([...config.evidence_kinds, ...sharedWorkflowFacts(registration)])]]) {
        for (const kind of kinds) {
          const matched = catalog.providers.filter(provider => provider[role].includes(kind));
          if (matched.length !== 1) throw Error('REGISTERED_CAPABILITY_MISSING_' + role + '_' + kind);
          const provider = matched[0];
          if (!providers.has(provider.entry)) {
            const files = [...await localDependencies(root, provider.entry), ...provider.assets];
            providers.set(provider.entry, {entry: provider.entry, files});
          }
          capabilities[kind] = {...providers.get(provider.entry), usage: catalog.fact_usage?.[kind]};
        }
      }
    }
    const profile = createRegisteredProfile({documents, workflow, capabilities, runtimeFiles:assets, lock, read});
    verifyRegisteredProfile(profile, {documents, workflow});
    outputs.push({file, bytes: JSON.stringify(profile, null, 2) + '\n'});
  }
  for (const {file, bytes} of outputs) {
    mkdirSync(path.join(outputRoot, path.dirname(file)), {recursive: true});
    writeFileSync(path.join(outputRoot, file), bytes);
  }
  return outputs.map(output => output.file);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const workflows = process.argv.slice(2);
  if (!workflows.length) throw Error('usage: freeze-registered-profiles.mjs <workflow> [...]');
  const root = fileURLToPath(new URL('../../', import.meta.url));
  for (const file of await freezeRegisteredProfiles({root, workflows})) console.log(file);
}
