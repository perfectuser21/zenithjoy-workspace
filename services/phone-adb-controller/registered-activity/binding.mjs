import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {isDeepStrictEqual} from 'node:util';

export const isRecord=value=>value!==null && typeof value==='object' && !Array.isArray(value);
export const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
export function requireBinding(condition,reason) {
  if(!condition) throw new Error('registered_activity_'+reason);
}
export function safeEntry(entry) {
  return typeof entry==='string' && !path.isAbsolute(entry) && !entry.includes('\\') &&
    entry.split('/').every(part=>/^[a-zA-Z0-9_.-]+$/.test(part) && !['.','..'].includes(part));
}
export const actorFactKinds=Object.freeze(['run.identity','brain.task','run.progress','phone_lease','brain.device_lock']);
const bindingName='registered-activity-binding.json';
export function privateFile(file) {
  if (typeof file!=='string' || !path.isAbsolute(file) || fs.realpathSync(file)!==file) throw Error('BUSINESS_CREDENTIAL_PATH');
  const stat=fs.lstatSync(file);
  if (!stat.isFile() || stat.nlink!==1 || stat.uid!==process.getuid() || (stat.mode&0o077)) throw Error('BUSINESS_CREDENTIAL_MODE');
  return file;
}
function protectedBytes(file) {
  requireBinding(typeof file==='string' && path.isAbsolute(file) && fs.realpathSync(file)===file,'resource_path');
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try {
    const stat=fs.fstatSync(fd);
    requireBinding(stat.isFile() && stat.uid===process.getuid() && !(stat.mode&0o077) && stat.size<=4*1024*1024,'resource_permissions');
    return fs.readFileSync(fd);
  } finally { fs.closeSync(fd); }
}
function resolveResource(authority) {
  const bytes=protectedBytes(authority.file);
  requireBinding(digest(bytes)===authority.sha256,'resource_drift');
  const config=JSON.parse(bytes);
  requireBinding(config.machine_id===authority.machine_id && isRecord(config.bindings) &&
    Object.hasOwn(config.bindings,authority.binding_key),'resource_identity');
  const resource=config.bindings[authority.binding_key];
  requireBinding(isRecord(resource) && isRecord(resource.context) && Array.isArray(resource.allowed_workflows) &&
    resource.allowed_workflows.includes(authority.resource_scope),'resource_scope');
  return resource;
}
function bindingFile(cwd) {
  requireBinding(path.basename(cwd)==='bundle' && fs.realpathSync(cwd)===cwd,'bundle_path');
  const root=path.dirname(cwd),stat=fs.statSync(root);
  requireBinding(stat.uid===process.getuid() && !(stat.mode&0o022),'run_directory');
  return path.join(root,bindingName);
}
function publish(file,record) {
  const bytes=Buffer.from(JSON.stringify(record));
  const staging=file+'.'+randomUUID();
  const fd=fs.openSync(staging,'wx',0o600);
  try {
    try {fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);} finally {fs.closeSync(fd);}
    try {fs.linkSync(staging,file);} catch(e){if(e.code!=='EEXIST') throw e;}
  } finally {fs.rmSync(staging,{force:true});}
  const previous=protectedBytes(file);
  requireBinding(isDeepStrictEqual(JSON.parse(previous),record),'run_binding_conflict');
  return digest(previous);
}
function projectResource(fields,resource) {
  requireBinding(isRecord(fields) && Object.keys(fields).length>0,'identity_fields');
  const exposed={};
  for(const [name,candidates] of Object.entries(fields)) {
    requireBinding([name,...(Array.isArray(candidates)?candidates:[])].every(key=>
      typeof key==='string' && /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(key) &&
      !/password|credential|secret|token|api_key|private_key/i.test(key)) &&
      Array.isArray(candidates) && candidates.length>0,'identity_fields');
    const selected=candidates.find(key=>Object.hasOwn(resource.context,key) && resource.context[key]!=null);
    const value=resource.context[selected];
    requireBinding(selected && typeof value==='string' && value.trim() && value.length<=512 &&
      !path.isAbsolute(value),'identity_value');
    exposed[name]=value;
  }
  return exposed;
}
export function readResourceAssignment(cwd,binding,fields) {
  const resource=projectResource(fields,binding.resource);
  const ref=path.join('registered-evidence',binding.run_id,'identity.json');
  const bytes=protectedBytes(path.join(cwd,ref));
  requireBinding(isDeepStrictEqual(JSON.parse(bytes),resource),'resource_identity_drift');
  return {source:'registered_host_binding',machine_id:binding.machine_id,binding_key:binding.binding_key,
    registered_binding_sha256:binding.registered_binding_sha256,host_config_sha256:binding.host_config_sha256,
    resource_identity_ref:ref,resource_sha256:digest(bytes),resource};
}
function identityEvidence(cwd,runId,fields,resource) {
  if(fields===undefined)return {};
  const exposed=projectResource(fields,resource);
  const folder=path.join(cwd,'registered-evidence',runId);
  try {fs.mkdirSync(folder,{mode:0o700});} catch(error) {if(error.code!=='EEXIST')throw error;}
  const stat=fs.lstatSync(folder);
  requireBinding(stat.isDirectory() && fs.realpathSync(folder)===folder && stat.uid===process.getuid() && !(stat.mode&0o077),'identity_folder');
  const file=path.join(folder,'identity.json');
  publish(file,exposed);
  return {resource_identity_ref:path.relative(cwd,file)};
}
function evidenceRoot(cwd) {
  const root=path.join(cwd,'registered-evidence');
  try {fs.mkdirSync(root,{mode:0o700});} catch(error) {if(error.code!=='EEXIST')throw error;}
  const stat=fs.lstatSync(root);
  requireBinding(stat.isDirectory() && fs.realpathSync(root)===root && stat.uid===process.getuid() && !(stat.mode&0o077),'evidence_directory');
}

