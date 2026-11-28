// 独立Skill工具宿主；只管理资源和单步工具，不执行业务循环或启动模型。
import {join,dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {readFileSync,writeFileSync,appendFileSync,mkdirSync,realpathSync,lstatSync,openSync,closeSync,fsyncSync,constants} from 'node:fs';
import {createRequire} from 'node:module';
import {userInfo} from 'node:os';
import {readFrozen,digest} from './runtime-definition.mjs';
import {standaloneScope,standaloneTaskProjectionMatches,standaloneExecutionContextMatches,standaloneHostProofPaths,createStandaloneHostProof} from './standalone-skill-authority.mjs';
import {readBrain,readOldDaemon} from './device-epoch-fence-review.mjs';
import {hostOperation,parseDeviceInventory} from './device-epoch-fence-transport.mjs';
import {randomUUID} from 'node:crypto';
import {readStandaloneProducerHandoff} from './standalone-collection-origin.mjs';
import {createVideoAuthorReader} from './standalone-video-author.mjs';
import {canAuthorizeNativeFrame,readBoundAdbDaemon} from './device-epoch-fence-admission.mjs';
import {createCentralDeviceLease} from './central-device-lease.mjs';
import {startCollectionLeafProducer} from './collection-leaf-producer.mjs';
import {execInput,createRpc,safeExecutionDiagnostic} from './leadgen-client.mjs';
import {createStandaloneSkillTools} from './standalone-skill-tools.mjs';
import {createStandaloneScoringTools} from './standalone-scoring-tools.mjs';
import {createBoundStandaloneOutreach} from './standalone-outreach-tools.mjs';
import {createStandaloneCollectionTools} from './standalone-collection-tools.mjs';
import {createStandaloneQualificationEvidenceReader} from './standalone-qualification-preparation.mjs';
import {createStandaloneCommentObserver} from './standalone-comment-observer.mjs';
import {serveStandaloneSkillTools,callStandaloneSkillTool,requestsAtomicVideoLink,atomicVideoLinkTimeoutMs} from './standalone-skill-ipc.mjs';
const here=dirname(fileURLToPath(import.meta.url));
const fail=c=>{throw Object.assign(Error('STANDALONE_NATIVE_'+c),{code:'STANDALONE_NATIVE_'+c});};
export async function readStandaloneCallRegistry({root,environment,serial,deadlineMs,execute,now=Date.now}){
 const remaining=deadlineMs-now();
 if(remaining<=0)fail('WORK_DEADLINE');
 const reject=reason=>{
  const code='STANDALONE_COLLECTION_'+reason;
  throw Object.assign(Error(code),{code});
 };
 // The wrapper returns only after both its ADB leaves and the host's final
 // device-identity check. Bound the complete action by the frozen run deadline.
 const args=['-H','127.0.0.1','-P',environment.DOUYIN_ADB_PORT,'-s',serial,'shell','dumpsys','telephony.registry'];
 let output;
 try{
  output=await execute(join(root,'adb-managed-client.py'),args,{env:environment,timeoutMs:Math.min(360000,remaining)});
 }catch(error){
  reject(error?.message==='EXECUTION_DEADLINE'?'DEVICE_CONTEXT_TIMEOUT':'DEVICE_CONTEXT');
 }
 const callStates=[...(output.stdout??'').matchAll(/mCallState=(\d+)/g)].map(match=>match[1]);
 if(output.code!==0||callStates.length===0||callStates.some(state=>state!=='0'))reject('DEVICE_CONTEXT');
}

export function createStandalonePhoneProvider({root,environment,frozen,execute=execInput,isCleanup=()=>false,beforeCommand}){
 const fixed=frozen.agent_input;
 return async function invoke({command,args,profile,owner,playback,verifyAccountOnly}){
  if(profile!==fixed.profile||owner!==fixed.run_tag)fail('SCOPE');
  const resolveLink=requestsAtomicVideoLink({command,args});
  const managedCollection=playback==='continuous_identity'&&fixed.workflow_key==='douyin_video_processing';
  if(resolveLink&&(!managedCollection||isCleanup()))fail('SCOPE');
  const managedOutreach=command==='private-message-send';
  if(managedOutreach&&(fixed.workflow_key!=='douyin_lead_outreach'||isCleanup()))fail('SCOPE');
  const call=async(op,values=[])=>{
   const cleanup=isCleanup(),phaseDeadline=frozen.standalone_skill?.[cleanup?'cleanup_deadline_ms':'deadline_ms'];
   if(beforeCommand)await beforeCommand(cleanup);
   const limit=resolveLink?atomicVideoLinkTimeoutMs:360_000;
   const remaining=phaseDeadline===undefined?limit:phaseDeadline-Date.now();
   if(remaining<=0)fail(cleanup?'CLEANUP_DEADLINE':'WORK_DEADLINE');
   let env=environment;
   if(Object.hasOwn(env,'DOUYIN_MANAGED_CURRENT_VIDEO_LINK')||Object.hasOwn(env,'DOUYIN_MANAGED_OUTREACH')){
    env={...env};
    delete env.DOUYIN_MANAGED_CURRENT_VIDEO_LINK;
    delete env.DOUYIN_MANAGED_OUTREACH;
   }
   if(managedOutreach)env={...env,DOUYIN_MANAGED_OUTREACH:'1'};
   if(managedCollection){
    if(op==='open-video')env={...env,DOUYIN_DETAIL_PLAYBACK:playback};
    if(op==='current-video-link'||resolveLink)env={...env,DOUYIN_DETAIL_PLAYBACK:playback,DOUYIN_MANAGED_CURRENT_VIDEO_LINK:'1'};
   }
   if(op==='open-video')env={...env,DOUYIN_MANAGED_VIDEO_OPEN:'1'};
   const result=await execute(join(root,'douyin-phone-adb'),['--profile',profile,'--lock-owner',owner,op,...values.map(String)],{env,timeoutMs:Math.min(limit,remaining)});
   if(op==='detail-restored'&&result.code===1&&result.stdout.trim()==='detail_restored=0')return result;
   if(result.code!==0)throw Object.assign(Error('STANDALONE_NATIVE_COMMAND'),{code:'STANDALONE_NATIVE_COMMAND',controller_exit_code:result.code,diagnostic:{stdout:safeExecutionDiagnostic(result.stdout,environment).slice(-4000),stderr:safeExecutionDiagnostic(result.stderr,environment).slice(-4000)}});return result;
  };
  if(command==='open-search-card'){
   const [index,evidence]=args,grid=await call('search-video-cards',[evidence+'-grid']);
   if(!/^video_tab=1$/m.test(grid.stdout)||!/^loading=0$/m.test(grid.stdout))fail('CARD');
   const rows=grid.stdout.split('\n').map(v=>v.split('\t')).filter(v=>/^\d+$/.test(v[0])&&/^\d+$/.test(v[1])&&v.length>=4&&v[3].trim());
   const row=rows[index];if(!row)fail('CARD');
   await call('tap-evidence',[row[0],row[1],evidence+'-open','800']);
   const result=await call('current-video-link',[evidence+'-link',frozen.standalone_skill?.scope?.approved_keywords?.[0]??'']);
   if(!/^content_type=video$/m.test(result.stdout)||!/^video_id=\d{16,24}$/m.test(result.stdout))fail('CARD_IDENTITY');
   return {...result,card:{title:row[3],author:row[4]??'',duration:row[2]??''}};
  }
  if(command==='open-app'&&fixed.workflow_key==='douyin_video_processing'&&args.length===0){
   const result=await call(command,['--foreground-only']);
   if(result.stdout?.trim()==='open_app=foreground_timeout')fail('APP_FOREGROUND_TIMEOUT');
   if(result.stdout?.trim()!=='open_app=app_foreground')fail('COMMAND');
   return result;
  }
  const collection=fixed.workflow_key==='douyin_video_processing';
  const collectionAccount=collection&&command==='account-current';
  const accountMode=verifyAccountOnly?'--verify-own-profile':'--single-dump';
  const result=await call(command,collectionAccount?[...args,accountMode]:args);
  if(command==='account-current'){
   if(collectionAccount&&['account_status=visual_required','account_status=own_profile_unverified'].includes(result.stdout.trim()))return result;
   const accounts=[...result.stdout.matchAll(/^douyin_id=(.+)$/gm)].map(m=>m[1]);
   if(accounts.length!==1||accounts[0]!==(frozen.discovery_phone_scope??frozen.collection_phone_scope??frozen.outreach_phone_scope)?.expected_account)fail('ACCOUNT');
  }
  return result;
 };
}

// 每台执行机对真实run只允许一份宿主；换目录不能重置未知提交或资源账。
function present(path){try{lstatSync(path);return true;}catch(error){if(error.code==='ENOENT')return false;throw error;}}
function syncDirectory(path,sync=fsyncSync){const fd=openSync(path,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);try{sync(fd);}finally{closeSync(fd);}}
export function claimStandaloneHost({runId,runDirectory,frozen,registry}){
 if(!/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(runId)||resolve(runDirectory)!==runDirectory)fail('HOST_SCOPE');
 const declared=frozen?standaloneHostProofPaths(frozen):null;
 registry??=declared?.directory??join(userInfo().homedir,'.local/state/zenithjoy/standalone-skill-hosts');
 if(resolve(registry)!==registry||frozen&&frozen.standalone_skill.run_id!==runId)fail('HOST_SCOPE');
 mkdirSync(registry,{recursive:true,mode:0o700});const stat=lstatSync(registry);
 if(!stat.isDirectory()||stat.isSymbolicLink()||stat.uid!==process.getuid()||(stat.mode&0o777)!==0o700||realpathSync(registry)!==registry)fail('HOST_SCOPE');
 if(present(join(registry,runId+'.unknown.json')))fail('HOST_REVOKED');
 // 无frozen的旧测试仅测O_EXCL围栏；其记录不符合host proof，真实admission永不接受。
 const record=frozen?createStandaloneHostProof({frozen,runDirectory}):{protocol:'standalone-skill-host-fence-test/v0',run_id:runId,run_directory:runDirectory,pid:process.pid};
 const path=join(registry,runId+'.json');let fd;
 try{fd=openSync(path,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);}catch(error){if(error.code==='EEXIST')fail('HOST_ALREADY_STARTED');throw error;}
 try{writeFileSync(fd,JSON.stringify(record)+'\n');fsyncSync(fd);}finally{closeSync(fd);}syncDirectory(registry);return path;
}

export async function verifyStandaloneBootstrap({frozen,scope,read=readBrain}){
 const p=frozen.standalone_skill;
 const [value,definition,reconciliation]=await Promise.all([read('/api/brain/tasks/'+p.task_id),read('/api/brain/runs/'+p.run_id+'/definition'),read('/api/brain/runs/'+p.run_id+'/reconciliation')]);
 const task=value.task??value,b=definition.binding,r=reconciliation.task_run,links=reconciliation.links;
 if(!standaloneTaskProjectionMatches(task,p,scope)||b?.source_kind!=='internal'||b.id!==p.run_binding.run_binding_id||b.run_id!==p.run_id||b.task_run_id!==p.task_run_id
  ||b.release_id!==frozen.release?.id||b.observation_id!==frozen.deployment?.observation_id||r?.id!==p.task_run_id||r.task_id!==p.task_id||r.run_id!==p.run_id||r.status!=='running'||r.ended_at!==null
  ||!standaloneExecutionContextMatches(r?.context,p,scope)||links?.task_id!==p.task_id||links.task_run_id!==p.task_run_id)fail('BOOTSTRAP');
 return true;
}

async function startStandaloneScoringRuntime({dir,root,frozen,scope,identity,environment,dependencies}){
 const env={...environment,WF_HOME:root,WFR_RUN_DIR:dir,WF_BRAIN_TASK_ID:identity.task_id,WFR_RUN_ID:identity.run_id,WFR_TAG:scope.run_tag,
  WF_BRAIN_WORKFLOW:scope.workflow_key,LEADGEN_LINE:scope.line,LEADGEN_SOURCE_RUN:scope.source_run};
 if(env.BRAIN_INTERNAL_TOKEN!==process.env.BRAIN_INTERNAL_TOKEN)fail('CREDENTIAL_CONTEXT');
 const bootstrap=dependencies.bootstrap??verifyStandaloneBootstrap;
 await bootstrap({frozen,scope});
 claimStandaloneHost({runId:identity.run_id,runDirectory:dir,frozen,registry:dependencies.hostRegistry});
 let closing=false,closePromise;
 const verify=async()=>{
  if(closing||Date.now()>=identity.deadline_ms)fail('WORK_DEADLINE');
  if(readFrozen(dir).snapshot_sha256!==frozen.snapshot_sha256)fail('FROZEN_DRIFT');
  await bootstrap({frozen,scope});
 };
 const rpc=(dependencies.rpcFactory??createRpc)({frozen,local:true,environment:env,runContext:{run:scope.run_tag,run_id:identity.run_id,profile:scope.profile,line:scope.line}});
 const tools=createStandaloneScoringTools({scope,assertAuthority:verify,rpc:async request=>{
  const remaining=identity.deadline_ms-Date.now();if(remaining<=0)fail('WORK_DEADLINE');
  return rpc(request,{timeoutMs:Math.min(180000,remaining)});
 }});
 const directory=join(dir,'standalone-ipc');mkdirSync(directory,{mode:0o700});
 const ipc=await (dependencies.ipcFactory??serveStandaloneSkillTools)({directory,call:tools.call});
 return {connectionPath:ipc.connectionPath,readEvidence:tools.readEvidence,close:()=>closePromise??=(async()=>{
  closing=true;
  if((await ipc.close())?.ipc_closed!==true)fail('IPC_CLOSE_UNCONFIRMED');
  const receipt={task_id:identity.task_id,run_id:identity.run_id,local_released:true,central_released:true,native_return_unknown:false};
  writeFileSync(join(dir,'standalone-cleanup.json'),JSON.stringify(receipt),{flag:'wx',mode:0o600});
  return receipt;
 })()};
}

// 首次资源取得可用；同目录不恢复未知原生动作。恢复需另行核原执行和持久结果。
export async function startStandaloneSkillRuntime({runDirectory,environment=process.env,dependencies={}}){
 const dir=realpathSync(runDirectory),root=join(dir,'runtime'),frozen=readFrozen(dir),scope=standaloneScope(frozen),identity=frozen.standalone_skill;
 if(dir!==resolve(runDirectory)||realpathSync(root)!==root)fail('DIRECTORY');
 if(scope.workflow_key==='douyin_comment_scoring')return startStandaloneScoringRuntime({dir,root,frozen,scope,identity,environment,dependencies});
 const collection=scope.workflow_key==='douyin_video_processing',outreach=scope.workflow_key==='douyin_lead_outreach';
 if(!collection&&!outreach&&scope.workflow_key!=='douyin_video_discovery')fail('DIRECTORY');
 const phoneScope=outreach?frozen.outreach_phone_scope:collection?frozen.collection_phone_scope:frozen.discovery_phone_scope;
 const env={...environment,WF_HOME:root,WF_DEPLOYMENT_ROOT:root,WFR_RUN_DIR:dir,WF_BRAIN_TASK_ID:identity.task_id,WFR_RUN_ID:identity.run_id,WFR_TAG:scope.run_tag,WFR_ATTEMPT:'a1',P:scope.profile,SERIAL:scope.serial,LEADGEN_LINE:scope.line,LEADGEN_EXECUTION_MODE:'agent',WF_BRAIN_WORKFLOW:scope.workflow_key,
  WF_RUN_START_TS:String(scope.run_start_ts),WF_RUN_MAX_SECONDS:String(scope.run_max_seconds),DOUYIN_PHONE_ADB:join(root,'douyin-phone-adb'),ADB_SERVER_SOCKET:phoneScope.policy.endpoint,DOUYIN_ADB_PORT:String(phoneScope.policy.port??phoneScope.policy.endpoint.split(':').at(-1)),ZJ_EXTERNAL_LEDGER:join(dir,'external-interactions.jsonl')};
 const localUsb=phoneScope.target==='xian-m4'&&phoneScope.policy.schema_version===1
  &&phoneScope.policy.host_id==='xian-m4'&&phoneScope.policy.transport==='usb';
 const usbPolicyPath=localUsb?join(dir,'usb-native-policy.json'):null;
 const usbPolicy=localUsb?JSON.stringify(phoneScope.policy):null;
 if(localUsb){
  if(identity.machine_id!=='xian-mac-m4')fail('PHONE_ROUTE');
  env.ZJ_ADB_HOST_CONFIG=usbPolicyPath;
  env.WFR_COLLECTION_POLICY_FILE=usbPolicyPath;
  delete env.LEADGEN_MMV_DEVICE_RUNTIME;
 }else{
  const policyPath=phoneScope.policy_binding?.policy_path;
  if(typeof policyPath!=='string'||!policyPath)fail('PHONE_ROUTE');
  env.ZJ_ADB_HOST_CONFIG=policyPath;
  env.LEADGEN_MMV_DEVICE_RUNTIME='1';
 }
 if(env.BRAIN_INTERNAL_TOKEN!==process.env.BRAIN_INTERNAL_TOKEN)fail('CREDENTIAL_CONTEXT');
 await (dependencies.bootstrap??verifyStandaloneBootstrap)({frozen,scope});
 if(present(join(dir,'standalone-host-started.json')))fail('HOST_ALREADY_STARTED');
 const hostPath=claimStandaloneHost({runId:identity.run_id,runDirectory:dir,frozen,registry:dependencies.hostRegistry}),unknownPath=hostPath.replace(/\.json$/,'.unknown.json');
 if(localUsb)writeFileSync(usbPolicyPath,usbPolicy,{flag:'wx',mode:0o600});
 let lease,leaf,ipc,collectionTools,outreachTools,local=false,centralHeld=false,centralAttempted=false,unknown=false,revoked=false,revocationFailed=false,closing=false,closingPromise,cleanupActive=false;
 const execute=dependencies.execute??execInput;
 let localRenewAt = Infinity;
 let pendingLocalRenewal;
 // 只准专用测试注入故障；CLI不读取任何此类环境开关。默认失败立即终止专用宿主。
 const revoke=reason=>{
  unknown=true;
  if(revocationFailed)fail('REVOCATION_FAILED');if(revoked)return;
  const sync=dependencies.revocationFsync??fsyncSync;let fd;
  try{
   try{fd=openSync(unknownPath,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);}
   catch(error){if(error.code!=='EEXIST')throw error;syncDirectory(dirname(unknownPath),sync);revoked=true;return;}
   try{writeFileSync(fd,JSON.stringify({protocol:'standalone-skill-host-revocation/v1',task_id:identity.task_id,run_id:identity.run_id,task_run_id:identity.task_run_id,run_binding_id:identity.run_binding.run_binding_id,source_commit:frozen.deployment.source_commit,snapshot_sha256:frozen.snapshot_sha256,pid:process.pid,reason,observed_at:new Date().toISOString()})+'\n');sync(fd);}finally{closeSync(fd);fd=undefined;}
   syncDirectory(dirname(unknownPath),sync);revoked=true;
  }catch{
   revocationFailed=true;
   try{(dependencies.fatal??(code=>process.exit(code)))(70);}finally{fail('REVOCATION_FAILED');}
  }
 };
 // 叶子状态不可读取本身就是原生结果未知，任何调用位置均先撤销全局能力。
 const leafUnknown=()=>{try{return Boolean(leaf?.isReturnUnknown());}catch(error){revoke('LEAF_STATE_UNKNOWN');throw error;}};
 const controller=async(op,args=[],timeoutMs=360000)=>{
  const result=await execute(join(root,'douyin-phone-adb'),['--profile',scope.profile,op,...args],{env,timeoutMs});
  if(result.code!==0)throw Object.assign(Error('STANDALONE_NATIVE_COMMAND'),{code:'STANDALONE_NATIVE_COMMAND',controller_exit_code:result.code});return result;
 };
 const phaseDeadline=cleanup=>cleanup?identity.cleanup_deadline_ms:identity.deadline_ms;
 const checkHost=cleanup=>{
  if(unknown)fail('HOST_REVOKED');if(closing&&!cleanup)fail('CLOSING');
  // 截止前置拒绝尚未调用provider，不因此撤销可用的收尾能力。
  if(Date.now()>=phaseDeadline(cleanup))fail(cleanup?'CLEANUP_DEADLINE':'WORK_DEADLINE');
 };
 const readActiveSnapshot=()=>{
  if(present(unknownPath)){revoke('EXISTING_REVOCATION');fail('HOST_REVOKED');}
  if(leafUnknown()){revoke('LEAF_UNKNOWN');fail('HOST_REVOKED');}
  const actual=readFrozen(dir);if(actual.snapshot_sha256!==frozen.snapshot_sha256)fail('FROZEN_DRIFT');
  return actual;
 };
 let usbDaemon,usbTransport;
 const verifyUsbRoute=async(cleanup)=>{
  const file=lstatSync(usbPolicyPath);
  if(!file.isFile()||file.isSymbolicLink()||file.uid!==process.getuid()||(file.mode&0o777)!==0o600
   ||readFileSync(usbPolicyPath,'utf8')!==usbPolicy)fail('USB_POLICY_CHANGED');
  const endpoint=phoneScope.policy.endpoint,serial=scope.serial;
  const central=await lease.verifyHeld();
  checkHost(cleanup);
  const validLease=c=>c?.device_name===serial&&c.locked_by===identity.task_id
   &&typeof c.lease_version==='string'&&/^[1-9]\d{0,9}$/.test(c.lease_version)
   &&Date.parse(c.expires_at)>Date.now()+1000;
  if(!validLease(central))fail('USB_CENTRAL');
  if(usbTransport&&usbTransport.lease_version!==central.lease_version)fail('USB_LEASE_CHANGED');
  if(!usbDaemon){
   const relative='config/collection-phone-hosts.json',policyPath=join(root,relative);
   const raw=readFileSync(policyPath),expected=frozen.files['runtime/'+relative];
   if(!expected||digest(raw)!==expected)fail('USB_REGISTRY');
   const registry=JSON.parse(raw);
   const rows=registry.hosts?.filter(row=>row.target===phoneScope.target&&row.profile===scope.profile&&
    row.serial===serial&&row.expected_account===phoneScope.expected_account&&row.workflow_keys?.includes(scope.workflow_key));
   if(registry.version!==1||rows?.length!==1||digest(rows[0].policy)!==digest(phoneScope.policy))fail('USB_REGISTRY');
   usbDaemon=(dependencies.captureUsbDaemon??readOldDaemon)({endpoint,policy:phoneScope.policy});
  }
  const verifyDaemon=dependencies.verifyUsbDaemon??readBoundAdbDaemon;
  verifyDaemon(usbDaemon);
  const directory=join(dir,'usb-inventory-'+randomUUID()),target={endpoint,serial};
  mkdirSync(directory,{mode:0o700});
  const result=await (dependencies.readUsbInventory??hostOperation)({operation:'inventory',scope:target,directory,
   checkOperationTime:()=>checkHost(cleanup),readAuthority:async()=>{
    checkHost(cleanup);verifyDaemon(usbDaemon);
    return {scope:target,authorized_action:'inventory',lease_until:central.expires_at};
   }});
  checkHost(cleanup);
  const rechecked=await lease.verifyHeld();
  if(!validLease(rechecked))fail('USB_CENTRAL');
  if(rechecked.lease_version!==central.lease_version)fail('USB_LEASE_CHANGED');
  checkHost(cleanup);verifyDaemon(usbDaemon);
  if(result.wire_complete!==true||result.socket_closed!==true||result.peer_eof!==true||result.pending!==0)fail('USB_INVENTORY');
  const rows=parseDeviceInventory(result.response).filter(row=>row.serial===serial);
  const properties=rows[0]?.properties?.split(/\s+/)??[];
  const ids=properties.filter(v=>/^transport_id:[1-9]\d*$/.test(v));
  const paths=properties.filter(v=>/^usb:[-0-9.]+$/.test(v));
  if(rows.length!==1||rows[0].state!=='device'||ids.length!==1||paths.length!==1)fail('USB_TRANSPORT');
  const current={protocol:'standalone-usb-admission/v1',authorized:true,serial,endpoint,
   transport_id:ids[0].slice(13),usb_path:paths[0].slice(4),daemon_sha256:digest(usbDaemon),lease_version:central.lease_version};
  if(usbTransport&&digest(usbTransport)!==digest(current))fail('USB_TRANSPORT_CHANGED');
  usbTransport??=current;
  if(!validLease(rechecked))fail('USB_CENTRAL');
  return {...usbTransport,lease_expires_at_ms:Date.parse(rechecked.expires_at)};
 };
 const guard=async({cleanup=false}={})=>{
  checkHost(cleanup);
  try{
   const active=readActiveSnapshot();
   if(localUsb)return await verifyUsbRoute(cleanup);
   return await (dependencies.guard??canAuthorizeNativeFrame)({root,frozen:active,env,readBudget:{deadlineMs:phaseDeadline(cleanup)}});
  }catch(error){if(!unknown)revoke('ADMISSION_REJECTED');throw error;}
 };
 const beginLocalVersion=()=>{
  const cleanup=cleanupActive;
  return {deadlineMs:phaseDeadline(cleanup),assertActive(){
   if(cleanup!==cleanupActive)fail('VERSION_PHASE_CHANGED');
   checkHost(cleanup);
   try{readActiveSnapshot();}catch(error){if(!unknown)revoke('ADMISSION_REJECTED');throw error;}
   checkHost(cleanup);
  }};
 };
 // The controller reserves the last 1,000 seconds of its 1,800-second local lease.
 // Renew before starting another operation, outside the controller's own exclusive guard.
 const renewLocalLease = async cleanup => {
  checkHost(cleanup);
  if (Date.now() < localRenewAt) return;
  pendingLocalRenewal ??= (async () => {
   const renewalTimeout = () => {
    const remaining = phaseDeadline(cleanup)-Date.now();
    if (remaining <= 0) fail(cleanup?'CLEANUP_DEADLINE':'WORK_DEADLINE');
    return Math.min(10_000,remaining);
   };
   await lease.verifyHeld();
   checkHost(cleanup);
   const timeout = renewalTimeout();
   const startedAt = Date.now();
   try {
    const response = await controller('lock-refresh',[scope.run_tag],timeout);
    if (response.stdout.trim() !== `lock=refreshed owner=${scope.run_tag} ttl=1800s`) fail('LOCAL_RENEW_READBACK');
    const readback = await controller('lock-status',[],renewalTimeout());
    const status = readback.stdout.trim().split(/ +/);
    if (status.length !== 6 || status[0] !== 'lock=held' || status[1] !== `owner=${scope.run_tag}`
      || !/^age=[0-9]s$/.test(status[2]) || status[3] !== 'stale=false'
      || status[4] !== 'reclaimable=false' || status[5] !== 'ttl=1800s') fail('LOCAL_RENEW_READBACK');
    localRenewAt = startedAt + 400_000;
   } catch (error) {
    revoke('LOCAL_RENEW_UNCONFIRMED');
    throw error;
   }
  })().finally(()=>{pendingLocalRenewal=undefined;});
  await pendingLocalRenewal;
  checkHost(cleanup);
 };
 const close=()=>{
  if(closingPromise)return closingPromise;closing=true;
  return closingPromise=(async()=>{
   if(revocationFailed)fail('REVOCATION_FAILED');let firstError=null,desktop=null,leaves=null;
   const failed=(reason,error)=>{revoke(reason);firstError??=error;};
   if(ipc)try{await ipc.close();}catch(error){failed('IPC_CLOSE_FAILED',error);}
   if(leafUnknown())revoke('LEAF_UNKNOWN');
   if(local&&!unknown){
    cleanupActive=true;
    try{
     if(phoneScope.policy.schema_version===2)writeFileSync(hostPath.replace(/\.json$/,'.cleanup'),digest(readFileSync(hostPath))+'\n',{flag:'wx',mode:0o600});
     await guard({cleanup:true});if(collectionTools)await collectionTools.stopRecording();
     desktop=await createStandalonePhoneProvider({root,environment:env,frozen,execute,isCleanup:()=>true,beforeCommand:renewLocalLease})({command:'return-safe-desktop',args:[],profile:scope.profile,owner:scope.run_tag});
    }catch(error){failed('DESKTOP_UNKNOWN',error);}finally{cleanupActive=false;}
   }
   if(collectionTools&&!unknown)try{await guard({cleanup:true});await collectionTools.releaseOwned();}catch(error){failed('COLLECTION_RELEASE_UNKNOWN',error);}
   if(outreachTools&&!unknown){
    cleanupActive=true;
    try{await guard({cleanup:true});await outreachTools.cleanup();}
    catch(error){failed('OUTREACH_RELEASE_UNKNOWN',error);}
    finally{cleanupActive=false;}
   }
   if(leaf)try{leaves=await leaf.seal();if(!leaves.requests_returned&&!leaves.empty_requests_returned)revoke('LEAF_SEAL_UNKNOWN');}catch(error){failed('LEAF_SEAL_FAILED',error);}
   if(local&&!unknown)try{
    await controller('lock-release-exact',[scope.run_tag]);const status=await controller('lock-status'),states=status.stdout.split('\n').filter(s=>s.startsWith('lock='));if(states.length!==1||states[0]!=='lock=free')fail('RELEASE_READBACK');local=false;
   }catch(error){failed('LOCAL_RELEASE_UNKNOWN',error);}
   let quarantineVerified=false;
   if(local&&unknown){
    try{const status=await controller('lock-quarantine',[scope.run_tag]);quarantineVerified=status.stdout.trim()===`lock=quarantined owner=${scope.run_tag} review_required=true`;if(!quarantineVerified)fail('QUARANTINE_READBACK');}
    catch{revoke('QUARANTINE_UNVERIFIED');fail('QUARANTINE_READBACK');}
   }
   if(!unknown&&centralHeld&&!local)try{await lease.release();centralHeld=false;}catch(error){failed('CENTRAL_RELEASE_UNKNOWN',error);}
   const receipt={task_id:identity.task_id,run_id:identity.run_id,execution_mode:'codex-direct',native_return_unknown:unknown,quarantine_verified:quarantineVerified,local_released:!local,central_released:!centralHeld&&(!centralAttempted||!unknown),desktop:desktop?.stdout??null,leaves};
   try{writeFileSync(join(dir,'standalone-cleanup.json'),JSON.stringify(receipt),{flag:'wx',mode:0o600});}catch(error){failed('CLEANUP_RECEIPT_UNKNOWN',error);}
   if(firstError)throw firstError;return receipt;
  })().catch(error=>{if(!unknown)revoke('CLOSE_UNKNOWN');throw error;});
 };
 try{
  lease=(dependencies.leaseFactory??createCentralDeviceLease)({brainUrl:env.BRAIN_URL||'http://127.0.0.1:5221',token:env.BRAIN_INTERNAL_TOKEN,deviceName:scope.serial,taskId:identity.task_id,runId:identity.run_id,runSeconds:scope.run_max_seconds,pinVersion:localUsb});
  writeFileSync(join(dir,'standalone-host-started.json'),JSON.stringify({task_id:identity.task_id,run_id:identity.run_id,pid:process.pid,started_at:new Date().toISOString()}),{flag:'wx',mode:0o600});
  centralAttempted=true;await lease.acquire();centralHeld=true;
  const acquireStartedAt=Date.now();
  local=true;const acquired=await controller('lock-acquire-new',[scope.run_tag]),acquiredStates=acquired.stdout.split('\n').filter(s=>s.startsWith('lock='));
  if(acquiredStates.length!==1||acquiredStates[0]!==`lock=acquired owner=${scope.run_tag}`)fail('ACQUIRE_READBACK');
  localRenewAt = acquireStartedAt + 400_000;
  await guard();
  leaf=await (dependencies.producerFactory??startCollectionLeafProducer)({
   directory:join(dir,'standalone-leaves'),policy:phoneScope.policy,serial:scope.serial,
   deadlineMs:identity.cleanup_deadline_ms,admissionDeadlineMs:identity.cleanup_deadline_ms,
   env,assertAdmission:()=>guard({cleanup:cleanupActive}),beginLocalVersion,parentEpochAdmission:phoneScope.policy.schema_version===2,parentUsbAdmission:localUsb,
  });Object.assign(env,leaf.env);
  const rpc=(dependencies.rpcFactory??createRpc)({frozen,local:true,environment:env,runContext:{run:scope.run_tag,run_id:identity.run_id,profile:scope.profile,line:scope.line}});
  const invokePhone=createStandalonePhoneProvider({root,environment:env,frozen,execute,isCleanup:()=>cleanupActive,beforeCommand:renewLocalLease}),assertAuthority=()=>guard();
  const phone=collection||outreach?async input=>{
    try{return await invokePhone(input);}
    catch(error){if(input.command==='private-message-send'||error?.code==='STANDALONE_NATIVE_COMMAND'||leafUnknown())revoke('TOOL_RESULT_UNKNOWN');throw error;}
  }:invokePhone;
  const runIdentity={task_id:identity.task_id,run_id:identity.run_id,run_tag:scope.run_tag,workflow:'102'};
  if(collection&&frozen.activity_playbook){
   for(const name of ['native','receipts'])mkdirSync(join(dir,name),{mode:0o700,recursive:true});
  }
  if(collection)collectionTools=createStandaloneCollectionTools({scope,assertAuthority,phone,rpc,evidenceRoot:phoneScope.evidence_root,runDirectory:dir,activityPlaybook:frozen.activity_playbook,
    runIdentity,verifyQualificationProof:frozen.activity_playbook?
      createStandaloneQualificationEvidenceReader({frozen,runDirectory:dir,runIdentity,execute}):undefined,
    readCentralLease:frozen.activity_playbook?()=>lease.verifyHeld():undefined,
    readDeviceContext:frozen.activity_playbook?async()=>{
      const central=await lease.verifyHeld(),localStatus=await controller('lock-status');
      const localLine=localStatus.stdout.split('\n').filter(line=>line.startsWith('lock='));
      if(central.locked_by!==identity.task_id||localLine.length!==1||!localLine[0].startsWith(`lock=held owner=${scope.run_tag} `)){
        const code='STANDALONE_COLLECTION_DEVICE_CONTEXT';
        throw Object.assign(Error(code),{code});
      }
      const snapshot=await phone({command:'preflight',args:[],profile:scope.profile,owner:scope.run_tag});
      await readStandaloneCallRegistry({root,environment:env,serial:scope.serial,deadlineMs:identity.deadline_ms,execute});
      return {device:snapshot.stdout,local_owner:scope.run_tag,central_owner:identity.task_id,central_lease_version:central.lease_version};
    }:undefined,
    readAuthor:frozen.activity_playbook?createVideoAuthorReader({scope,evidenceRoot:phoneScope.evidence_root,runDirectory:dir,
      python:phoneScope.executables?.python,phone,execute}):undefined,
    readSourceHandoff:async candidate=>{
      const read=path=>(dependencies.readBrain??readBrain)(path,{deadlineMs:identity.deadline_ms});
      try{return await readStandaloneProducerHandoff({read,sourceRun:scope.source_run,line:scope.line,company:scope.company,candidate});}
      catch(error){
        const reason=error.message==='UPSTREAM_SOURCE_RESULT'?'SOURCE_NOT_COMPLETED':
          error.message?.startsWith('UPSTREAM_SOURCE_')?'SOURCE_EVIDENCE':'SOURCE_READ_FAILED';
        const code='STANDALONE_COLLECTION_'+reason;
        throw Object.assign(Error(code),{code});
      }
    },
    commentObserver:createStandaloneCommentObserver({scope,evidenceRoot:phoneScope.evidence_root,root,frozen,phone,execute}),
    transcribe:async (audio,expectedSha)=>{
      const key=env.DASHSCOPE_API_KEY;
      if(!key)fail('ASR_CREDENTIAL');
      const {transcribeAudio,ENDPOINT,MODEL}=createRequire(import.meta.url)('./transcribe-qwen-audio.js');
      let receipt;
      const transcript=await transcribeAudio(audio,{apiKey:key,httpPost:async(url,body,credential)=>{
        if(expectedSha){
          const data=body.input.messages[0].content[0].audio.split(',')[1];
          if(digest(Buffer.from(data,'base64'))!==expectedSha)fail('ASR_AUDIO_CHANGED');
        }
        const remaining=identity.deadline_ms-Date.now();
        if(url!==ENDPOINT||remaining<1000)fail('ASR_DEADLINE');
        const response=await fetch(url,{method:'POST',redirect:'error',headers:{
          Authorization:'Bearer '+credential,'Content-Type':'application/json',
        },body:JSON.stringify(body),signal:AbortSignal.timeout(Math.min(75000,remaining))});
        if(!response.ok)fail('ASR_HTTP');
        const result=await response.json();
        receipt={provider:'dashscope',model:MODEL,http_status:response.status,
          request_id:result.request_id??response.headers.get('x-request-id')??'unknown',audio_sha256:expectedSha};
        return result;
      }});
      return expectedSha?{text:transcript,receipt}:transcript;
    }});
  let outreachRpc=rpc;
  if(outreach&&localUsb){
   const relay=(dependencies.rpcFactory??createRpc)({frozen,managedOutreach:true,environment:env,
    runContext:{run:scope.run_tag,run_id:identity.run_id,profile:scope.profile,line:scope.line}});
   outreachRpc=(request,options)=>request.kind==='outreach'
    ?relay({...request,managed_outreach:{task_id:identity.task_id,run_id:identity.run_id,lease_version:usbTransport.lease_version}},options)
    :rpc(request,options);
  }
  if(outreach)outreachTools=createBoundStandaloneOutreach({scope,environment:env,
   assertAuthority:async()=>{
    const cleanup=cleanupActive;
    await guard({cleanup});
    await lease.verifyHeld();
    checkHost(cleanup);
   },phone,rpc:outreachRpc});
  const call=outreachTools?.call??collectionTools?.call??createStandaloneSkillTools({frozen,assertAuthority,phone,rpc});
  const ipcDirectory=join(dir,'standalone-ipc');mkdirSync(ipcDirectory,{mode:0o700});
  ipc=await (dependencies.ipcFactory??serveStandaloneSkillTools)({directory:ipcDirectory,call:async(op,input)=>{
   try{const result=await call(op,input);if(leafUnknown()){revoke('LEAF_UNKNOWN');fail('HOST_REVOKED');}return result;}
   catch(error){
    const code=error?.code??'',knownRefusal=['STANDALONE_NATIVE_CLOSING','STANDALONE_NATIVE_WORK_DEADLINE','STANDALONE_NATIVE_APP_FOREGROUND_TIMEOUT'].includes(code)||code.startsWith('STANDALONE_TOOL_')||code.startsWith('STANDALONE_COLLECTION_');
    // 队列commit未知由工具层冻结新写并只准原video读回；它不证明原生手机结果未知。
    if(leafUnknown()||op==='phone'&&!knownRefusal)revoke('TOOL_RESULT_UNKNOWN');
    try{appendFileSync(join(dir,'standalone-tool-errors.jsonl'),JSON.stringify({operation:op,code:/^[A-Z0-9_]+$/.test(code)?code:'TOOL_FAILED',at:new Date().toISOString(),...(error?.controller_exit_code!==undefined?{controller_exit_code:error.controller_exit_code,diagnostic:error.diagnostic}:{})})+'\n',{mode:0o600});}catch{revoke('TOOL_DIAGNOSTIC_UNKNOWN');}
    throw error;
   }
  }});
  const evidenceTools=outreachTools??collectionTools;
  return {connectionPath:ipc.connectionPath,close,...(evidenceTools?{readEvidence:evidenceTools.readEvidence}:{})};
 }catch(error){
  if(!unknown)revoke('STARTUP_UNKNOWN');await close();throw error;
 }
}

if(process.argv[1]&&realpathSync(process.argv[1])===realpathSync(fileURLToPath(import.meta.url))){
 try{
  const [operation,path,...rest]=process.argv.slice(2);
  if(operation==='serve'){
   const value=JSON.parse(readFileSync(join(path,'environment.json'),'utf8'));const allowed=new Set(['DOUYIN_PHONE_REGISTRY','DOUYIN_ACCOUNT_REGISTRY','DOUYIN_PHONE_TMP_ROOT','DOUYIN_PHONE_LOCK_ROOT']);if(!value||Array.isArray(value)||typeof value!=='object'||Object.entries(value).some(([k,v])=>!allowed.has(k)||typeof v!=='string'||/[\r\n\0]/.test(v)))fail('ENVIRONMENT');const runtime=await startStandaloneSkillRuntime({runDirectory:path,environment:{...process.env,...value}});process.stdout.write(JSON.stringify({connection_path:runtime.connectionPath})+'\n');
   let closing=false;const stop=async()=>{if(closing)return;closing=true;try{await runtime.close();process.exitCode=0;}catch{process.exitCode=1;}};process.once('SIGTERM',stop);process.once('SIGINT',stop);
  }else if(operation==='call'){
   const input=JSON.parse(readFileSync(0,'utf8')||'{}');const result=await callStandaloneSkillTool(path,rest[0],input);process.stdout.write(JSON.stringify(result)+'\n');
  }else if(operation==='metrics'){
   const f=readFrozen(path),s=standaloneScope(f),q=JSON.parse(readFileSync(0,'utf8'));const {captureObservation}=createRequire(import.meta.url)('./discovery-metrics.js');
   const observation=captureObservation({file:q.file,evidenceRoot:f.discovery_phone_scope.evidence_root,runDir:path,run:s.run_tag,run_id:f.standalone_skill.run_id,profile:s.profile,source_commit:s.source_commit,line_key:s.line,video_id:q.video_id,video_url:'https://www.douyin.com/video/'+q.video_id,evidence_id:q.evidence_id});process.stdout.write(JSON.stringify(observation)+'\n');
  }else fail('USAGE');
 }catch(error){process.stderr.write(JSON.stringify({error:error?.code??'STANDALONE_NATIVE_FAILED'})+'\n');process.exitCode=1;}
}
