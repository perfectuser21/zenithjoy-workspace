// 新schema2每个phone IO的唯一fresh fence准入；不继承maintenance中央owner。
import {join,dirname,resolve,basename} from 'node:path';import {userInfo} from 'node:os';import {fileURLToPath} from 'node:url';
import {lstatSync,readdirSync,realpathSync,mkdirSync,renameSync} from 'node:fs';import {randomUUID,createHash} from 'node:crypto';import {execFileSync,spawnSync} from 'node:child_process';
import {readBrain,reviewSource,registeredEpochBrainReader} from './device-epoch-fence-review.mjs';
import {admissionFailure} from './epoch-admission-diagnostic.mjs';
import {bytes,recordBytes,readPrivatePolicy,validateEpochRecord,freezeFenceReference,epochTransportSerial,isYueshengCleanEpoch,readYueshengEpochCompletion,yueshengRetiredEndpoint} from './device-epoch-fence-reference.mjs';
export {freezeFenceReference};
import {readFrozen,digest,canonical} from './canonical-json.mjs';
import {hostOperation,parseDeviceInventory,readDaemonBindingFromHelper} from './device-epoch-fence-transport.mjs';
import {runDiagnostic,readDiagnosticProof} from './device-epoch-fence-diagnostics.mjs';
import {privateDirectory,registeredHostBinding,readRegisteredHostProof,recoverRegisteredPreflightRoute,verifyRegisteredPreflightGuard,registeredPreflightEnvironment,preserveVerifierDiagnostic} from './device-epoch-fence-files.mjs';
const here=dirname(fileURLToPath(import.meta.url)),uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,sha=b=>createHash('sha256').update(b).digest('hex');
const need=(v,c)=>{if(!v)throw Object.assign(new Error(c),{code:c});},same=(a,b)=>canonical(a)===canonical(b),phone=f=>f.phone_scope,identity=f=>f.foundation_worker;
export function readBoundAdbDaemon(expected,{run=(bin,args)=>execFileSync(bin,args,{encoding:'utf8',env:{PATH:'/usr/bin:/bin:/usr/sbin',LANG:'C',LC_ALL:'C',TZ:'UTC'},timeout:3000,stdio:['ignore','pipe','pipe']}),readBytes=bytes}={}){
 const port=expected?.endpoint?.match(/^tcp:127\.0\.0\.1:([1-9]\d{0,4})$/)?.[1];need(port&&Number.isSafeInteger(expected.pid)&&expected.pid>0&&expected.uid===process.getuid(),'EPOCH_DAEMON_SCOPE');
 // expected PID是record固定事实，不每frame扫描全系统listener；PID复用/被别PID占port均拒。
 const raw=run('/usr/sbin/lsof',['-nP','-a','-p',String(expected.pid),'-iTCP:'+port,'-sTCP:LISTEN','-Fpun']),pids=[...raw.matchAll(/^p([1-9]\d*)$/gm)].map(m=>Number(m[1])),uids=[...raw.matchAll(/^u([0-9]+)$/gm)].map(m=>Number(m[1]));need(pids.length===1&&pids[0]===expected.pid&&uids.length===1&&uids[0]===expected.uid&&raw.split('\n').includes('n127.0.0.1:'+port),'EPOCH_DAEMON_LISTENER');
 for(const [path,hash]of Object.entries(expected.source_files||{}))need(sha(readBytes(path))===hash,'EPOCH_DAEMON_SOURCE');
 const start=run('/bin/ps',['-p',String(expected.pid),'-o','lstart=']).trim(),command=run('/bin/ps',['-p',String(expected.pid),'-o','command=']).trim(),images=run('/usr/sbin/lsof',['-a','-p',String(expected.pid),'-d','txt','-Fn']);need(start===expected.start_identity&&command===expected.command&&images.split('\n').includes('n'+expected.executable)&&sha(readBytes(expected.executable))===expected.executable_sha256&&sha(readBytes(expected.policy_path))===expected.policy_sha256,'EPOCH_DAEMON_IDENTITY');return structuredClone(expected);
}
// Never dial a retired service. An empty listener observation is distinct
// from an empty ADB inventory and must be rechecked at every admission.
export function readRetiredYueshengListener(route,{probe=spawnSync}={}){
 const endpoint=yueshengRetiredEndpoint;
 need(route?.endpoint===endpoint,'EPOCH_DAEMON_LISTENER');
 const port=endpoint.split(':').at(-1);
 const result=probe('/usr/sbin/lsof',['-nP','-a','-iTCP:'+port,'-sTCP:LISTEN','-Fpn'],{
  encoding:'utf8',env:{PATH:'/usr/bin:/bin:/usr/sbin',LANG:'C',LC_ALL:'C'},timeout:3000,
 });
 need(!result.error&&!result.signal&&result.stderr===''&&typeof result.stdout==='string','EPOCH_DAEMON_LISTENER');
 if(result.status===0&&result.stdout.trim())return null;
 need(result.status===1&&result.stdout==='','EPOCH_DAEMON_LISTENER');
 return {endpoint,listener_absent:true};
}

