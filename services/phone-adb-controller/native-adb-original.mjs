import fs from 'node:fs';
import path from 'node:path';
import {homedir,tmpdir} from 'node:os';
import {randomUUID,createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify,isDeepStrictEqual} from 'node:util';
import {inspectLease} from './registered-phone-lease.mjs';
import {privateDirectory,readLocalFile,durableFile} from './registered-phone-evidence.mjs';
import {exact,need,uuid} from './registered-activity/business-scope.mjs';
const exec=promisify(execFile);
const hash=b=>createHash('sha256').update(b).digest('hex');
const png=Buffer.from('89504e470d0a1a0a','hex');
export function adbOriginalScope(ctx,principal) {
  need(uuid.test(principal.task_id)&&uuid.test(principal.run_id)&&uuid.test(principal.tenant_id)&&ctx.tenant_id===principal.tenant_id &&
    typeof principal.machine_id==='string' && principal.machine_id && typeof ctx.serial==='string' && ctx.serial.length &&
    typeof ctx.adb_serial==='string' && /^[a-zA-Z0-9._:-]{1,160}$/.test(ctx.adb_serial),'ADB_IDENTITY');
  const config=readLocalFile(ctx.adb_host_config,65536);
  need(hash(config)===ctx.adb_host_config_sha256,'ADB_CONFIG_CHANGED');
  const value=JSON.parse(config),match=/^tcp:127\.0\.0\.1:([1-9]\d{0,4})$/.exec(value.endpoint);
  need(value.transport==='tcp' && match && Number(match[1])<=65535,'ADB_LOCAL_PORT');
  return {...principal,device:ctx.serial,serial:ctx.adb_serial,port:Number(match[1]),config_sha256:ctx.adb_host_config_sha256};
}
function dirFor(scope,root,create){
  const base=privateDirectory(root??path.join(homedir(),'.local/share/zenithjoy/native-adb-originals'),create);
  return privateDirectory(path.join(privateDirectory(path.join(base,scope.task_id),create),scope.run_id),create);
}
function validate(bytes,format){
  need(Buffer.isBuffer(bytes)&&bytes.length>0&&bytes.length<=32*1024*1024,'ADB_BYTES');
  if(format==='png')need(bytes.length>40&&bytes.subarray(0,8).equals(png)&&bytes.toString('ascii',12,16)==='IHDR'&&
    bytes.toString('ascii',bytes.length-8,bytes.length-4)==='IEND','ADB_PNG');
  else {
    const xml=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
    need(/^\s*(?:<\?xml[^?]*\?>\s*)?<hierarchy\b/.test(xml)&&/<\/hierarchy>\s*$/.test(xml)&&!/<!(?:ENTITY|DOCTYPE)/i.test(xml),'ADB_TREE');
  }
}
async function capture(scope,format,deadline,execAdb,ref){
  const run=async args=>{
    const budget=deadline-Date.now();need(budget>0,'ADB_DEADLINE');
    const {stdout}=await execAdb('/opt/homebrew/bin/adb',['-P',String(scope.port),'-s',scope.serial,...args],{
      encoding:'buffer',maxBuffer:32*1024*1024,timeout:Math.min(20000,budget),killSignal:'SIGKILL'});
    return stdout;
  };
  if(format==='png')return run(['exec-out','screencap','-p']);
  const file='/sdcard/native-window-'+ref+'.xml';
  const ack=await run(['shell','-T','uiautomator','dump',file]);
  need(['UI hierchary dumped to: '+file,'UI hierarchy dumped to: '+file].includes(ack.toString().trim()),'ADB_TREE_UNAVAILABLE');
  try{return await run(['shell','-T','cat',file]);}
  finally{await run(['shell','-T','rm','-f',file]);}
}
async function deviceLease(ctx,principal,deadline,execLock){
  need(hash(readLocalFile(ctx.phone_controller,32*1024*1024))===ctx.phone_controller_sha256 &&
    hash(readLocalFile(ctx.phone_registry,1024*1024))===ctx.phone_registry_sha256 &&
    hash(readLocalFile(ctx.python,32*1024*1024))===ctx.python_sha256,'ADB_LOCK_SOURCE');
  const binding={...principal,resource:{context:ctx},deadline_ms:deadline,cleanup_deadline_ms:deadline};
  const env={HOME:homedir(),PATH:'/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin',LANG:'en_US.UTF-8',
    DOUYIN_PHONE_REGISTRY:ctx.phone_registry,DOUYIN_PYTHON_BIN:ctx.python,ZJ_ADB_HOST_CONFIG:ctx.adb_host_config};
  return inspectLease(binding,{context:ctx,call:async()=>{
    const {stdout}=await execLock(ctx.phone_controller,['--profile',ctx.profile,'lock-status'],{
      env,encoding:'utf8',timeout:Math.min(5000,Math.max(1,deadline-Date.now())),maxBuffer:16384});
    return stdout.trim();
  }});
}
function leaseScope(row,principal){
  need(row.central_owner===principal.task_id && /^\d+$/.test(String(row.central_version??'')) &&
    Date.parse(row.expires_at)>Date.now()+1000 && [principal.run_id,'native-'+principal.run_id,'registered-'+principal.run_id].includes(row.local_owner) &&
    row.local.startsWith('lock=held owner='+row.local_owner+' '),'ADB_DEVICE_LEASE');
  return {generation:String(row.central_version),owner:row.local_owner};
}
export async function readAdbOriginalLease(ctx,principal,deadline,{execLock=exec,readLease=deviceLease}={}) {
  return leaseScope(await readLease(ctx,principal,deadline,execLock),principal);
}
export async function captureAdbOriginal(ctx,principal,input,{revalidate,deadline,root,execAdb=exec,execLock=exec,readLease=deviceLease}){
  exact(input,['format']);need(['xml','png'].includes(input.format)&&Number.isSafeInteger(deadline)&&Date.now()<deadline,'ADB_INPUT');
  await revalidate();const scope=adbOriginalScope(ctx,principal),ref=randomUUID(),dir=dirFor(scope,root,true);
  const lease=await readAdbOriginalLease(ctx,principal,deadline,{execLock,readLease});
  const started_at_ms=Date.now(),started_monotonic_ns=process.hrtime.bigint().toString();
  const bytes=await capture(scope,input.format,deadline,execAdb,ref);
  need(isDeepStrictEqual(lease,await readAdbOriginalLease(ctx,principal,deadline,{execLock,readLease})),'ADB_LEASE_CHANGED');
  await revalidate();need(Date.now()<=deadline,'ADB_DEADLINE');validate(bytes,input.format);
  const row={scope,lease,started_at_ms,started_monotonic_ns,reference:ref,format:input.format,sha256:hash(bytes),captured_at_ms:Date.now()};
  durableFile(path.join(dir,ref+'.original'),bytes);
  durableFile(path.join(dir,ref+'.json'),Buffer.from(JSON.stringify(row)));
  const copy=path.join(fs.mkdtempSync(path.join(fs.realpathSync(tmpdir()),'adb-original-')),ref+'.'+input.format);
  durableFile(copy,bytes);
  const {scope:_,lease:__,started_monotonic_ns:___,...receipt}=row;
  return {...receipt,path:copy};
}
export function readAdbOriginal(ctx,principal,ref,format,{root,minimumTime=0}={}) {
  need(typeof ref==='string'&&uuid.test(ref),'ADB_REFERENCE');
  const scope=adbOriginalScope(ctx,principal),dir=dirFor(scope,root,false);
  const row=JSON.parse(readLocalFile(path.join(dir,ref+'.json'),16384));
  need(isDeepStrictEqual(row.scope,scope)&&row.reference===ref&&row.format===format&&Number.isSafeInteger(row.captured_at_ms)&&
    Number.isSafeInteger(row.started_at_ms)&&row.started_at_ms>=minimumTime&&row.captured_at_ms>=row.started_at_ms&&row.captured_at_ms<=Date.now(),'ADB_ORIGINAL_SCOPE');
  const bytes=readLocalFile(path.join(dir,ref+'.original'),32*1024*1024);
  need(hash(bytes)===row.sha256,'ADB_ORIGINAL_CHANGED');validate(bytes,format);
  return {...row,bytes};
}
