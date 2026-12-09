import {randomBytes} from 'node:crypto';
import {mkdirSync,mkdtempSync} from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {freezeBinding,loadCapability} from './binding.mjs';
import {acquirePhoneLease,phoneHost,preparePhoneEpoch,releasePhoneLease} from '../registered-phone-lease.mjs';
import {createCapabilityCaller,recordKinds} from './workflow-capabilities.mjs';
import {nativeAdbEntry} from './native-adb.mjs';
import {createActivityChecks} from './workflow-activity-check.mjs';
import {serveStandaloneSkillTools} from '../standalone-skill-ipc.mjs';

// These operations have their own leased transport (open_adb or lease_acquire/release).
const transportOperations=new Set(['phone_release','phone_tree','phone_screenshot','phone_tap','phone_swipe','phone_text']);

async function openLedger(profile,run) {
  const module=path.join(profile.runtimeRoot,'src/orchestrator/commander-usage-ledger.js');
  const {createRunLedger}=await import(pathToFileURL(module));
  return createRunLedger({directory:path.join(profile.cwd,profile.skill_runtime.control_dir,run.run_id,'ledger'),
    identity:{task_id:run.task_id,run_id:run.run_id},policy:profile.usage_budget??{}});
}

const defaults={openLedger,freezeBinding,loadCapability,acquirePhoneLease,phoneHost,preparePhoneEpoch,releasePhoneLease,createCapabilityCaller};

