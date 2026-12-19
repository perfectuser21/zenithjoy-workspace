import {hostOperation} from './device-epoch-fence-transport.mjs';
import {admissionFailure,epochErrorCode,projectEpochDiagnostic} from './epoch-admission-diagnostic.mjs';
import {join,dirname,resolve,basename} from 'node:path';import {userInfo} from 'node:os';import {randomUUID} from 'node:crypto';import {lstatSync,realpathSync,readdirSync,mkdirSync,openSync,fstatSync,readFileSync,writeSync,closeSync,constants,fsyncSync} from 'node:fs';import {bytes,recordBytes,digest,canonical,writeAll} from './device-epoch-fence-reference.mjs';const need=(v,c)=>{if(!v)throw Object.assign(Error(c),{code:c});};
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

export function verifyRegisteredPreflightGuard(fd,activeLock){
 const path=activeLock.replace(/\.lock$/,'.guard'),named=lstatSync(path),observed=fstatSync(fd);
 need(realpathSync(path)===path&&named.isFile()&&named.uid===process.getuid()&&named.nlink===1
  &&(named.mode&0o777)===0o600&&named.dev===observed.dev&&named.ino===observed.ino,'EPOCH_LOCAL_HANDOFF');
}

export async function recoverRegisteredPreflightRoute({runDirectory,scope,deadlineMs,emptyInventory,readAuthority}){
 need(emptyInventory?.operation==='inventory'&&emptyInventory.scope?.endpoint===scope.endpoint
  &&emptyInventory.wire_complete===true&&emptyInventory.response===''&&emptyInventory.raw_sha256===digest('OKAY0000'),
  'EPOCH_LIVE_ROUTES');
 const checkOperationTime=()=>need(Number.isSafeInteger(deadlineMs)&&Date.now()+1000<deadlineMs,'EPOCH_ADMISSION_DEADLINE');
 const authority=async()=>{
  checkOperationTime();
  const lease_until=await readAuthority();
  need(Date.parse(lease_until)>Date.now()+1000,'EPOCH_ADMISSION_DEADLINE');
  checkOperationTime();
  return {scope,authorized_action:'connect',lease_until};
 };
 await authority();
 const directory=join(privateDirectory(runDirectory),'registered-preflight-adb-recovery');
 try{mkdirSync(directory,{mode:0o700});}catch(error){if(error.code==='EEXIST')need(false,'EPOCH_LIVE_ROUTES');throw error;}
 const rootFd=openSync(runDirectory,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);
 try{fsyncSync(rootFd);}finally{closeSync(rootFd);}
 const result=await hostOperation({operation:'connect',scope,directory,readAuthority:authority,checkOperationTime});
 need(result.wire_complete&&result.action_confirmed,result.write_attempted?'EPOCH_PREFLIGHT_RECOVERY_FAILED':'EPOCH_LIVE_ROUTES');
}


export function registeredPreflightEnvironment(env){
 if(env.ZJ_REGISTERED_PREFLIGHT_FD===undefined)return undefined;
 const fd=Number(env.ZJ_REGISTERED_PREFLIGHT_FD),deadlineMs=Number(env.ZJ_REGISTERED_PREFLIGHT_DEADLINE_MS),now=Date.now();
 need(Number.isSafeInteger(fd)&&fd>=3&&Number.isSafeInteger(deadlineMs)&&deadlineMs>now&&deadlineMs<=now+45000,
  'EPOCH_ADMISSION_SCOPE');
 return {fd,readBudget:{deadlineMs}};
}

export function preserveVerifierDiagnostic(runDir,frozen,error,{identity,phone,digest,same}){
 const descriptors=[];
 try{
  const privateDirectory=path=>{
   need(resolve(path)===path&&realpathSync(path)===path,'EPOCH_DIAGNOSTIC_PATH');
   for(let p=path;;p=dirname(p)){need(!lstatSync(p).isSymbolicLink(),'EPOCH_DIAGNOSTIC_PATH');if(dirname(p)===p)break;}
   const fd=openSync(path,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);descriptors.push(fd);
   const s=fstatSync(fd),actual=lstatSync(path);need(s.isDirectory()&&s.uid===process.getuid()&&(s.mode&0o777)===0o700&&s.dev===actual.dev&&s.ino===actual.ino,'EPOCH_DIAGNOSTIC_DIRECTORY');return fd;
  };
  let directoryFd=privateDirectory(runDir);
  const path=join(runDir,'run-definition.json'),fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);descriptors.push(fd);
  const s=fstatSync(fd);need(s.isFile()&&s.uid===process.getuid()&&s.nlink===1&&(s.mode&0o777)===0o600&&s.size<=4*1024*1024,'EPOCH_DIAGNOSTIC_FROZEN');
  const value=JSON.parse(readFileSync(fd,'utf8')),after=fstatSync(fd),named=lstatSync(path),{snapshot_sha256,...body}=value,p=identity(value),source=value.deployment?.source_commit;
  const foundation=p===value.foundation_worker&&p?.protocol==='commander-foundation-v1'&&basename(runDir)===p.run_id;
  need(s.dev===named.dev&&s.ino===named.ino&&s.size===after.size&&s.mtimeMs===after.mtimeMs&&s.ctimeMs===after.ctimeMs
   &&same(value,frozen)&&digest(body)===snapshot_sha256&&/^[a-f0-9]{64}$/.test(snapshot_sha256||'')&&uuid.test(p?.run_id||'')&&uuid.test(p?.task_id||'')
   &&(foundation||['workflow-domain/v1','codex-exec-v1'].includes(p.protocol))&&/^[a-f0-9]{40}$/.test(source||'')&&phone(value)?.source_commit===source,'EPOCH_DIAGNOSTIC_BINDING');
  const proof={protocol:'epoch-verifier-diagnostic/v1',producer:'node',attempt_id:randomUUID(),observed_at:new Date().toISOString(),pid:process.pid,
   run_id:p.run_id,task_id:p.task_id,source_commit:source,snapshot_sha256,finite_error_code:epochErrorCode(error)??null,
   epoch_diagnostic:projectEpochDiagnostic(error)??projectEpochDiagnostic(admissionFailure(error,'unknown'))};
  const raw=Buffer.from(JSON.stringify(proof)+'\n');need(raw.length<=4096,'EPOCH_DIAGNOSTIC_LIMIT');
  let directory=runDir;
  for(const name of ['epoch-fence-admission','diagnostics']){const next=join(directory,name);try{mkdirSync(next,{mode:0o700});fsyncSync(directoryFd);}catch(e){if(e.code!=='EEXIST')throw e;}directoryFd=privateDirectory(next);directory=next;}
  const names=readdirSync(directory);need(names.every(n=>/^(?:[0-2][0-9]|3[01])\.json$/.test(n)),'EPOCH_DIAGNOSTIC_QUOTA');
  for(let slot=0;slot<32;slot++){
   let out;try{out=openSync(join(directory,String(slot).padStart(2,'0')+'.json'),constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);}catch(e){if(e.code==='EEXIST')continue;throw e;}descriptors.push(out);
   const info=fstatSync(out);need(info.isFile()&&info.nlink===1&&info.uid===process.getuid()&&(info.mode&0o777)===0o600,'EPOCH_DIAGNOSTIC_FILE');
   let offset=0;while(offset<raw.length){const count=writeSync(out,raw,offset,raw.length-offset);need(count>0,'EPOCH_DIAGNOSTIC_WRITE');offset+=count;}
   fsyncSync(out);fsyncSync(directoryFd);break;
  }
 }catch{}
 finally{for(const fd of descriptors.reverse())try{closeSync(fd);}catch{}}
}