function retiredYueshengObservation(observation,route){
 return route.endpoint===yueshengRetiredEndpoint&&same(observation,{endpoint:route.endpoint,listener_absent:true});
}
function foundationAuthorityProjection(value){
 const task=value.task,runner=task.result.foundation_runner,run=runner.run;
 const gate=g=>g&&{release_id:g.release_id,deployed:g.deployed,current_observation_id:g.current_observation_id};
 return {
  tenant_id:task.tenant_id,
  protocol:task.payload?.commander_protocol,
  workflow_key:task.payload?.workflow_key,
  requested_machine_id:task.payload?.foundation_request?.machine_id,
  runner:{task_id:runner.task_id,run_id:runner.run_id,machine_id:runner.machine_id,definition:runner.definition,
   release:runner.release&&{id:runner.release.id,target:runner.release.target,environment:runner.release.environment}},
  run:run&&{task_id:run.task_id,run_id:run.run_id,definition_sha256:run.definition_sha256,
   runtime_revision:run.runtime_revision,deadline_ms:run.deadline_ms,run_tag:run.input?.run_tag},
  workflowReleaseGate:gate(value.workflowReleaseGate),routeReleaseGate:gate(value.routeReleaseGate),
  verifierReleaseGate:gate(value.verifierReleaseGate),
 };
}
export function businessAuthorityProjection(value){
 const task=value.task,b=value.binding,r=value.taskRun,l=value.central;
 return {foundation:task?.result?.foundation_runner?foundationAuthorityProjection(value):undefined,
  task:{id:task?.id,status:task?.status,claimed_by:task?.claimed_by,claimed_at:task?.claimed_at},
  binding:b&&{...Object.fromEntries(['id','run_id','source_kind','workflow_id','workflow_definition_version_id','attempt_key','task_run_id','release_id','observation_id'].map(k=>[k,b[k]])),runtime_snapshot_sha256:b.payload?.runtime_snapshot_sha256},
  links:value.links&&{task_id:value.links.task_id,task_run_id:value.links.task_run_id},
  task_run:r&&Object.fromEntries(['id','task_id','run_id','status','ended_at'].map(k=>[k,r[k]])),
  central:l&&{device_name:l.device_name,locked_by:l.locked_by}};
}

const deployedObservation=(gate,releaseId,observationId)=>gate?.deployed===true
 &&gate.release_id===releaseId&&gate.current_observation_id===observationId;

export {registeredHostBinding};
const hasRegisteredHost=files=>Object.hasOwn(files??{},registeredHostBinding);

export function readFoundationHostProof({runDirectory,identity,spec,files,onRegisteredBrainFile}){
 const {task_id,run_id}=identity;
 need(uuid.test(task_id??'')&&uuid.test(run_id??'')&&basename(runDirectory)===run_id,'EPOCH_FOUNDATION_HOST');
 const root=privateDirectory(runDirectory),bundle=privateDirectory(join(root,'bundle'));
 const manifestBytes=recordBytes(join(root,'manifest.json')),manifest=JSON.parse(manifestBytes);
 const {run,profile}=manifest;
 need(run?.task_id===task_id&&run.run_id===run_id&&run.input?.run_tag===run_id
  &&run.definition_sha256===identity.definition_sha256&&run.runtime_revision===identity.runtime_revision
  &&profile?.cwd===bundle,'EPOCH_FOUNDATION_HOST');
 need(Object.hasOwn(profile,'registered_activity')&&hasRegisteredHost(files),'EPOCH_FOUNDATION_HOST');
 return readRegisteredHostProof({root,manifest,manifestBytes,identity,spec,files,onRegisteredBrainFile});
}

