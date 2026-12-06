import fs from 'node:fs';
import path from 'node:path';
import {homedir} from 'node:os';
import {createHash} from 'node:crypto';
import {acquireOwnerLock} from './commander-owner-lock.mjs';

export const digest = bytes => createHash('sha256').update(bytes).digest('hex');
export function need(condition, code) {
  if (!condition) throw Error('REGISTERED_PHONE_' + code);
}
export function name(value) {
  need(typeof value === 'string' && /^[a-zA-Z0-9][A-Za-z0-9_-]{0,99}$/.test(value), 'NAME');
  return value;
}
function identity(binding) {
  const {task_id,run_id} = binding;
  const {profile,serial} = binding.resource.context;
  name(task_id); name(run_id); name(profile);
  need(typeof serial === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,199}$/.test(serial),'SERIAL');
  return {task_id,run_id,profile,serial};
}
export function privateDirectory(directory, create = false) {
  if (create) fs.mkdirSync(directory, {recursive:true,mode:0o700});
  const stat = fs.lstatSync(directory);
  need(fs.realpathSync(directory) === directory && stat.isDirectory() && stat.uid === process.getuid() &&
    (stat.mode & 0o077) === 0, 'DIRECTORY');
  return directory;
}
export function runRoot(binding) {
  const id = identity(binding);
  const root = privateDirectory(path.join(homedir(),'.local/share/zenithjoy/registered-phone-evidence'),true);
  return privateDirectory(path.join(root,id.run_id),true);
}
function directory(binding, activityKey) {
  return privateDirectory(path.join(runRoot(binding),name(activityKey)),true);
}
export function readLocalFile(file,maxBytes) {
  need(fs.realpathSync(file) === file, 'ARTIFACT_PATH');
  const fd = fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try {
    const stat=fs.fstatSync(fd);
    need(stat.isFile() && stat.uid === process.getuid() && stat.nlink === 1 && stat.size > 0 &&
      stat.size <= maxBytes && (stat.mode & 0o022) === 0, 'ARTIFACT_FILE');
    const bytes = fs.readFileSync(fd);
    need(bytes.length === stat.size && fs.fstatSync(fd).mtimeMs === stat.mtimeMs, 'ARTIFACT_DRIFT');
    return bytes;
  } finally { fs.closeSync(fd); }
}
export function durableFile(file, bytes) {
  const fd=fs.openSync(file,'wx',0o600);
  try {fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);} finally {fs.closeSync(fd);}
  const parent=fs.openSync(path.dirname(file),'r');
  try {fs.fsyncSync(parent);} finally {fs.closeSync(parent);}
}
const limits = {xml:8*1024**2,png:24*1024**2,wav:32*1024**2};
function validBytes(bytes,format) {
  need(Object.hasOwn(limits,format) && Buffer.isBuffer(bytes) && bytes.length <= limits[format],'ARTIFACT_FORMAT');
  if(format==='png') need(bytes.length>40 && bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')) &&
    bytes.toString('ascii',12,16)==='IHDR' && bytes.toString('ascii',bytes.length-8,bytes.length-4)==='IEND','PNG');
  if(format==='wav') need(bytes.length>44 && bytes.toString('ascii',0,4)==='RIFF' && bytes.toString('ascii',8,12)==='WAVE','WAV');
  if(format==='xml') {
    const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
    need(/^\s*(?:<\?xml[^?]*\?>\s*)?<hierarchy\b/.test(text) && /<\/hierarchy>\s*$/.test(text) && !/<!DOCTYPE|<!ENTITY/.test(text),'XML');
  }
}
function publish(file,bytes) {
  try {durableFile(file,bytes);}
  catch(error){if(error.code!=='EEXIST')throw error;need(readLocalFile(file,bytes.length).equals(bytes),'ARTIFACT_CONFLICT');}
}
export function capturePhoneArtifact({binding,activityKey,actionName,format,file,cwd}) {
  need(Object.hasOwn(limits,format),'ARTIFACT_FORMAT');
  const bytes=readLocalFile(file,limits[format]); validBytes(bytes,format);
  const base=name(actionName)+'.'+format, dir=directory(binding,activityKey),out=path.join(dir,base);
  const fact={...identity(binding),activity_key:activityKey,action_name:actionName,format,sha256:digest(bytes),size:bytes.length};
  publish(out,bytes);publish(out+'.json',Buffer.from(JSON.stringify(fact)));
  const rel=path.join('registered-evidence',binding.run_id,activityKey,base);
  const top=privateDirectory(path.join(cwd,'registered-evidence'),true);
  const run=privateDirectory(path.join(top,binding.run_id),true);
  publish(path.join(privateDirectory(path.join(run,activityKey),true),base),bytes);
  return {...fact,path:rel};
}
export function readPhoneArtifact({binding,activityKey,actionName,format}) {
  need(Object.hasOwn(limits,format),'ARTIFACT_FORMAT');
  const file=path.join(directory(binding,activityKey),name(actionName)+'.'+format);
  const fact=JSON.parse(readLocalFile(file+'.json',4096));
  const bytes=readLocalFile(file,limits[format]);validBytes(bytes,format);
  for(const [k,v] of Object.entries({...identity(binding),activity_key:activityKey,action_name:actionName,format,sha256:digest(bytes),size:bytes.length}))need(fact[k]===v,'ARTIFACT_BINDING');
  return {...fact,bytes};
}
export function readPhoneActivityHistory({binding,activityKey}) {
  const dir=directory(binding,activityKey);
  return fs.readdirSync(dir).filter(n=>/^event-\d{9}\.json$/.test(n)).sort().map((file,index)=>{
    const event=JSON.parse(readLocalFile(path.join(dir,file),64*1024));
    for(const [k,v] of Object.entries({...identity(binding),activity_key:activityKey,sequence:index+1}))need(event[k]===v,'HISTORY_BINDING');
    return event;
  });
}
export function recordPhoneEvent({binding,activityKey,actionName,kind,args,artifact,stage}) {
  const history=readPhoneActivityHistory({binding,activityKey});
  const event={...identity(binding),activity_key:activityKey,action_name:name(actionName),kind,stage,
    args:kind==='phone_text'?[digest(args[0])]:args,sequence:history.length+1,recorded_at:new Date().toISOString(),
    ...(artifact?{artifact}: {})};
  durableFile(path.join(directory(binding,activityKey),'event-'+String(event.sequence).padStart(9,'0')+'.json'),JSON.stringify(event));
}
export async function serializePhone(binding,callback) {
  const release=await acquireOwnerLock(path.join(runRoot(binding),'operation'));
  try{
    const result=await callback();
    release.assertHeld();
    return result;
  }finally{await release();}
}
