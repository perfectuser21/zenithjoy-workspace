import {join,dirname,resolve} from 'node:path';import {userInfo} from 'node:os';import {lstatSync,realpathSync,readdirSync,mkdirSync,openSync,closeSync,constants,fsyncSync} from 'node:fs';import {bytes,recordBytes,digest,canonical,writeAll} from './device-epoch-fence-reference.mjs';const need=(v,c)=>{if(!v)throw Object.assign(Error(c),{code:c});};
export function privateDirectory(path,empty=false){const s=lstatSync(path);need(s.isDirectory()&&!s.isSymbolicLink()&&realpathSync(path)===path&&s.uid===process.getuid()&&(s.mode&0o777)===0o700&&(!empty||!readdirSync(path).length),'FENCE_PRIVATE_DIRECTORY');return path;}
export function save(path,value){const raw=Buffer.isBuffer(value)?value:Buffer.from(canonical(value)+'\n'),fd=openSync(path,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);try{writeAll(fd,raw);fsyncSync(fd);}finally{closeSync(fd);}const d=openSync(dirname(path),constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);try{fsyncSync(d);}finally{closeSync(d);}need(digest(bytes(path))===digest(raw),'FENCE_DURABLE_READBACK');return digest(raw);}
export function ensureRecordRoot(path){const base=join(userInfo().homedir,'.local/share/zenithjoy');need(dirname(dirname(path))===base,'FENCE_RECORD_ROOT');for(const child of [dirname(path),path]){try{mkdirSync(child,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}privateDirectory(child);const fd=openSync(dirname(child),constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);try{fsyncSync(fd);}finally{closeSync(fd);}}}

export const registeredHostBinding='registered-activity-binding.json';
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
export function readRegisteredHostProof({root,manifest,manifestBytes,identity,spec,files,onRegisteredBrainFile}){
 const {task_id,run_id,company,machine_id}=identity;
 const {profile,run}=manifest,registration=profile.registered_activity;
 need(registration&&files?.['manifest.json']===digest(manifestBytes),'EPOCH_FOUNDATION_HOST');
 const bindingBytes=recordBytes(join(root,registeredHostBinding)),bindingSha=digest(bindingBytes);
 need(files?.[registeredHostBinding]===bindingSha,'EPOCH_FOUNDATION_HOST');
 const {authority,binding}=JSON.parse(bindingBytes);
 need(typeof registration.resource_scope==='string'&&registration.resource_scope.length>0
  &&authority?.machine_id===machine_id&&authority.resource_scope===registration.resource_scope
  &&typeof authority.file==='string'&&resolve(authority.file)===authority.file
  &&typeof authority.binding_key==='string'&&authority.binding_key.length>0&&authority.binding_key===run.input.binding_key
  &&binding?.task_id===task_id&&binding.run_id===run_id&&binding.run_directory===root
  &&binding.workflow===run.contract?.workflow&&canonical(binding.kernel_run)===canonical(run)
  &&canonical(binding.business)===canonical(run.input.business),'EPOCH_FOUNDATION_HOST');
 const configMode=()=>lstatSync(authority.file).mode&0o077;
 need(configMode()===0,'EPOCH_FOUNDATION_HOST');
 const configBytes=bytes(authority.file);
 need(configMode()===0&&digest(configBytes)===authority.sha256,'EPOCH_FOUNDATION_HOST');
 const config=JSON.parse(configBytes);
 const resource=Object.hasOwn(config.bindings??{},authority.binding_key)?config.bindings[authority.binding_key]:null;
 const context=resource?.context,epoch=spec.policy_binding?.epoch_fence;
 need(config.machine_id===machine_id&&Array.isArray(resource?.allowed_workflows)
  &&resource.allowed_workflows.includes(authority.resource_scope)
  &&context?.transport==='local'&&context.company_id===company?.company_id&&context.tenant_id===company?.tenant_id
  &&context.profile===spec.profile&&context.serial===spec.serial&&context.account===spec.expected_account
  &&context.adb_host_config===spec.policy_binding?.policy_path
  &&context.adb_host_config_sha256===spec.policy_binding?.policy_sha256
  &&uuid.test(epoch?.epoch_id??'')&&/^[a-f0-9]{64}$/.test(epoch.sha256??'')
  &&context.adb_epoch?.epoch_id===epoch.epoch_id
  &&context.adb_epoch?.record_sha256===epoch.sha256,'EPOCH_FOUNDATION_HOST');
 onRegisteredBrainFile?.(context.credentials?.brain);
 return {task_id,run_id,local_owner:'registered-'+run_id,binding_sha256:bindingSha};
}
