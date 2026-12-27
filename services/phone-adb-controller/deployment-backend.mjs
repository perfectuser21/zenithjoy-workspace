#!/usr/bin/env node
// 固定候选的完整部署事务；任何恢复都来自原始journal和Brain原生release。
import {readFileSync,statSync,realpathSync,mkdtempSync,rmSync} from 'node:fs';
import {execFileSync,spawn} from 'node:child_process';
import {dirname,join,resolve} from 'node:path';
import {homedir,tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {installPreflightPg} from './preflight-pg-dependencies.mjs';
import {bindPrivatePg} from './deployment-manifest.mjs';
import {runDriftCheck} from './deployment-drift.mjs';
import {coordinateDeployment} from './deployment-coordinator.mjs';
import {readDeploymentSource,fixedSourceEnvironment} from './deployment-fixed-source.mjs';
import {legacyHostSource} from './deployment-legacy-host-skills.mjs';
import {buildWriteSet,parseDeployArrays} from './deployment-write-set.mjs';
import {stageTools,deploymentTransport,quote} from './deployment-transport.mjs';
import {inheritedDeploymentStdio,fixedPackageProtocol,restorationPlan,installationProtocol,V1,V2,verifyRetiredComponents,verifyFrozenHelper,retiredGatewayFiles} from './deployment-protocol.mjs';
import {brainRequest} from './deployment-preflight.mjs';
import {verifyDeploymentPlan} from './deployment-targets.mjs';
import {digest} from './runtime-definition.mjs';
import {observationPaths,aggregateManifest,collectInstalledRuntime,collectMmv,runtimeFiles,observeUnified,atomicManifest,manifestHash} from './deployment-unified-observe.mjs';
const HERE=dirname(fileURLToPath(import.meta.url)),HOSTS=['xian-m4','mmv'];
const need=(v,m)=>{if(!v)throw Error('手机整包事务: '+m);};
const command=(file,args,extra={})=>execFileSync(file,args,{encoding:'utf8',timeout:120000,maxBuffer:32*1024*1024,...extra});
const guard=(action)=>command('python3',[join(HERE,'deployment-guard.py'),action],{stdio:inheritedDeploymentStdio(process.env)});
const ownSource=(root,sha,path)=>readDeploymentSource(root,sha,'services/phone-adb-controller/'+path);
function verifyBackendSource(root,sha){
 const bytes=ownSource(root,sha,'deployment-protocol.json');
 const protocol=fixedPackageProtocol(bytes);
 // 包含传递import、动态Python采集器与实际子进程；必须在guard/SSH之前核验。
 for(const file of ['deployment-backend.mjs','deployment-drift.mjs','deployment-protocol.mjs','deployment-transport.mjs',
  'deployment-coordinator.mjs','deployment-write-set.mjs','deployment-unified-observe.mjs','deployment-fixed-source.mjs',
  'deployment-preflight.mjs','deployment-archived-method.mjs','deployment-targets.mjs','bilibili-verify-release.mjs','deployment-release.mjs',
  'deployment-manifest.mjs','deployment-legacy-host-skills.mjs','legacy-host-skill-archive.json','deployment-m4-payload.sh','deployment-business-admission.mjs','deployment-skill-acceptance.mjs',
  'deployment-candidate-fence.py','phone-lock-root.py','preflight-pg-dependencies.mjs','preflight-pg-lock.json',
  'company-config-readiness.mjs','company-config-lib.js','line-routes.js','runtime-definition.mjs','runtime-host.mjs',
  'runtime-release.mjs','runtime-outbox.mjs','deployment-guard.py','deployment-installed.py','commander/wf-v2-io.py',
  'deployment-functions.sh','drift-check.sh','deploy.sh'])ownSource(root,sha,file);
 return protocol;
}

function transactionId(sha,attempt){return 'phone-'+sha.slice(0,12)+'-'+digest(attempt).slice(0,16);}
export function verifyPrivateWrites(local,peer,host,paths){
 const pg=local.dependencies?.preflight_pg;
 need(pg&&peer.dependencies&&digest(local.dependencies)===digest(peer.dependencies)&&
  pg.source_commit===local.source_commit&&pg.source_commit===peer.source_commit&&
  pg.files?.length===156&&new Set(pg.files.map(f=>f.deployed_path)).size===156,'独立依赖版本或清单不符');
 const roots=host==='mmv'?['bin-harvest','.local/share/zenithjoy/leadgen-scripts']:['bin-harvest'];
 need([...paths.keys()].filter(p=>p.includes('/_dependencies/')).length===pg.files.length*roots.length,'独立依赖写集数量不符');
 for(const root of roots){
  const lock=paths.get(root+'/preflight-pg-lock.json');
  need(lock?.kind==='file'&&lock.sha256===pg.lock_sha256,'独立依赖锁不符');
  for(const file of pg.files){
   const after=paths.get(root+'/'+file.deployed_path);
   need(file.deployed_path.startsWith('_dependencies/preflight-pg/')&&after?.kind==='file'&&
    after.mode===0o600&&file.mode===0o600&&after.sha256===file.content_sha256,'独立依赖写集不符');
  }
  need(paths.get(root+'/_dependencies/preflight-pg/manifest.json')?.sha256===pg.manifest_sha256,'独立依赖摘要不符');
 }
}
function verifyRetiredDescriptor(value){
 for(const name of ['commanderFiles','skills'])need(!Object.hasOwn(value,name),'新版恢复混入旧授权');
 for(const plan of [value.plan,value.previous_plan]){
  need(installationProtocol(plan)===V2&&plan.source_repo==='perfectuser21/zenithjoy-workspace'&&plan.environment==='production','恢复计划协议或来源不符');
  verifyRetiredComponents(plan);
 }
 const manifests=observationPaths(value.plan,V2);
 for(const host of HOSTS){
  const previous=value.previous[host],old=previous.manifest,plan=value.previous_plan;
  const local=host==='mmv'?value.mmvManifest:value.xianManifest;
  need(!Object.hasOwn(previous,'commander_manifest')&&installationProtocol(old)===V2&&old.target===host&&old.environment==='production'&&
   old.release_id===plan.release_ids[host]&&typeof old.observation_id==='string'&&old.observation_id&&
   old.source_repo===plan.source_repo&&old.source_commit===plan.source_commit,'恢复前版与原始安装身份不符');
  need(local.source_commit===value.source_commit&&local.source_repo===value.plan.source_repo&&
   (!Object.hasOwn(local,'protocol')||local.protocol===V2),'本机清单与候选不同');
  const retired=path=>[...retiredGatewayFiles,'deployment-effects.py'].some(n=>path===n||path?.endsWith('/'+n));
  need(![...local.files,...(old.files??[])].some(f=>retired(f.deployed_path)||retired(f.path)),'恢复清单混入旧网关文件');
  for(const file of [...local.files,...(old.files??[])])verifyFrozenHelper(file.deployed_path,file.content_sha256);
  const entries=value.entries[host];
  need(Array.isArray(entries)&&entries.length>0&&entries.length<=3000,'恢复写集为空或越界');
  const paths=new Map();
  for(const entry of entries){
   need(typeof entry.path==='string'&&!retired(entry.path)&&!entry.path.split('/').some(part=>['','.','..','.openclaw','openclaw','openclaw-root'].includes(part))&&!paths.has(entry.path),'不允许的恢复路径');
   verifyFrozenHelper(entry.path,entry.after?.sha256);
   paths.set(entry.path,entry.after);
  }
  if(local.dependencies||local.files.some(f=>f.deployed_path==='preflight-pg-lock.json')||
    entries.some(e=>e.path.includes('/_dependencies/')||e.path.endsWith('/preflight-pg-lock.json')))
   verifyPrivateWrites(local,host==='mmv'?value.xianManifest:value.mmvManifest,host,paths);
  for(const [target,path] of manifests)if(target===host)need(paths.get(path)?.kind==='missing','缺少冻结观测目标');
 }
}

export function verifyRecoveryDescriptor(value,sha,transaction,protocol=V1){
 need(installationProtocol(value)===protocol,'unsupported recovery protocol');
 need(value?.schema_version===(protocol===V2?2:1)&&value.source_commit===sha&&value.transaction===transaction&&
  value.plan?.source_commit===sha&&/^[a-f0-9]{40}$/.test(value.previous_plan?.source_commit||'')&&
  HOSTS.every(host=>value.plan?.release_ids?.[host]&&value.previous_plan?.release_ids?.[host]),'原始事务身份缺失或不符');
 if(protocol===V2)verifyRetiredDescriptor(value);
 return value;
}
export function verifyRecoveryJournal(descriptor,host,record,started=false){
 // 首台准备失败时另一台可以尚无journal；已有journal绝不能借用其它事务。
 if(record===null){need(!started,'已开始安装但journal缺失，保留屏障');return null;}
 const identity=record?.identity;
 need(installationProtocol(identity)===installationProtocol(descriptor),'journal身份协议不符');
 need(HOSTS.includes(host)&&record?.transaction===descriptor.transaction&&identity?.target===host&&
  identity.source_commit===descriptor.source_commit&&identity.previous_source_commit===descriptor.previous_plan.source_commit&&
  identity.release_id===descriptor.plan.release_ids[host]&&identity.previous_release_id===descriptor.previous_plan.release_ids[host],'journal身份不符');
 if(descriptor.protocol===V2){
  const files=descriptor.entries[host];
  const manifests=new Set(observationPaths(descriptor.plan,V2).filter(([target])=>target===host).map(([,path])=>path));
  need(Array.isArray(record.entries)&&record.entries.length===files.length,'journal写集数量不符');
  for(const [i,entry] of record.entries.entries()){
   const expected=files[i],after=entry.after;
   const receipt=manifests.has(entry.path)&&after?.kind==='file'&&after.mode===0o600&&/^[a-f0-9]{64}$/.test(after.sha256);
   need(entry.path===expected.path&&(receipt||digest(after)===digest(expected.after)),'journal目标或内容漂移');
  }
 }
 return record;
}
export function pgPayload(runtimeRoot,pg){
 const files={};
 for(const file of pg.files){
  const bytes=readFileSync(join(runtimeRoot,file.deployed_path));
  need(digest(bytes)===file.content_sha256,'独立依赖暂存内容漂移');
  files[file.deployed_path]=bytes.toString('base64');
 }
 return files;
}
async function childDeployment(root,transaction,pgRoot){
 const child=spawn('bash',[join(root,'services/phone-adb-controller/deploy.sh')],{
  env:{...process.env,WF_PHONE_TRANSACTION:transaction,WF_PHONE_PG_STAGE:pgRoot||''},stdio:inheritedDeploymentStdio(process.env)});
 const code=await new Promise((yes,no)=>{child.on('error',no);child.on('close',yes);});
 need(code===0,'安装或原生观测失败');
}
function fixedMode(root,sha,archived){
 const entries=new Map(command('git',['-C',root,'ls-tree','-r',sha],{env:fixedSourceEnvironment()}).trim().split('\n').map(line=>{
  const match=line.match(/^(100644|100755) blob [a-f0-9]+\t(.+)$/);return match?[match[2],match[1]==='100755'?0o755:0o644]:['',0];
 }));
 return path=>{if(archived.has(path))return 0o644;const mode=entries.get(path)??0o644;need((statSync(join(root,path)).mode&0o777)===mode,'源文件权限与固定源码不同: '+path);return mode;};
}
async function gate(request,releaseId,observationId){
 const value=await request('/api/brain/releases/'+releaseId+'/gate');
 need(value.deployed&&value.actual_matches&&Array.isArray(value.gaps)&&!value.gaps.length&&(!observationId||value.current_observation_id===observationId),'正式当前观测不符');
 return value;
}
export function verifyChildTransaction(sha,transaction){
 const protocol=verifyBackendSource(resolve(HERE,'../..'),sha);
 guard('check');
 need(/^[a-f0-9]{40}$/.test(sha)&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/.test(transaction),'非法child事务身份');
 const transport=deploymentTransport(sha);
 const hostCall=(host,operation,data={})=>transport.call(host,'deployment-host.py',operation,null,{transaction,...data});
 need(hostCall('mmv','record',{name:'decision'})==='install'&&hostCall('mmv','record',{name:'started'})===true,'没有正式安装决定');
 const descriptor=hostCall('mmv','record',{name:'coordinator'});
 verifyRecoveryDescriptor(descriptor,sha,transaction,protocol);
 need(installationProtocol(descriptor)===protocol&&installationProtocol(descriptor.plan)===protocol,'安装事务协议不符');
 for(const host of HOSTS){
  const record=verifyRecoveryJournal(descriptor,host,hostCall(host,'inspect'),true);
  need(record?.phase==='prepared'&&record.identity.source_commit===sha&&record.identity.release_id===descriptor.plan.release_ids[host],'安装journal身份不符');
 }
 const admission=transport.call('xian-m4','deployment-maintenance.py','verify',transaction);
 need(admission.verified===true&&['review-preserve','exclusive'].includes(admission.mode),
  '维护准入模式或读回未知');
 if(admission.mode==='review-preserve'){
  const service=transport.call('xian-m4','deployment-service.py','verify-suspended-if-review',transaction);
  const fence=transport.call('xian-m4','deployment-candidate-fence.py','verify-if-review',transaction);
  need(service.review_suspended===true&&fence.verified===true&&!fence.skipped,
   '旧 review 的 daemon 或候选入口尚未封存');
 }
 return {verified:true,transaction,protocol};
}
export function packageEffects(protocol,host,invoke,exists,started=()=>true){
 need([V1,V2].includes(protocol),'未知副作用协议');
 need(HOSTS.includes(host),'未知副作用主机');
 const name=host==='mmv'?'effects':'service';
 return (action,...args)=>{
  need(['prepare','verify-installed','restore','verify-restored'].includes(action),'未知副作用步骤');
  if(host==='mmv'&&protocol===V2){
   need(!exists(name),'新版事务混入旧授权记录');
   return;
  }
  if((action==='restore'||action==='verify-restored')&&!exists(name)){
   need(!started(),'安装已开始但副作用快照缺失');
   return;
  }
  return invoke(host,name,action,...args);
 };
}

export async function runPackageTransaction({root,sha,planFile,xianFile,mmvFile,action='deploy',transaction}){
 need(['deploy','recover','rollback'].includes(action)&&/^[a-f0-9]{40}$/.test(sha),'非法操作或SHA');
 const protocol=verifyBackendSource(root,sha);
 guard('check');
 guard('admit');
 let began=false,initialPending,pgRoot;
 try {
 const pendingCode="from pathlib import Path;import os,pwd,json;h=Path(pwd.getpwuid(os.getuid()).pw_dir).resolve();p=h/'.local/share/zenithjoy/phone-transactions/active.json';print(json.dumps(p.exists() or p.is_symlink()))";
 initialPending=HOSTS.map(host=>JSON.parse(command('ssh',['-T',host,'python3 -c '+quote(pendingCode)]))).some(Boolean);
 if(action==='deploy')need(!initialPending,'存在未收尾事务，必须指定原事务恢复');
 const request=brainRequest(process.env.BRAIN_URL,process.env.BRAIN_INTERNAL_TOKEN);
 const provisioned=stageTools(root,sha),transport=deploymentTransport(sha,root);
 transaction=transaction||transactionId(sha,process.env.WF_DEPLOY_ATTEMPT_KEY||'');
 need(/^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/.test(transaction),'非法事务ID');
 const hostCall=(host,operation,data={})=>transport.call(host,'deployment-host.py',operation,null,{transaction,...data});
 const tool=(host,name,operation,data)=>transport.call(host,'deployment-'+name+'.py',operation,transaction,data);
 process.stdout.write('PHONE_PACKAGE_TRANSACTION '+transaction+'\n');
 const readRecord=name=>hostCall('mmv','record',{name});
 const effects=host=>packageEffects(protocol,host,tool,effect=>hostCall(host,'effect-exists',{effect}),()=>readRecord('started'));
 const writeRecord=(name,value,expected)=>hostCall('mmv','record',{name,value,expected});
 let descriptor=readRecord('coordinator');
 if(action==='deploy'){
  need(!descriptor,'已有事务必须显式recover或rollback');
  const plan=JSON.parse(readFileSync(planFile)),xian=JSON.parse(readFileSync(xianFile)),mmv=JSON.parse(readFileSync(mmvFile));
  need(plan.source_commit===sha&&installationProtocol(plan)===protocol,'部署计划版本不同');await verifyDeploymentPlan(plan,request,root);
  const previous={},releases={};
  for(const host of HOSTS){
   previous[host]=hostCall(host,'current',{target:host});
   const m=previous[host].manifest;releases[host]=(await request('/api/brain/releases/'+m.release_id)).release;
   await gate(request,m.release_id,m.observation_id);
  }
  const oldPlan=restorationPlan(releases,Object.fromEntries(HOSTS.map(h=>[h,previous[h].manifest])));
  need(installationProtocol(oldPlan)===protocol,'跨协议首次切换需要经过实测的迁移基线');
  await verifyDeploymentPlan(oldPlan,request,root);
  const oldMmv=previous.mmv.manifest,oldXian=previous['xian-m4'].manifest;
  await collectMmv(oldPlan,oldMmv,aggregateManifest(oldPlan,oldMmv),oldXian,request,protocol===V1?previous.mmv.commander_manifest.files:undefined,protocol);
  let commanderFiles,commanderManifest;
  if(protocol===V1){
   commanderFiles=runtimeFiles();
   // 使用同一个既有Python序列化器，完整匹配deploy_commander真正发布的字节。
   const manifestCode="import importlib.util,json,sys;from pathlib import Path;p=Path(sys.argv[1]);s=importlib.util.spec_from_file_location('io',p/'wf-v2-io.py');m=importlib.util.module_from_spec(s);s.loader.exec_module(m);f=m.components(p);print(json.dumps(dict(protocol=m.PROTOCOL,files=f,runtime_snapshot_sha256=m.digest(f),releases=json.load(sys.stdin)),ensure_ascii=False),end='')";
   commanderManifest=Buffer.from(command('python3',['-c',manifestCode,join(HERE,'commander')],{input:JSON.stringify(plan.commander_releases)}));
  }
  if(protocol===V2){
   pgRoot=mkdtempSync(join(tmpdir(),'phone-private-pg-'));
   await installPreflightPg({runtimeRoot:pgRoot,sourceCommit:sha});
   bindPrivatePg([xian,mmv],pgRoot,sha);
  }
  const legacy=legacyHostSource(root,sha);
  const entries=buildWriteSet({groups:parseDeployArrays(ownSource(root,sha,'deploy.sh').toString()),sha,
   homes:Object.fromEntries(HOSTS.map(h=>[h,provisioned[h].home])),read:legacy.read,mode:fixedMode(root,sha,legacy.selected),
   protocol,preflightPgRuntimeRoot:pgRoot,commanderFiles:commanderFiles&&Object.keys(commanderFiles),commanderManifest});
  const common={transaction,source_commit:sha,plan,xianManifest:xian,mmvManifest:mmv,previous,previous_plan:oldPlan,entries};
  descriptor=protocol===V2?{...common,schema_version:2,protocol}:{...common,schema_version:1,
   commanderFiles,skills:Object.keys(commanderFiles).filter(p=>p.startsWith('skills/')&&p.endsWith('/SKILL.md')).map(p=>p.split('/')[1])};
  verifyRecoveryDescriptor(descriptor,sha,transaction,protocol);
  writeRecord('coordinator',descriptor,null);
 }else{
  verifyRecoveryDescriptor(descriptor,sha,transaction,protocol);
  await verifyDeploymentPlan(descriptor.plan,request,root);await verifyDeploymentPlan(descriptor.previous_plan,request,root);
 }
 let observation=null;
 const barrier=host=>host==='xian-m4'?tool(host,'maintenance','acquire'):null;
 async function observe(direction){
  if(observation?.direction===direction)return;
  const restored=direction==='restored',plan=restored?descriptor.previous_plan:descriptor.plan;
  const xian=restored?descriptor.previous['xian-m4'].manifest:descriptor.xianManifest;
  const mmv=restored?descriptor.previous.mmv.manifest:descriptor.mmvManifest;
  const files=protocol===V2?undefined:restored?descriptor.previous.mmv.commander_manifest.files:descriptor.commanderFiles;
  // 不覆盖外部发布的真身：当前必须属于本事务两个原生release之一。
  for(const host of HOSTS){
   const old=await request('/api/brain/releases/'+descriptor.previous_plan.release_ids[host]+'/gate');
   const next=await request('/api/brain/releases/'+descriptor.plan.release_ids[host]+'/gate');
   need(old.deployed&&old.actual_matches||next.deployed&&next.actual_matches,'当前发布已被其他操作改变，保留屏障');
  }
  const previous=new Map();for(const [host,path]of observationPaths(plan,protocol))previous.set(host+':'+path,manifestHash(host,path));
  const result=await observeUnified({protocol,plan,xianManifest:xian,mmvManifest:mmv,
   options:{environment:'production',collector:'phone-adb-deployer',attemptKey:`phone-transaction:${transaction}:${direction}`,brainUrl:process.env.BRAIN_URL,stateDir:join(homedir(),'.config/zenithjoy/deployments'),request},
   collectXian:async m=>collectInstalledRuntime('xian-m4','bin-harvest',m,protocol),
   collectMmv:(manifest,ack)=>collectMmv(plan,mmv,manifest,ack,request,files,protocol),
   publish:async(host,path,value)=>atomicManifest(host,path,value,previous.get(host+':'+path),{id:transaction,sha,direction},protocol)});
  observation={direction,result};
 }
 const callbacks={
  readDecision:async()=>readRecord('decision'),
  writeDecision:async value=>writeRecord('decision',value,readRecord('decision')),
  inspect:async host=>verifyRecoveryJournal(descriptor,host,hostCall(host,'inspect'),readRecord('started')),
  prepare:async host=>{
   hostCall(host,'prepare',{entries:descriptor.entries[host],identity:{...(protocol===V2?{protocol}:{}),target:host,source_commit:sha,previous_source_commit:descriptor.previous_plan.source_commit,
    release_id:descriptor.plan.release_ids[host],previous_release_id:descriptor.previous_plan.release_ids[host]}});
   barrier(host);
   if(host==='mmv')effects(host)('prepare',{skills:descriptor.skills});
   else {
    effects(host)('prepare',{file:{kind:'file',bytes:Buffer.from(transport.renderService()).toString('base64'),mode:0o644,uid:0,gid:0}});
    // 旧 review 未解时先跨重启禁用旧 daemon，再封存两处旧候选入口；中断后仍保持禁用与封存。
    tool(host,'service','suspend-if-review');
    tool(host,'candidate-fence','seal-if-review');
   }
  },
  reacquire:async host=>{
   const current=hostCall(host,'inspect');
   if(current.phase==='released')hostCall(host,'reopen',{source_commit:current.released_direction==='restored'?descriptor.previous_plan.source_commit:sha});
   barrier(host);
  },
  install:async()=>{
   writeRecord('started',true,null);
   for(const host of HOSTS){hostCall(host,'census');hostCall(host,'current',{target:host});}
   if(protocol===V2){
    const pg=descriptor.mmvManifest.dependencies.preflight_pg,files=pgPayload(pgRoot,pg);
    for(const host of HOSTS){
     const receipt=hostCall(host,'install-private-pg',{files});
     need(receipt.installed===pg.files.length*(host==='mmv'?2:1),'独立依赖安装数量不符');
    }
   }
   await childDeployment(root,transaction,pgRoot);
   for(const host of HOSTS)hostCall(host,'reload-gui',{target:host,expected:descriptor.previous[host].gui});
   // drift证据在提交决定前验证，不能先释放再报假绿。
   runDriftCheck('bash',[join(HERE,'drift-check.sh')],{...process.env,DRIFT_REPO:root,DRIFT_REF:sha,DRIFT_SKIP_FETCH:'1'});
  },
  verifyInstalled:async host=>{
   // 正式安装已由child统一观察；recover只读现有ACK，不重发不同evidence。
   const current=hostCall(host,'current',{target:host});
   need(installationProtocol(current.manifest)===protocol&&current.manifest.source_commit===sha&&current.manifest.release_id===descriptor.plan.release_ids[host],'当前安装身份不符');
   if(protocol===V2){
    const local=host==='mmv'?descriptor.mmvManifest:descriptor.xianManifest;
    need(current.manifest.dependencies&&digest(current.manifest.dependencies)===digest(local.dependencies)&&
     digest(current.manifest.files)===digest(local.files),'安装回执与原始部署清单不同');
   }
   await gate(request,current.manifest.release_id,current.manifest.observation_id);
   effects(host)('verify-installed');
   if(host==='xian-m4')tool(host,'candidate-fence','verify-if-review');
   hostCall(host,'verify',{direction:'after'});
  },
  commit:async host=>hostCall(host,'commit'),
  restore:async host=>{
   if(protocol===V2&&host==='mmv')need(!hostCall(host,'effect-exists',{effect:'effects'}),'新版恢复混入旧授权记录');
   if(host==='xian-m4'&&hostCall(host,'effect-exists',{effect:'service'})){
    tool(host,'service','suspend-if-review');
    tool(host,'candidate-fence','seal-if-review');
   }
   hostCall(host,'restore',{explicit:action==='rollback'||readRecord('decision')==='restore'});
   effects(host)('restore');
   hostCall(host,'reload-gui',{target:host,expected:descriptor.previous[host].gui});
  },
  verifyRestored:async host=>{
   if(readRecord('started'))await observe('restored');
   effects(host)('verify-restored');
   hostCall(host,'verify',{direction:'before'});
   if(host==='xian-m4')tool(host,'candidate-fence','verify-if-review');
   const current=hostCall(host,'current',{target:host});await gate(request,current.manifest.release_id,current.manifest.observation_id);
  },
  release:async host=>{
   const state=hostCall(host,'inspect'),restored=state.phase==='restored'||state.released_direction==='restored';
   if(host==='xian-m4'){
    tool(host,'candidate-fence','verify-if-review');
    const admission=tool(host,'maintenance','verify');
    const released=tool(host,'maintenance','release');
    need(admission.mode!=='review-preserve'||released.review_preserved===true,
     '旧 review 必须在代码部署后继续隔离');
   }
   hostCall(host,'release',{release_id:(restored?descriptor.previous_plan:descriptor.plan).release_ids[host]});
  },recover:action==='recover',rollback:action==='rollback'
 };
 try{
  began=true;
  const result=await coordinateDeployment(callbacks);guard('complete');return {transaction,source_commit:sha,...result};
 }catch(error){
  // 只有完整恢复并完成两机最终读回才释放Commander admission；失败原样向上报告。
  const records=HOSTS.map(h=>verifyRecoveryJournal(descriptor,h,hostCall(h,'inspect'),readRecord('started')));
  if(records.every(r=>r?.phase==='released'&&r.released_direction==='restored'||!r&&!readRecord('started')))guard('complete');
  throw error;
 }
 }catch(error){
  if(!began&&action==='deploy'&&initialPending===false)guard('complete');
  throw error;
 }finally{
  if(pgRoot)rmSync(pgRoot,{recursive:true,force:true});
 }
}
if(process.argv[1]&&realpathSync(process.argv[1])===realpathSync(fileURLToPath(import.meta.url))){
 try{
  const [action,sha,transaction,planFile,xianFile,mmvFile]=process.argv.slice(2);
  const result=action==='check-child'?verifyChildTransaction(sha,transaction):await runPackageTransaction({root:resolve(HERE,'../..'),sha,transaction:transaction||undefined,action,planFile,xianFile,mmvFile});
  process.stdout.write((action==='check-child'?result.protocol:JSON.stringify(result))+'\n');
 }catch(error){process.stderr.write(error.message+'\n');process.exitCode=1;}
}