function foundationVerifierMatches(identity,source,spec,release,gate){
 const pin=identity.verifier_release;
 return pin&&/^[a-f0-9]{40}$/.test(pin.source_commit??'')&&source.commit===pin.source_commit
  &&uuid.test(pin.release_id??'')&&uuid.test(pin.observation_id??'')
  &&deployedObservation(gate,pin.release_id,pin.observation_id)
  &&release?.id===pin.release_id&&release.target===spec.policy.host_id
  &&release.environment==='staging:'+pin.source_commit
  &&release.payload?.components?.some(c=>c.kind==='repo'&&c.repo==='perfectuser21/zenithjoy-workspace'&&c.revision===pin.source_commit);
}

function foundationTaskMatches(task, identity, binding, tag) {
 const runner=task?.result?.foundation_runner, run=runner?.run, payload=task?.payload;
 const expected=identity.definition;
 const hash=/^[a-f0-9]{64}$/;
 const workflowKey=payload?.workflow_key, machine=identity.machine_id;
 if (!runner||!run||!expected||!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(machine??'')
  ||!/^[a-z][a-z0-9_]{0,99}$/.test(workflowKey??'')||!hash.test(identity.definition_sha256??'')
  ||!hash.test(identity.runtime_revision??'')||!hash.test(expected.runtime_snapshot_sha256??'')) return false;
 return task.id===identity.task_id&&task.status==='in_progress'&&task.claimed_by==='foundation:'+machine
  &&task.tenant_id===identity.company.tenant_id&&payload.commander_protocol===identity.protocol
  &&payload.foundation_request?.machine_id===machine&&runner.machine_id===machine
  &&runner.task_id===identity.task_id&&runner.run_id===identity.run_id
  &&runner.release?.id===binding.release_id&&runner.release.target===machine+'/'+workflowKey
  &&runner.release.environment==='production'&&tag===identity.run_id
  &&run.task_id===identity.task_id&&run.run_id===identity.run_id&&run.input?.run_tag===tag
  &&run.definition_sha256===identity.definition_sha256&&run.runtime_revision===identity.runtime_revision
  &&Number.isSafeInteger(run.deadline_ms)&&run.deadline_ms>Date.now()
  &&['workflow_id','workflow_definition_version_id','attempt_key','release_id','observation_id','runtime_snapshot_sha256']
   .every(key=>expected[key]===runner.definition?.[key]
    &&expected[key]===(key==='runtime_snapshot_sha256'?binding.payload?.[key]:binding[key]));
}

