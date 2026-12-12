import fs from 'node:fs';
import path from 'node:path';
import {homedir} from 'node:os';
import {isIPv4} from 'node:net';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {pathToFileURL} from 'node:url';
import {digest,durableFile,name,need,privateDirectory,readLocalFile,runRoot} from './registered-phone-evidence.mjs';

const exec=promisify(execFile);
const leaseFile=b=>path.join(runRoot(b),'lease.json');
const owner=b=>'registered-'+name(b.run_id);
const evidenceCommands=new Set(['ui-tree-once','snapshot-evidence','text-input','text-input-visual']);
const singleLeafCommands=new Set(['ui-tree-once','snapshot-evidence','tap','back','input-ime-observe']);

function assets(c) {
  for(const key of ['phone_controller','phone_registry','adb_host_config','python']){
    const bytes=readLocalFile(c[key],32*1024**2);
    need(/^[a-f0-9]{64}$/.test(c[key+'_sha256'])&&digest(bytes)===c[key+'_sha256'],'HOST_ASSET');
  }
}
export function phoneHost(binding,{leaseReadOnly=false,ordinaryActivity=false}={}) {
  const context=binding.resource.context;
  need(context.transport==='local' && path.isAbsolute(context.runtime_root) &&
    path.dirname(context.phone_controller)===context.runtime_root,'HOST');
  name(context.profile); name(binding.run_id);name(binding.task_id);
  assets(context);
  const env={HOME:homedir(),PATH:'/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin',
    LANG:'en_US.UTF-8',DOUYIN_PHONE_REGISTRY:context.phone_registry,
    DOUYIN_PYTHON_BIN:context.python,ZJ_ADB_HOST_CONFIG:context.adb_host_config,
    PYTHONDONTWRITEBYTECODE:'1',DOUYIN_REGISTERED_GUARD:'1'};
  if(binding.business?.observation_mode==='vision_only')env.DOUYIN_OBSERVATION_MODE='vision_only';
  let managedObservation=false, managedLocator;
  if(context.adb_epoch){
    const dir=binding.run_directory;
    need(path.isAbsolute(dir??'') && path.basename(dir)===binding.run_id,'EPOCH_RUN');
    privateDirectory(dir);
    const definitionPath=path.join(dir,'run-definition.json');
    if(!leaseReadOnly||fs.existsSync(definitionPath)){
      const definition=JSON.parse(readLocalFile(definitionPath,4*1024**2));
      need(definition.foundation_worker?.task_id===binding.task_id && definition.foundation_worker?.run_id===binding.run_id,'EPOCH_IDENTITY');
      const scope=definition.phone_scope;
      if(!leaseReadOnly)need(scope&&typeof scope==='object','EPOCH_SCOPE');
      managedObservation=!leaseReadOnly && scope?.policy?.schema_version===2 && scope.policy.transport==='tcp' &&
        scope.policy_binding?.policy_path===context.adb_host_config && scope.policy_binding.policy_sha256===context.adb_host_config_sha256;
      const fence=scope?.policy_binding?.epoch_fence;
      if(ordinaryActivity && managedObservation && scope.serial===context.serial && scope.profile===context.profile &&
        fence?.epoch_id && fence.epoch_id===context.adb_epoch.epoch_id &&
        /^[a-f0-9]{64}$/.test(fence.sha256??'') && fence.sha256===context.adb_epoch.record_sha256){
        const endpoint=typeof context.adb_serial==='string' && /^([^:]+):([1-9][0-9]{0,4})$/.exec(context.adb_serial);
        if(endpoint && isIPv4(endpoint[1]) && Number(endpoint[2])<=65535)managedLocator=context.adb_serial;
      }
    }
    if(!leaseReadOnly)env.WFR_RUN_DIR=dir;
  }
  // 每次回执都从这一任务专属的采集目录取原件。
  const captureRoot=privateDirectory(path.join(runRoot(binding),'capture'),true);
  env.DOUYIN_PHONE_TMP_ROOT=captureRoot;
  const evidenceBase=privateDirectory(path.join(captureRoot,'evidence'),true);
  const evidenceRoot=privateDirectory(path.join(evidenceBase,context.profile),true);
  const call=async(argv,guarded=true,cleanup=false,options={})=>{
    if(leaseReadOnly)need(argv.length===1&&argv[0]==='lock-status'&&!guarded&&cleanup&&!Object.keys(options).length,'LOCK_STATUS_SCOPE');
    const budget=(cleanup?binding.cleanup_deadline_ms:binding.deadline_ms)-Date.now();
    need(Number.isFinite(budget)&&budget>0,'DEADLINE');
    const callEnv={...env};
    if(guarded && managedObservation && evidenceCommands.has(argv[0])){
      callEnv.DOUYIN_MANAGED_NATIVE_UI='1';
      callEnv.DOUYIN_MANAGED_PNG_CAPTURE='1';
    }
    if(guarded && !cleanup && managedLocator && singleLeafCommands.has(argv[0])){
      callEnv.WFR_REGISTERED_ADB_LOCATOR=managedLocator;
    }
    if(['text-input-visual','open-self-tab-visual'].includes(argv[0])){
      need(guarded,'VISUAL_MODE_SCOPE');
      callEnv.DOUYIN_OBSERVATION_MODE='vision_only';
    }
    if(argv[0]==='open-self-tab'){
      const helper='registered-self-tab.py',pin=context.verification?.runtime_sha256?.[helper];
      need(/^[a-f0-9]{64}$/.test(pin??'') && digest(readLocalFile(path.join(context.runtime_root,helper),65536))===pin,'SELF_TAB_SOURCE');
    }
    if(options.outwardDeadlineMs!==undefined){
      const deadline=options.outwardDeadlineMs;
      need(Number.isSafeInteger(deadline) && deadline>Date.now() && deadline<=binding.deadline_ms &&
        guarded && argv[0]==='tap-evidence' && argv.at(-2)==='--outward' && argv.at(-1)==='dm','OUTWARD_DEADLINE');
      const focus=options.outwardForeground;
      need(typeof focus==='string' && /^foreground=.{1,1500}$/.test(focus) && !/[\r\n\x00]/.test(focus),'OUTWARD_FOREGROUND');
      callEnv.DOUYIN_OUTWARD_FOREGROUND=focus;
      if(binding.business.observation_mode==='vision_only'||options.outwardScreenSha256!==undefined){
        need(/^[a-f0-9]{64}$/.test(options.outwardScreenSha256??''),'OUTWARD_SCREEN');
        callEnv.DOUYIN_OBSERVATION_MODE='vision_only';
        callEnv.DOUYIN_OUTWARD_SCREEN_SHA256=options.outwardScreenSha256;
      }
      await requirePhoneLease(binding);
      callEnv.DOUYIN_OUTWARD_DEADLINE_MS=String(deadline);
    }
    try{
      const {stdout}=await exec(context.phone_controller,['--profile',context.profile,...(guarded?['--lock-owner',owner(binding)]:[]),...argv],
        {env:callEnv,encoding:'utf8',maxBuffer:1024*1024,timeout:Math.min(budget,420000),killSignal:'SIGTERM'});
      return stdout.trim();
    }catch(error){
      // 不把凭据、正文或完整命令线路投回模型。保留控制器的错误阶段。
      const stderr=String(error.stderr??'').slice(-2048);
      const reason=error.code===124 && stderr.includes('guarded command timeout:')?'GUARDED_TIMEOUT':
        stderr.match(/(?:ADB_|PHONE_|FENCE_|EPOCH_|RECORD_)[A-Z0-9_]{2,90}/)?.[0];
      throw Error('REGISTERED_PHONE_CONTROLLER_'+(reason??(error.killed?'DEADLINE':'FAILED')));
    }
  };
  return {context,owner:owner(binding),evidenceRoot,controller:(argv,options)=>call(argv,true,false,options),call};
}
async function brain(binding,route,body,deadline) {
  const remaining=deadline===undefined?8000:Math.min(8000,deadline-Date.now());
  need(remaining>0,'DEADLINE');
  const file=binding.resource.context.credentials.brain;
  const stat=fs.lstatSync(file);
  need((stat.mode&0o077)===0,'CREDENTIAL_MODE');
  const raw=readLocalFile(file,16384).toString('utf8').split(/\r?\n/).find(row=>/^(BRAIN_INTERNAL_TOKEN|CECELIA_INTERNAL_TOKEN)=/.test(row));
  need(raw,'CREDENTIAL');
  const token=raw.slice(raw.indexOf('=')+1).replace(/^(['"])(.*)\1$/,'$2');
  const reply=await fetch('http://127.0.0.1:5221/api/brain'+route,{
    method:body?'POST':'GET',redirect:'error',headers:{'X-Internal-Token':token,'Authorization':'Bearer '+token,'Content-Type':'application/json'},
    ...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(remaining)});
  need(reply.ok,'BRAIN_HTTP_'+reply.status);
  return await reply.json();
}
const central=(binding,operation,body,deadline)=>brain(binding,'/device-locks'+operation,body,deadline);
export async function preparePhoneEpoch(binding) {
  const c=binding.resource.context;
  if(!c.adb_epoch)return;
  const run=binding.kernel_run,dir=binding.run_directory;
  need(run?.task_id===binding.task_id&&run.run_id===binding.run_id&&path.basename(dir)===run.run_id,'EPOCH_RUN');
  const pins=c.verification?.runtime_sha256;
  const entry='foundation-epoch-run.mjs';
  need(Object.hasOwn(pins??{},entry)&&Object.hasOwn(pins,'device-epoch-fence-admission.mjs'),'EPOCH_SOURCE');
  for(const [key,expected] of Object.entries(pins)){
    need(/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/.test(key)&&!key.split('/').includes('..')&&
      digest(readLocalFile(path.join(c.runtime_root,key),64*1024**2))===expected,'EPOCH_SOURCE');
  }
  const allowed=new Set(['/tasks/'+run.task_id,'/runs/'+run.run_id+'/definition']);
  const {freezeFoundationEpochRun}=await import(pathToFileURL(path.join(c.runtime_root,entry)));
  return await freezeFoundationEpochRun({runDirectory:dir,run,context:c,read:route=>{
    need(allowed.has(route),'EPOCH_AUTHORITY_ROUTE');
    return brain(binding,route);
  }});
}
async function centralState(binding,deadline) {
  const data=await central(binding,'',undefined,deadline);
  const rows=data.locks?.filter(item=>item.device_name===binding.resource.context.serial);
  need(data.success===true&&rows?.length===1,'CENTRAL_READBACK');
  return rows[0];
}
export async function inspectCentralLease(binding,activityKey) {
  const run=binding.kernel_run;
  const activity=run?.contract?.activities.find(item=>item.key===activityKey);
  need(run?.task_id===binding.task_id&&run?.run_id===binding.run_id&&run.deadline_ms===binding.deadline_ms&&
    run.cleanup_deadline_ms===binding.cleanup_deadline_ms&&['source','per_item','finalize'].includes(activity?.runtime?.phase),'CENTRAL_FACT_SCOPE');
  const deadline=activity.runtime.phase==='finalize'?(run.cleanup_deadline_ms??run.deadline_ms):run.deadline_ms;
  need(Number.isSafeInteger(deadline)&&deadline>Date.now(),'DEADLINE');
  const {device_name,locked_by,lease_version,expires_at,expired}=await centralState(binding,deadline);
  need(Date.now()<deadline,'DEADLINE');
  const versionValid=typeof lease_version==='string'?/^[0-9]+$/.test(lease_version):
    Number.isSafeInteger(lease_version)&&lease_version>=0;
  const ownerValid=locked_by===null?expires_at===null:typeof locked_by==='string'&&locked_by.length>0&&
    typeof expires_at==='string'&&Number.isFinite(Date.parse(expires_at));
  need(versionValid&&ownerValid,'CENTRAL_READBACK');
  return {device_name,locked_by,lease_version,expires_at,...(typeof expired==='boolean'?{expired}:{}),
    task_id:binding.task_id,run_id:binding.run_id};
}
export async function inspectLease(binding,host=phoneHost(binding,{leaseReadOnly:true})) {
  const [centralRow,local]=await Promise.all([centralState(binding),host.call(['lock-status'],false,true)]);
  return {central_owner:centralRow.locked_by,central_version:centralRow.lease_version??null,expires_at:centralRow.expires_at,local,
    local_owner:/(?:^| )owner=([^ ]+)/.exec(local)?.[1]??null,
    profile:host.context.profile,serial:host.context.serial,expected_local_owner:host.owner};
}
function ourReceipt(binding){
  const receipt=JSON.parse(readLocalFile(leaseFile(binding),4096));
  need(receipt.task_id===binding.task_id&&receipt.run_id===binding.run_id&&receipt.serial===binding.resource.context.serial,'LEASE_IDENTITY');
  return receipt;
}
function requireLocalAcquireAck(output,host){
  const lines=output.split('\n');
  if(lines[0]==='run_claim=recorded owner='+host.owner)lines.shift();
  need(lines.shift()==='lock=acquired owner='+host.owner&&lines.length<=1,'LOCAL_ACQUIRE');
  if(lines.length){
    const evidenceId=host.owner+'-lock-acquire';
    const evidence=path.join(host.evidenceRoot,evidenceId+'.json');
    need(lines[0]==='lock_evidence_id='+evidenceId+' lock_evidence='+evidence+' readback_state=held','LOCAL_ACQUIRE');
  }
}
function requireLocalRenewAck(output,expectedOwner){
  const prefix='lock=refreshed owner='+expectedOwner+' ttl=';
  need(output.startsWith(prefix)&&/^[1-9][0-9]*s$/.test(output.slice(prefix.length)),'LOCAL_RENEW');
}
const refreshFile=b=>path.join(runRoot(b),'local-refresh.json');
function markLocalLease(binding){
  const target=refreshFile(binding),temp=target+'.'+process.pid;
  durableFile(temp,JSON.stringify({owner:owner(binding),time:Date.now()}));
  fs.renameSync(temp,target);
}
export async function requirePhoneLease(binding,host) {
  const receipt=ourReceipt(binding),current=await centralState(binding);
  need(current.locked_by===binding.task_id && Date.parse(current.expires_at)>Date.now()+1000 &&
    (!receipt.lease_version||current.lease_version===receipt.lease_version),'LEASE_CHANGED');
  if(!host || !fs.existsSync(refreshFile(binding)))return;
  const stamp=JSON.parse(readLocalFile(refreshFile(binding),1024));
  need(stamp.owner===host.owner&&Number.isSafeInteger(stamp.time)&&stamp.time<=Date.now(),'LEASE_CLOCK');
  // 现有真机 guard 保留 1000 秒收尾窗口。只在长运行接近这一界限前续本人租约。
  if(Date.now()-stamp.time>300000){
    const state=await host.call(['lock-status'],false);
    need(state.startsWith('lock=held owner='+host.owner+' '),'LOCAL_RENEW');
    const ack=await host.call(['lock-refresh',host.owner],false);
    requireLocalRenewAck(ack,host.owner);
    markLocalLease(binding);
  }
}
const intentFile=b=>path.join(runRoot(b),'lease-attempt.json');
const releasedFile=b=>path.join(runRoot(b),'lease-released.json');

function receipt(binding,lock){
  const value={task_id:binding.task_id,run_id:binding.run_id,serial:binding.resource.context.serial,lease_version:lock.lease_version??null};
  durableFile(leaseFile(binding),JSON.stringify(value));return value;
}
async function recoverCentral(binding,row){
  const intent=JSON.parse(readLocalFile(intentFile(binding),4096));
  need(intent.task_id===binding.task_id&&intent.run_id===binding.run_id&&intent.serial===row.device_name,'LEASE_INTENT');
  const response=await brain(binding,'/tasks/'+binding.task_id),task=response.task??response;
  need(task.id===binding.task_id&&task.result?.foundation_runner?.run_id===binding.run_id &&
    row.locked_by===binding.task_id&&Date.parse(row.expires_at)>Date.now(),'CENTRAL_RECOVERY');
  return receipt(binding,row);
}
export async function acquirePhoneLease(binding,host){
  need(!fs.existsSync(releasedFile(binding)),'LEASE_RELEASED');
  if(!fs.existsSync(leaseFile(binding))){
    const before=await centralState(binding);
    const attempted=fs.existsSync(intentFile(binding));
    if(before.locked_by===binding.task_id && Date.parse(before.expires_at)>Date.now()){
      need(attempted,'CENTRAL_ALREADY_HELD');await recoverCentral(binding,before);
    }else{
      need(!before.locked_by||Date.parse(before.expires_at)<=Date.now(),'CENTRAL_BUSY');
      const ttl=Math.max(5,Math.ceil((binding.cleanup_deadline_ms-Date.now())/60000)+2);
      need(ttl<=1440,'LEASE_DURATION');
      if(!attempted)durableFile(intentFile(binding),JSON.stringify({task_id:binding.task_id,run_id:binding.run_id,serial:host.context.serial}));
      const ack=await central(binding,'/acquire',{device_name:host.context.serial,locked_by:binding.task_id,ttl_minutes:ttl});
      need(ack.acquired===true&&ack.lock?.locked_by===binding.task_id&&ack.lock.device_name===host.context.serial,'CENTRAL_ACQUIRE');
      receipt(binding,ack.lock);
    }
  }
  await requirePhoneLease(binding,host);
  const local=await host.call(['lock-status'],false);
  if(local.startsWith('lock=held owner='+host.owner+' ')){
    if(!fs.existsSync(refreshFile(binding))){
      const ack=await host.call(['lock-refresh',host.owner],false);
      requireLocalRenewAck(ack,host.owner);
      markLocalLease(binding);
    }
    return;
  }
  need(local==='lock=free','LOCAL_BUSY');
  const result=await host.call(['lock-acquire-new',host.owner],false);
  requireLocalAcquireAck(result,host);
  markLocalLease(binding);
}
export async function releasePhoneLease(binding,host) {
  const before=await inspectLease(binding,host);
  let original=fs.existsSync(leaseFile(binding))?ourReceipt(binding):null;
  if(!original && before.central_owner===binding.task_id && fs.existsSync(intentFile(binding)))
    original=await recoverCentral(binding,await centralState(binding));
  if(!original){
    need(before.local_owner!==host.owner,'UNTRACKED_LOCAL_LEASE');
    return {...before,outcome:'no_resources_acquired'};
  }
  if(before.local_owner===host.owner) await host.call(['lock-release-exact',host.owner],false,true);
  if(before.central_owner===binding.task_id){
    need(!original.lease_version||before.central_version===original.lease_version,'CENTRAL_RELEASE_VERSION');
    const result=await central(binding,'/release',{device_name:host.context.serial,locked_by:binding.task_id,
      ...(original.lease_version?{expected_lease_version:original.lease_version}:{})});
    need(result.success===true&&result.released?.locked_by===null,'CENTRAL_RELEASE');
  }
  const after=await inspectLease(binding,host);
  need(after.local_owner!==host.owner && after.central_owner!==binding.task_id,'RELEASE_READBACK');
  if(!fs.existsSync(releasedFile(binding)))durableFile(releasedFile(binding),JSON.stringify({task_id:binding.task_id,run_id:binding.run_id}));
  return {...after,outcome:'released'};
}