export function activityToolKinds(profile,key){
  const runtime=profile.skill_runtime;
  if(!Object.hasOwn(runtime.activities,key))return [];
  return profile.workflow_agent?.resource_provider?runtime.host_tools.kinds:runtime.activities[key].capability_kinds;
}

export function freezeBinding({profile,run,environment}) {
  const registration=profile.registered_activity,prefix=registration.binding_env_prefix;
  requireBinding(typeof prefix==='string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(prefix),'resource_environment');
  const input=run.input;
  requireBinding(path.basename(path.dirname(profile.cwd))===run.run_id && input.run_tag===run.run_id &&
    typeof run.task_id==='string' && typeof input.binding_key==='string' && isRecord(input.business),'run_identity');
  const authority={file:environment[prefix+'_HOST_CONFIG'],sha256:environment[prefix+'_HOST_CONFIG_SHA256'],
    machine_id:environment[prefix+'_MACHINE_ID'],binding_key:input.binding_key,resource_scope:registration.resource_scope};
  requireBinding(typeof authority.machine_id==='string' && authority.machine_id && typeof authority.resource_scope==='string' &&
    /^[a-f0-9]{64}$/.test(authority.sha256),'resource_authority');
  const resource=resolveResource(authority);
  evidenceRoot(profile.cwd);
  const shared=Boolean(profile.workflow_agent?.resource_provider);
  const registeredFacts=actorFactKinds.filter(kind=>Object.hasOwn(registration.capabilities,kind));
  const grants=Object.fromEntries(Object.entries(profile.skill_runtime.activities).map(([key,spec])=>[
    key,{tools:activityToolKinds(profile,key),
      actorFacts:shared?registeredFacts:spec.evidence_kinds.filter(kind=>actorFactKinds.includes(kind)),
      facts:spec.evidence_kinds}]));
  const modules=Object.fromEntries(Object.entries(registration.capabilities).map(([kind,entry])=>[
    kind,{entry,sha256:profile.files[entry]}]));
  const binding={task_id:run.task_id,run_id:run.run_id,workflow:run.contract.workflow,
    kernel_run:run,run_directory:path.dirname(profile.cwd),deadline_ms:run.deadline_ms,...(run.cleanup_deadline_ms===undefined?{}:{cleanup_deadline_ms:run.cleanup_deadline_ms}),
    ...(registration.link_policies ? {link_policies:registration.link_policies} : {}),
    ...(registration.record_stores ? {record_stores:registration.record_stores} : {}),business:input.business};
  const registered_binding_sha256=publish(bindingFile(profile.cwd),{authority,binding,grants,modules});
  return {registered_binding_sha256,...identityEvidence(profile.cwd,run.run_id,registration.resource_identity_fields,resource)};
}
export async function loadCapability({cwd,identity,activityKey,kind,context,role}) {
  const bytes=protectedBytes(bindingFile(cwd));
  requireBinding(digest(bytes)===context?.registered_binding_sha256,'run_binding_drift');
  const {authority,binding,grants,modules}=JSON.parse(bytes);
  requireBinding(identity?.task_id===binding.task_id && identity.run_id===binding.run_id &&
    path.basename(path.dirname(cwd))===binding.run_id,'request_identity');
  const factRead=role==='facts'||role==='actorFacts';
  const originatingActivity=factRead?identity.activity:identity.activity_key;
  requireBinding(originatingActivity===activityKey,'activity_identity');
  requireBinding(Object.hasOwn(grants,activityKey) && grants[activityKey][role].includes(kind) &&
    Object.hasOwn(modules,kind),'capability_grant');
  const {entry,sha256}=modules[kind],file=path.resolve(cwd,entry);
  requireBinding(safeEntry(entry) && file.startsWith(cwd+path.sep) && fs.realpathSync(file)===file &&
    digest(fs.readFileSync(file))===sha256,'capability_source_drift');
  const resource=resolveResource(authority);
  const provider=await import(pathToFileURL(file));
  const handler=factRead?provider.readFact:provider.invokeCapability;
  requireBinding(typeof handler==='function','capability_handler');
  return {handler,binding:{...binding,resource,registered_binding_sha256:digest(bytes),host_config_sha256:authority.sha256,binding_key:authority.binding_key,resource_scope:authority.resource_scope,machine_id:authority.machine_id}};
}