function verifyEpochAuthority(f){
 const {record:r,frozen,task,binding:b,links,taskRun,central:c}=f,spec=phone(frozen),p=identity(frozen);
 validateEpochRecord(r,spec);
 need(p?.protocol==='commander-foundation-v1'&&frozen.standalone_skill===undefined&&frozen.public_domain===undefined
  &&frozen.epoch_source_compatibility===undefined&&isYueshengCleanEpoch(r)
  &&uuid.test(p.task_id||'')&&uuid.test(p.run_id||'')&&same(r.resource.company,p.company),'EPOCH_BUSINESS_COMPANY');
 need(b?.source_kind==='internal'&&b.id===p.run_binding.run_binding_id&&b.run_id===p.run_id&&b.workflow_id===p.run_binding.workflow_id&&b.workflow_definition_version_id===p.run_binding.workflow_definition_version_id&&b.attempt_key===p.run_binding.attempt_key&&b.release_id===frozen.release?.id&&b.observation_id===frozen.deployment.observation_id&&links?.task_id===p.task_id&&links.task_run_id===b.task_run_id,'EPOCH_BUSINESS_BINDING');
 need(taskRun?.id===b.task_run_id&&taskRun.run_id===p.run_id&&taskRun.task_id===p.task_id&&taskRun.status==='running'&&taskRun.ended_at===null,'EPOCH_BUSINESS_TASK_RUN');
 need(foundationTaskMatches(task,p,b,frozen.run_identity.tag),'EPOCH_BUSINESS_TASK');
 need(c?.device_name===spec.serial&&c.locked_by===p.task_id&&c.expired!==true&&Date.parse(c.expires_at)>Date.now()+1000&&typeof c.lease_version==='string'&&/^[1-9][0-9]{0,9}$/.test(c.lease_version),'EPOCH_BUSINESS_CENTRAL');
 const transportSerial=epochTransportSerial(r.resource);
 need((same(f.oldDaemon,r.old_route)||retiredYueshengObservation(f.oldDaemon,r.old_route))&&same(f.newDaemon,r.new_route)&&Array.isArray(f.oldInventory)
  &&!f.oldInventory.some(d=>d.serial===spec.serial||d.serial===transportSerial),'EPOCH_LIVE_ROUTES');
 const sourceMatches=p.verifier_release?foundationVerifierMatches(p,f.source,spec,f.verifierRelease,f.verifierReleaseGate):
  same(f.source,r.runtime_source)&&f.source.commit===frozen.deployment.source_commit;
 need(f.policySha256===r.new_route.policy_sha256&&f.policySha256===spec.policy_binding?.policy_sha256&&sourceMatches,'EPOCH_SOURCE_POLICY');
 need(f.cleanCompletionSha256===r.migration.completion_sha256
  &&deployedObservation(f.routeReleaseGate,r.migration.release_id,r.migration.observation_id)
  &&deployedObservation(f.workflowReleaseGate,b.release_id,b.observation_id),'EPOCH_CLEAN_AUTHORITY');
 const owner=f.foundationHost?.local_owner;
 need(f.foundationHost?.task_id===p.task_id&&f.foundationHost?.run_id===p.run_id
  &&typeof owner==='string'&&f.activeOwner===owner+'\n'&&f.activeQuarantined===false,'EPOCH_LOCAL_HANDOFF');
 return {protocol:'device-epoch-fence-admission/v1',authorized:true,epoch_id:r.epoch_id,task_id:p.task_id,run_id:p.run_id,source_commit:f.source.commit,instance_id:r.new_route.instance_id,endpoint:r.new_route.endpoint,serial:spec.serial,...(r.resource.adb_serial===undefined?{}:{adb_serial:transportSerial}),old_route_absent:true,original_execution_stopped:false,android_internal:'not_attested'};
}

export function verifyEpochFacts(f){
 const proof=verifyEpochAuthority(f),r=f.record,transportSerial=epochTransportSerial(r.resource);
 need(f.newInventory?.length===1&&f.newInventory[0].serial===transportSerial&&f.newInventory[0].state==='device','EPOCH_LIVE_ROUTES');
 if(r.resource.adb_serial!==undefined)need(f.newHardwareSerial===proof.serial,'EPOCH_DEVICE_IDENTITY');
 return proof;
}


export async function readEpochDeviceIdentity({query, scope, directory, readBudget, readAuthority, managedCloud = false, authorityPerConnection = false}) {
  // The diagnostic rechecks daemon authority after both ADB sockets close.
  const wireBudgetMs = managedCloud ? 15_000 : 5_000;
  const timeoutMs = readBudget ? Math.min(wireBudgetMs, readBudget.deadlineMs - Date.now()) : wireBudgetMs;
  need(timeoutMs > 0, 'EPOCH_ADMISSION_DEADLINE');
  const result = await runDiagnostic({query, scope, directory, timeoutMs, readAuthority, authorityPerConnection});
  need(result.wire_complete, 'EPOCH_DEVICE_IDENTITY');
  const proof = readDiagnosticProof(result);
  need(proof.stderr.length === 0, 'EPOCH_DEVICE_IDENTITY');
  return proof.stdout.toString('utf8').replace(/\r?\n$/, '');
}

