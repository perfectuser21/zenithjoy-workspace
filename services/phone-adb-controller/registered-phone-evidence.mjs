import fs from 'node:fs';
import path from 'node:path';
import {homedir} from 'node:os';
import {createHash} from 'node:crypto';
import {acquireOwnerLock} from './commander-owner-lock.mjs';
import {recordBytes} from './device-epoch-fence-reference.mjs';
import {parseDeviceInventory} from './device-epoch-fence-transport.mjs';
import {adbPayloadLength,createShellV2Decoder} from './adb-shell-v2-protocol.mjs';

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
// A trusted source publishes a digest only after it has read back its prepared record.
export function publishTextApproval(binding,approval){
  const {sha256,expires_at}=approval;
  need(/^[a-f0-9]{64}$/.test(binding.registered_binding_sha256)&&/^[a-f0-9]{64}$/.test(sha256)&&
    Number.isSafeInteger(expires_at)&&expires_at>Date.now(),'TEXT_APPROVAL');
  const record={...identity(binding),binding:binding.registered_binding_sha256,sha256,expires_at};
  publish(path.join(runRoot(binding),'draft-text.json'),Buffer.from(JSON.stringify(record)));
}
export function consumeTextApproval(binding){
  publish(path.join(runRoot(binding),'draft-text-consumed'),Buffer.from(binding.registered_binding_sha256));
}
export function approvedDraftText(binding,text){
  if(!/^[a-f0-9]{64}$/.test(binding?.registered_binding_sha256))return false;
  const root=runRoot(binding);
  if(fs.existsSync(path.join(root,'draft-text-consumed')))return false;
  try{
    const approval=JSON.parse(readLocalFile(path.join(root,'draft-text.json'),4096));
    return Object.entries(identity(binding)).every(([key,value])=>approval[key]===value) &&
      approval.binding===binding.registered_binding_sha256 && Date.now()<Math.min(binding.deadline_ms,approval.expires_at)
      && digest(text)===approval.sha256;
  }catch(error){if(error.code==='ENOENT')return false;throw error;}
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

const epochObservationId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const inventoryProtocol = 'device-epoch-fence-host-operation/v1';
const epochNeed = condition => need(condition,'PREFLIGHT_EPOCH_EVIDENCE');

function epochEvidence(root, file) {
  const data=recordBytes(path.join(root,file));
  epochNeed(data.length <= 8*1024*1024);
  return data;
}

function observedEpochDevice({root,id,binding,frozen,started,finished}) {
  const attempt=privateDirectory(path.join(root,id));
  const inventory=privateDirectory(path.join(attempt,'new'));
  const hardware=privateDirectory(path.join(attempt,'hardware-serial'));
  const intentBytes=epochEvidence(inventory,'intent.json');
  const inventoryBytes=epochEvidence(inventory,'result.json');
  const wire=epochEvidence(inventory,'host-response.raw');
  const diagBytes=epochEvidence(hardware,'diagnostic.json');
  const intent=JSON.parse(intentBytes), result=JSON.parse(inventoryBytes), diagnostic=JSON.parse(diagBytes);
  const dialedAt=Date.parse(intent.at), probedAt=Date.parse(diagnostic.started_at), observedAt=Date.parse(diagnostic.finished_at);
  epochNeed(started<=dialedAt && dialedAt<=probedAt && probedAt<=observedAt && observedAt<=finished);
  const endpoint=intent.scope?.endpoint, locator=diagnostic.scope?.serial;
  const scope=frozen.discovery_phone_scope;
  const expected=binding.resource.context;
  epochNeed(typeof endpoint==='string' && endpoint===scope.policy?.endpoint && endpoint===result.scope?.endpoint &&
    endpoint===diagnostic.scope?.endpoint && expected.serial===intent.scope?.serial && expected.serial===result.scope?.serial &&
    locator===expected.adb_serial && diagnostic.scope?.maintenance_task_id===binding.task_id);
  epochNeed(intent.protocol===inventoryProtocol && result.protocol===inventoryProtocol && intent.operation==='inventory' &&
    result.operation==='inventory' && intent.service==='host:devices-l' && result.action_confirmed===true && result.wire_complete===true &&
    result.error_code===null && result.action_error_code===null && result.pending===0 &&
    result.write_acknowledged===true && result.peer_eof===true && result.socket_closed===true);
  const payload=wire.subarray(8);
  epochNeed(wire.subarray(0,4).toString()==='OKAY' && wire.length>=8 &&
    adbPayloadLength(wire.subarray(4,8),65536)===payload.length && digest(wire)===result.raw_sha256 &&
    typeof result.response==='string' && payload.equals(Buffer.from(result.response)));
  const rows=parseDeviceInventory(result.response);
  epochNeed(rows.length===1 && rows[0].serial===locator && rows[0].state==='device');
  epochNeed(diagnostic.protocol==='device-epoch-fence-diagnostic/v1' && diagnostic.query==='hardware_serial' &&
    diagnostic.wire_complete===true && diagnostic.exit_code===0 && diagnostic.error_code===null &&
    diagnostic.pending===0 && diagnostic.open_sockets===0);
  const originals=Object.fromEntries(['socket-0.raw','socket-1.raw','stdout.raw','stderr.raw']
    .map(file=>[file,epochEvidence(hardware,file)]));
  epochNeed(Object.entries(originals).every(([file,bytes])=>digest(bytes)===diagnostic.files?.[file]) &&
    originals['stderr.raw'].length===0 && originals['socket-0.raw'].length>0 && originals['socket-1.raw'].length>0);
  const shell=originals['socket-1.raw'];
  epochNeed(shell.subarray(0,8).toString()==='OKAYOKAY');
  const decoded=createShellV2Decoder({maxBytes:8*1024*1024});
  decoded.push(shell.subarray(8));
  const streams=decoded.finish();
  epochNeed(streams.exit_code===0 && streams.stdout.equals(originals['stdout.raw']) && streams.stderr.equals(originals['stderr.raw']));
  const hardwareSerial=originals['stdout.raw'].toString('utf8').replace(/\r?\n$/,'');
  epochNeed(hardwareSerial===expected.serial && hardwareSerial===scope.serial);
  return {adb_endpoint:endpoint,adb_serial:locator,hardware_serial:hardwareSerial,epoch_id:expected.adb_epoch.epoch_id,
    epoch_observation:{id,observed_at:diagnostic.finished_at,inventory_intent_sha256:digest(intentBytes),
      inventory_result_sha256:digest(inventoryBytes),host_response_sha256:digest(wire),
      diagnostic_sha256:digest(diagBytes),hardware_stdout_sha256:digest(originals['stdout.raw'])}};
}

export async function withEpochPreflightObservation(binding,frozen,perform,{single=false}={}) {
  const expected=binding.resource.context.adb_epoch;
  const reference=frozen.discovery_phone_scope?.policy_binding?.epoch_fence;
  epochNeed(frozen.foundation_worker?.task_id===binding.task_id && frozen.foundation_worker?.run_id===binding.run_id &&
    path.basename(binding.run_directory)===binding.run_id && epochObservationId.test(expected?.epoch_id??'') &&
    reference?.epoch_id===expected.epoch_id && reference.sha256===expected.record_sha256);
  const root=path.join(privateDirectory(binding.run_directory),'epoch-fence-admission');
  const list=()=>fs.existsSync(root)?fs.readdirSync(privateDirectory(root)).filter(id=>epochObservationId.test(id)):[];
  const before=new Set(list());
  const started=Date.now();
  epochNeed(started<binding.deadline_ms);
  const output=await perform();
  const finished=Date.now();
  epochNeed(finished<=binding.deadline_ms);
  const fresh=list().filter(id=>!before.has(id));
  epochNeed(single?fresh.length===1:fresh.length>0);
  let route;
  for(const id of fresh){
    let current;
    try{current=observedEpochDevice({root,id,binding,frozen,started,finished});}
    catch{need(false,'PREFLIGHT_EPOCH_EVIDENCE');}
    if(!route||current.epoch_observation.observed_at>route.epoch_observation.observed_at)route=current;
  }
  return {output,route};
}
