import {join,dirname,resolve,basename} from 'node:path';
import {lstatSync,realpathSync,mkdirSync,readdirSync,openSync,fstatSync,readFileSync,writeSync,fsyncSync,closeSync,constants} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {digest,canonical} from './runtime-definition.mjs';
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,
  need=(value,code)=>{if(!value)throw Object.assign(Error(code),{code});},same=(a,b)=>canonical(a)===canonical(b);
const stages=new Set(['scope','frozen','record','policy','initial_business','source','initial_old_daemon','initial_new_daemon','initial_daemon_pair','evidence_root','new_inventory','old_inventory','route_inventory_pair','registered_preflight_recovery','hardware_serial','fresh_business','business_drift','final_old_daemon','final_new_daemon','final_daemon_pair','final_record_policy','final_facts','unknown']);
const endpoints=new Set(['task','definition','reconciliation','device_locks','pending_action','release','cloud_101_admission','daemon_binding','none']);
const phases=new Set(['request','response','body','json','none']);
const failures=new Set(['timeout','socket','http_status','content_type','body_limit','invalid_json','native_or_fs','coded_guard','unknown']);
const transportCodes=new Set(['UND_ERR_SOCKET','UND_ERR_CONNECT_TIMEOUT','UND_ERR_HEADERS_TIMEOUT','UND_ERR_BODY_TIMEOUT','ECONNRESET','ECONNREFUSED','EHOSTUNREACH','ENETUNREACH','ETIMEDOUT','ENOTFOUND','ENOENT','EACCES','EIO']);
const keys=['protocol','stage','endpoint','read_phase','failure','http_status','transport_code'];
export function ownDiagnosticValue(value,key){
 try{return value&&(typeof value==='object'||typeof value==='function')?Object.getOwnPropertyDescriptor(value,key)?.value:undefined;}catch{return undefined;}
}
export function epochErrorCode(error){const code=ownDiagnosticValue(error,'code');return typeof code==='string'&&/^[A-Z][A-Z0-9_]{0,95}$/.test(code)?code:undefined;}
export function projectEpochDiagnostic(error){
 const value=ownDiagnosticValue(error,'epoch_diagnostic');if(!value||typeof value!=='object')return undefined;
 try{if(Object.getOwnPropertyNames(value).length!==keys.length||Object.getOwnPropertySymbols(value).length)return undefined;}catch{return undefined;}
 const d=Object.fromEntries(keys.map(key=>[key,ownDiagnosticValue(value,key)]));
 if(d.protocol!=='epoch-admission-diagnostic/v1'||!stages.has(d.stage)||!endpoints.has(d.endpoint)||!phases.has(d.read_phase)||!failures.has(d.failure)||!(d.http_status===null||Number.isInteger(d.http_status)&&d.http_status>=100&&d.http_status<=599)||!(d.transport_code===null||transportCodes.has(d.transport_code)))return undefined;
 return d;
}
export function epochDiagnosticFields(error){const value=projectEpochDiagnostic(error);return value?{epoch_diagnostic:value}:{};}
function transportCode(error){const direct=ownDiagnosticValue(error,'code'),cause=ownDiagnosticValue(ownDiagnosticValue(error,'cause'),'code');return transportCodes.has(direct)?direct:transportCodes.has(cause)?cause:null;}
function failureError(error,diagnostic){const code=epochErrorCode(error);return Object.assign(Error(code??'EPOCH_READ_FAILED'),code?{code,epoch_diagnostic:diagnostic}:{epoch_diagnostic:diagnostic});}
export function brainReadFailure(error,{endpoint,read_phase,http_status,signal,failure}){
 const code=transportCode(error),reason=failure??(signal.aborted?'timeout':code?'socket':'unknown');
 return failureError(error,{protocol:'epoch-admission-diagnostic/v1',stage:'unknown',endpoint,read_phase,failure:reason,http_status,transport_code:code});
}
export function daemonBindingFailure(failure,read_phase='response'){
 return failureError({code:'YUESHENG_MIGRATION_DAEMON_IDENTITY'},{protocol:'epoch-admission-diagnostic/v1',
  stage:'unknown',endpoint:'daemon_binding',read_phase,failure,http_status:null,transport_code:null});
}
export function admissionFailure(error,stage){
 const previous=projectEpochDiagnostic(error),code=transportCode(error);
 const diagnostic=previous?{...previous,stage}:{protocol:'epoch-admission-diagnostic/v1',stage,endpoint:'none',read_phase:'none',failure:code?'native_or_fs':epochErrorCode(error)?.startsWith('EPOCH_')?'coded_guard':'unknown',http_status:null,transport_code:code};
 return failureError(error,diagnostic);
}

export function preserveVerifierDiagnostic(runDir,frozen,error,{identity,phone}){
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