const reviewMarker='standalone_review_required';
function foundationFreshLockMatches({lockPath,frozen,foundationHost,names,activeOwner}){
 const identity=frozen.foundation_worker,serial=phone(frozen)?.serial,owner=foundationHost.local_owner;
 const matchesOwner=hasRegisteredHost(frozen.files)&&owner==='registered-'+identity?.run_id&&foundationHost.binding_sha256===frozen.files[registeredHostBinding];
 if(identity?.protocol!=='commander-foundation-v1'||foundationHost.task_id!==identity.task_id
  ||foundationHost.run_id!==identity.run_id||!uuid.test(identity.task_id??'')||!uuid.test(identity.run_id??'')
  ||!matchesOwner
  ||!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/.test(serial??'')||basename(lockPath)!==serial+'.lock'
  ||activeOwner!==owner+'\n'||!names.includes(reviewMarker)
  ||names.some(name=>['standalone_quarantined','preflight_quarantined','preflight_proof_required','epoch_fence_lost'].includes(name)))return false;

 const claimRoot=join(dirname(lockPath),'standalone-claims'),claimDirectory=join(claimRoot,serial);
 const claim=join(claimDirectory,owner),expected=Buffer.from(owner+'\n');
 const safeDirectory=path=>{
  const info=lstatSync(path);
  need(info.isDirectory()&&!info.isSymbolicLink()&&realpathSync(path)===path
   &&info.uid===process.getuid()&&!(info.mode&0o022),'EPOCH_LOCAL_HANDOFF');
  return info;
 };
 try{
  const before=safeDirectory(lockPath);
  safeDirectory(claimRoot);safeDirectory(claimDirectory);
  if(!bytes(join(lockPath,reviewMarker)).equals(expected)||!readPrivatePolicy(claim).equals(expected)
   ||!bytes(join(lockPath,'owner')).equals(expected))return false;
  const after=safeDirectory(lockPath),currentNames=readdirSync(lockPath);
  return before.dev===after.dev&&before.ino===after.ino&&before.ctimeMs===after.ctimeMs
   &&same([...names].sort(),currentNames.sort());
 }catch{return false;}
}

export function readEpochLocalHandoff({lockPath,frozen,foundationHost}){
 need(foundationHost&&frozen.foundation_worker,'EPOCH_LOCAL_HANDOFF');
 const names=readdirSync(lockPath),activeOwner=bytes(join(lockPath,'owner')).toString();
 return {activeOwner,activeQuarantined:!foundationFreshLockMatches({lockPath,frozen,foundationHost,names,activeOwner})};
}

// Both observations are read-only. Drain the peer even if one route rejects.
export async function readPairedEpochFacts(readOld,readNew){
 const observations=await Promise.allSettled([readOld,readNew].map(read=>Promise.resolve().then(read)));
 const rejected=observations.find(result=>result.status==='rejected');
 if(rejected)throw rejected.reason;
 return observations.map(result=>result.value);
}