export async function openWorkflowResources({profile,run,signal,verify,bindDevice}, deps=defaults) {
  const context=deps.freezeBinding({profile,run,environment:process.env});
  const directory=path.join(profile.cwd,'workflow-resources');
  // Keep the run directory after close so a restarted host cannot repeat uncertain device actions.
  mkdirSync(directory,{mode:0o700});
  const ledger=await (deps.openLedger??openLedger)(profile,run);
  const checks=createActivityChecks({profile,run,context,ledger,verify,signal,directory});
  const activities=profile.skill_runtime.activities;
  const callers=new Map();
  const tools=profile.skill_runtime.host_tools.kinds.filter(kind=>!transportOperations.has(kind));
  const allowedTools=Object.fromEntries(Object.keys(activities).map(key=>[key,tools]));
  const deviceEntries=Object.values(activities).map(activity=>activity.native_adb).filter(Boolean);
  let device=deviceEntries.find(entry=>entry.access==='control')??deviceEntries[0];
  const requiresDevice=Boolean(device);
  let acquired=false,released=false,unconfirmed=false,active;

  async function invoke(operation,activityKey,input) {
    const {kind,action_name,args}=input;
    const kinds=tools;
    const needsLease=kind.startsWith('phone_') || kind.startsWith('dm_') || kind==='outward_send_once' ||
      kind==='asr_transcribe' || requiresDevice && recordKinds.has(kind) && kind!=='record_read';
    if(Object.keys(input).sort().join(',')!=='action_name,activity_key,args,kind'||!kinds.includes(kind)||
      operation==='record'&&!recordKinds.has(kind)||needsLease&&(!acquired||released||unconfirmed||active?.adb.hasUnconfirmedControl()))
      throw Error('registered_workflow_capability_grant');
    if(!callers.has(activityKey)){
      const caller=await deps.createCapabilityCaller({profile,run,activityKey,context,kinds,signal});
      callers.set(activityKey,caller);
    }
    await verify();
    return callers.get(activityKey).call({kind,action_name,args});
  }

  async function closeAdb() {
    if(!active)return;
    const {adb}=active;
    await adb.close();
    unconfirmed ||= adb.hasUnconfirmedControl();
    active=undefined;
  }

  async function dispatch(operation,input) {
    signal?.throwIfAborted();
    await verify();
    const activityKey=input.activity_key;
    const businessCall=operation==='invoke'||operation==='record';
    if(typeof activityKey!=='string'||!Object.hasOwn(activities,activityKey)||(!businessCall&&Object.keys(input).length!==1))
      throw Error('registered_workflow_activity_required');
    if(businessCall)return invoke(operation,activityKey,input);
    const identity={task_id:run.task_id,run_id:run.run_id,activity_key:activityKey,action_id:randomBytes(6).toString('hex')};
    const capability=kind=>deps.loadCapability({cwd:profile.cwd,identity,activityKey,kind,context,role:'tools'});
    switch(operation){
    case 'lease_acquire': {
      if(released||unconfirmed)throw Error('registered_workflow_lease_closed');
      const {binding}=await capability('phone_preflight');
      if(!device){
        const resource=binding.resource?.context;
        if(!profile.files[nativeAdbEntry]||!resource?.adb_serial||!resource.adb_host_config)
          throw Error('registered_workflow_device_unbound');
        device={entry:nativeAdbEntry,access:'control'};
      }
      await deps.preparePhoneEpoch(binding);
      await deps.acquirePhoneLease(binding,deps.phoneHost(binding));
      acquired=true;
      return {outcome:'acquired'};
    }
    case 'open_adb': {
      const spec=device;
      if(!acquired||released||!spec)throw Error('registered_workflow_adb_grant');
      if(active?.activityKey!==activityKey){
        await closeAdb();
        if(unconfirmed)throw Error('registered_workflow_control_unconfirmed');
        const workDir=mkdtempSync(path.join(directory,'adb-'));
        const hostTools={cwd:profile.cwd,files:profile.files,deadline_ms:run.deadline_ms};
        const adb=await bindDevice({spec,hostTools,identity,context,workDir});
        active={activityKey,adb};
        await verify();
      }
      return {adb_server_socket:'localfilesystem:'+active.adb.socketPath,serial:active.adb.serial,
        ...(active.adb.evidenceReceipt?{observation_receipt:active.adb.evidenceReceipt}:{}),
        ...(active.adb.controlReceipt?{control_receipt:active.adb.controlReceipt}:{}),
        ...(active.adb.allowPaste?{native_paste:true}:{})};
    }
    case 'lease_release': {
      const {binding}=await capability('phone_release');
      await closeAdb();
      if(unconfirmed)throw Error('registered_workflow_control_unconfirmed');
      await verify();
      const reply=await deps.releasePhoneLease(binding,deps.phoneHost(binding));
      released=true;
      return {outcome:reply.outcome};
    }
    default: throw Error('registered_workflow_operation_denied');
    }
  }

  async function call(operation,input) {
    const key=input?.activity_key;
    if(!Object.hasOwn(activities,key))throw Error('registered_workflow_activity_required');
    if(operation==='check_start'||operation==='check_end'){
      signal?.throwIfAborted();
      await verify();
      if(operation==='check_end' && active?.activityKey===key){
        await closeAdb();
        if(unconfirmed)throw Error('registered_workflow_control_unconfirmed');
      }
      return checks.check(operation==='check_end'?'end':'start',input);
    }
    const business=operation==='record'||operation==='invoke';
    const kind=business?input.kind:operation;
    if(!(business?tools.includes(kind):['lease_acquire','lease_release','open_adb'].includes(kind)))
      throw Error('registered_workflow_operation_denied');
    checks.invalidate(key);
    const {observation_id}=ledger.beginObservation({activity_key:key,kind,phase:'tool'});
    let reply;
    try { reply=await dispatch(operation,input); }
    catch(error){
      ledger.endObservation(observation_id,{status:'unknown'});
      throw error;
    }
    const status=!business?'completed':reply?.state!=='terminal'?'unknown':reply.exit_code===0?'completed':'failed';
    ledger.endObservation(observation_id,{status,...(typeof reply?.evidence_ref==='string'?{evidence_ref:reply.evidence_ref}:{})});
    return reply;
  }

  const ipc=await serveStandaloneSkillTools({directory,call});
  return {resources:{registered_activity:{connection_file:ipc.connectionPath,
    client:path.join(profile.cwd,'services/phone-adb-controller/standalone-skill-ipc.mjs'),allowed_tools:allowedTools,
    record_resources:Object.fromEntries(Object.entries(profile.registered_activity?.record_stores??{}).map(
      ([name,store])=>[name,{operations:store.operations,stores:Object.keys(store.by_store??{})}])),
    activity_acceptance:{before:'每项 Activity 开始前调用 check_start，传 {activity_key}。判定通过后执行该项 Skill。',
      after:'调用 check_end，传 {activity_key,outputs,handoff}。outputs 为该项真实业务交件，handoff 为本单证据。根据独立 Checker 的 verdict 交接下一项或报告受阻，收尾仍按 Skill 执行。'},
    record_resource_input:{record_resource:'资源名',payload:'原调用的业务对象'}}},async close(){
    try{await ipc.close();}finally{await closeAdb();}
  }};
}