export async function canAuthorizeNativeFrame({root,env,frozen,readBudget,includeCurrentAuthority=false,registeredPreflightFd}={}){
 let stage='scope';
 let recovering=false;
 try{
 const spec=phone(frozen);if(spec?.policy?.schema_version===1)return {applicable:false};need(spec?.policy?.schema_version===2&&root===here&&realpathSync(root)===root&&typeof env?.WFR_RUN_DIR==='string'&&resolve(env.WFR_RUN_DIR)===env.WFR_RUN_DIR,'EPOCH_ADMISSION_SCOPE');
 stage='frozen';const current=readFrozen(env.WFR_RUN_DIR);need(same(current,frozen),'EPOCH_FROZEN_DRIFT');stage='record';const ref=spec.policy_binding?.epoch_fence;need(ref?.protocol==='device-epoch-fence-reference/v1'&&uuid.test(ref.epoch_id||'')&&ref.path===join(userInfo().homedir,'.local/share/zenithjoy/device-epoch-fences',spec.serial,ref.epoch_id+'.json'),'EPOCH_FROZEN_REFERENCE');const raw=recordBytes(ref.path);need(sha(raw)===ref.sha256,'EPOCH_RECORD_DIGEST');const record=validateEpochRecord(JSON.parse(raw),spec);need(record.epoch_id===ref.epoch_id,'EPOCH_REFERENCE_ID');
 need(isYueshengCleanEpoch(record)&&frozen.standalone_skill===undefined&&frozen.public_domain===undefined&&frozen.epoch_source_compatibility===undefined,'EPOCH_ADMISSION_SCOPE');
 const cleanCompletionSha256=readYueshengEpochCompletion(record);
 stage='policy';const policyRaw=readPrivatePolicy(spec.policy_binding.policy_path);need(same(JSON.parse(policyRaw),spec.policy)&&spec.policy_binding.policy_path===record.new_route.policy_path,'EPOCH_POLICY_PATH');
 stage='scope';const p=identity(frozen);need(p&&env.WF_BRAIN_TASK_ID===p.task_id&&env.WFR_RUN_ID===p.run_id&&env.SERIAL===spec.serial,'EPOCH_ENV_BINDING');
 let read=readBrain;
 const onRegisteredBrainFile=process.env.BRAIN_INTERNAL_TOKEN===undefined
  ?file=>{read=registeredEpochBrainReader(file);}:undefined;
 need(frozen.foundation_worker,'EPOCH_ADMISSION_SCOPE');
 const readFoundationHost=()=>readFoundationHostProof({runDirectory:env.WFR_RUN_DIR,identity:p,spec,files:frozen.files,onRegisteredBrainFile});
 const foundationHost=readFoundationHost();
 if(registeredPreflightFd!==undefined)need(hasRegisteredHost(frozen.files)&&readBudget,'EPOCH_ADMISSION_SCOPE');
 const transportSerial=epochTransportSerial(record.resource);
 const readBusiness=async()=>{
  const readReleaseGate=id=>{need(uuid.test(id??''),'EPOCH_CLEAN_AUTHORITY');return read('/api/brain/releases/'+id+'/gate',readBudget);};
  const [tv,definition,reconciliation,locks,workflowReleaseGate,routeReleaseGate,verifierReleaseGate,verifierReply]=await Promise.all([
   read('/api/brain/tasks/'+p.task_id,readBudget),read('/api/brain/runs/'+p.run_id+'/definition',readBudget),
   read('/api/brain/runs/'+p.run_id+'/reconciliation',readBudget),read('/api/brain/device-locks',readBudget),
   readReleaseGate(frozen.release?.id),readReleaseGate(record.migration?.release_id),
   p.verifier_release?readReleaseGate(p.verifier_release.release_id):undefined,
   p.verifier_release?read('/api/brain/releases/'+p.verifier_release.release_id,readBudget):undefined,
  ]);
  const rows=locks.locks?.filter(r=>r.device_name===spec.serial);need(locks.success===true&&rows?.length===1,'EPOCH_CENTRAL_INVENTORY');
  return {task:tv.task??tv,binding:definition.binding,links:reconciliation.links,taskRun:reconciliation.task_run,central:rows[0],
   workflowReleaseGate,routeReleaseGate,verifierReleaseGate,verifierRelease:verifierReply?.release};
 };
 stage='initial_business';const initial=await readBusiness();
 stage='source';const source=reviewSource();
 stage='initial_old_daemon';
 const bindingRoot=join(userInfo().homedir,'.local/share/zenithjoy/phone-candidates',record.runtime_source.commit,'runtime');
 for(const [name,hash] of Object.entries(record.migration.binding_sha256))need(sha(bytes(join(bindingRoot,name)))===hash,'EPOCH_SOURCE_POLICY');
 const helper=join(bindingRoot,'yuesheng-adb-daemon-binding.py');
 const readDaemon=async route=>{
  const old=route.endpoint===record.old_route.endpoint;
  if(old){const retired=readRetiredYueshengListener(route);if(retired)return retired;}
  const binding=await readDaemonBindingFromHelper({helper,sourceCommit:record.runtime_source.commit,
   routeName:old?'old':'next',expected:route.daemon_binding,endpoint:route.endpoint,kind:old?'external_existing':'managed'});
  need(same(binding,route.daemon_binding),'EPOCH_DAEMON_IDENTITY');return {...route,daemon_binding:binding};
 };
 stage='initial_daemon_pair';
 const [oldDaemon,newDaemon]=await readPairedEpochFacts(()=>readDaemon(record.old_route),()=>readDaemon(record.new_route));
 const activeLock=join(userInfo().homedir,'.local/share/zenithjoy/phone-locks',spec.serial+'.lock');
 stage='evidence_root';const evidenceRoot=join(env.WFR_RUN_DIR,'epoch-fence-admission');try{mkdirSync(evidenceRoot,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}const rs=lstatSync(evidenceRoot);need(rs.isDirectory()&&!rs.isSymbolicLink()&&realpathSync(evidenceRoot)===evidenceRoot&&(rs.mode&0o777)===0o700&&rs.uid===process.getuid(),'EPOCH_EVIDENCE_ROOT');const directory=join(evidenceRoot,randomUUID());mkdirSync(directory,{mode:0o700});
 async function inventory(route,label,rawResult=false){const out=join(directory,label);mkdirSync(out,{mode:0o700});const scope={endpoint:route.endpoint,serial:spec.serial};const result=await hostOperation({operation:'inventory',scope,directory:out,readAuthority:async()=>{await readDaemon(route);return {scope,authorized_action:'inventory',lease_until:initial.central.expires_at};}});need(result.wire_complete,'EPOCH_HOST_INVENTORY');return rawResult?result:parseDeviceInventory(result.response);}
 let beforeRecovery;
 const readOldInventory=async(label='old')=>{
  if(!retiredYueshengObservation(oldDaemon,record.old_route))return inventory(record.old_route,label);
  need(retiredYueshengObservation(await readDaemon(record.old_route),record.old_route),'EPOCH_LIVE_ROUTES');return [];
 };
 let [oldInventory,newInventory]=await readPairedEpochFacts(readOldInventory,async()=>{
  if(registeredPreflightFd===undefined)return inventory(record.new_route,'new');
  beforeRecovery=await inventory(record.new_route,'before-recovery',true);return parseDeviceInventory(beforeRecovery.response);
 });
 if(registeredPreflightFd!==undefined){
  if(newInventory.length===0){
   const scope={endpoint:record.new_route.endpoint,serial:transportSerial};
   await recoverRegisteredPreflightRoute({runDirectory:env.WFR_RUN_DIR,scope,deadlineMs:readBudget.deadlineMs,emptyInventory:beforeRecovery,readAuthority:async()=>{
    verifyRegisteredPreflightGuard(registeredPreflightFd,activeLock);
    need(same(current,readFrozen(env.WFR_RUN_DIR))&&same(foundationHost,readFoundationHost())
     &&sha(recordBytes(ref.path))===ref.sha256&&sha(readPrivatePolicy(spec.policy_binding.policy_path))===sha(policyRaw)
     &&readYueshengEpochCompletion(record)===cleanCompletionSha256,'EPOCH_ADMISSION_DRIFT');
    const fresh=await readBusiness();
    need(same(businessAuthorityProjection(initial),businessAuthorityProjection(fresh))
     &&fresh.central.lease_version===initial.central.lease_version,'EPOCH_BUSINESS_DRIFT');
    const latestOld=await readOldInventory('old-recovery-'+randomUUID());
    const [latestOldDaemon,latestNewDaemon]=await readPairedEpochFacts(()=>readDaemon(record.old_route),()=>readDaemon(record.new_route));
    const local=readEpochLocalHandoff({runDirectory:env.WFR_RUN_DIR,lockPath:activeLock,frozen,record,foundationHost});
    verifyEpochAuthority({record,recordSha256:sha(raw),frozen,...fresh,oldDaemon:latestOldDaemon,newDaemon:latestNewDaemon,
     oldInventory:latestOld,policySha256:sha(policyRaw),source,foundationHost,cleanCompletionSha256,...local});
    return fresh.central.expires_at;
   }});
   recovering=true;
   newInventory=await inventory(record.new_route,'new');
  }else{
   // A route can return between the Python probe and the verifier's fresh read.
   // Always leave the original observation format for the registered preflight.
   renameSync(join(directory,'before-recovery'),join(directory,'new'));
  }
 }
 let newHardwareSerial;
 if(record.resource.adb_serial!==undefined){
  stage='hardware_serial';
  need(newInventory.length===1&&newInventory[0].serial===transportSerial&&newInventory[0].state==='device'
   &&!oldInventory.some(row=>row.serial===spec.serial||row.serial===transportSerial),'EPOCH_LIVE_ROUTES');
  const scope={endpoint:record.new_route.endpoint,serial:transportSerial,maintenance_task_id:p.task_id};
  const readDeviceIdentity=async(query,label)=>{
   const out=join(directory,label);mkdirSync(out,{mode:0o700});
   return readEpochDeviceIdentity({query,scope,directory:out,readBudget,managedCloud:true,authorityPerConnection:query==='hardware_serial',readAuthority:async()=>{
    await readDaemon(record.new_route);
    need(initial.central.locked_by===p.task_id&&initial.central.expired!==true,'EPOCH_BUSINESS_CENTRAL');
    return {scope,lease_until:initial.central.expires_at};
   }});
  };
  newHardwareSerial=await readDeviceIdentity('hardware_serial','hardware-serial');
  // A mismatched device is refused before SDK reads; this scope is clean Android 14.
  if(recovering)need(newHardwareSerial===spec.serial&&(await readDeviceIdentity('sdk','sdk'))==='34','EPOCH_DEVICE_IDENTITY');

 }

 stage='fresh_business';const fresh=await readBusiness();
 stage='business_drift';need(same(businessAuthorityProjection(initial),businessAuthorityProjection(fresh)),'EPOCH_BUSINESS_DRIFT');
 // 最终逐frame fresh身份读回，无跨frame缓存。
 stage='final_daemon_pair';
 const [finalOld,finalNew]=await readPairedEpochFacts(()=>readDaemon(record.old_route),()=>readDaemon(record.new_route));
 need(same(finalOld,oldDaemon)&&same(finalNew,newDaemon),'EPOCH_ADMISSION_DRIFT');
 stage='final_record_policy';need(sha(recordBytes(ref.path))===ref.sha256&&sha(readPrivatePolicy(spec.policy_binding.policy_path))===sha(policyRaw),'EPOCH_ADMISSION_DRIFT');
 need(readYueshengEpochCompletion(record)===cleanCompletionSha256,'EPOCH_ADMISSION_DRIFT');
 stage='final_facts';
 if(readFoundationHost)need(same(foundationHost,readFoundationHost()),'EPOCH_FOUNDATION_HOST');
 const local=readEpochLocalHandoff({lockPath:activeLock,frozen,foundationHost});
 const proof=verifyEpochFacts({record,recordSha256:sha(raw),frozen,...fresh,oldDaemon,newDaemon,oldInventory,newInventory,newHardwareSerial,policySha256:sha(policyRaw),source,foundationHost,cleanCompletionSha256,...local});
 if(readBudget!==undefined)need(Number.isSafeInteger(readBudget.deadlineMs)&&Date.now()<readBudget.deadlineMs,'EPOCH_ADMISSION_DEADLINE');
 if(includeCurrentAuthority)return {...proof,currentAuthority:{task:fresh.task,central:fresh.central}};
 return proof;
 }catch(error){throw admissionFailure(recovering?Object.assign(Error('EPOCH_PREFLIGHT_RECOVERY_FAILED'),{code:'EPOCH_PREFLIGHT_RECOVERY_FAILED'}):error,stage);}
}
export async function main(args){
 need(args.length===3&&args[0]==='verify-epoch'&&args[1]==='--run-dir'&&resolve(args[2])===args[2],'EPOCH_CLI_USAGE');
 const runDir=args[2];let frozen;
 try{
  frozen=readFrozen(runDir);const spec=phone(frozen),preflight=registeredPreflightEnvironment(process.env);
  if(preflight)need(hasRegisteredHost(frozen.files),'EPOCH_ADMISSION_SCOPE');
  const result=await canAuthorizeNativeFrame({root:here,frozen,readBudget:preflight?.readBudget,registeredPreflightFd:preflight?.fd,env:{WFR_RUN_DIR:runDir,WF_BRAIN_TASK_ID:identity(frozen)?.task_id,WFR_RUN_ID:identity(frozen)?.run_id,SERIAL:spec?.serial}});
  need(result.authorized===true,'EPOCH_CLI_NOT_APPLICABLE');return result;
 }catch(error){if(frozen)preserveVerifierDiagnostic(runDir,frozen,error,{identity,phone,digest,same});throw error;}
}
