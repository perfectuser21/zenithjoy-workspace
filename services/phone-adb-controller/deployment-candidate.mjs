// 候选只写版本目录；不改正式入口、launchd、手机、账号或队列。
import {deflateSync} from 'node:zlib';
import {execFile,execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir,homedir} from 'node:os';
import {createInterface} from 'node:readline';
import {digest} from './runtime-definition.mjs';
import {readDeploymentSource,readArchivedDeploymentSource,fixedSourceEnvironment,skillOwner,workflowPins} from './deployment-fixed-source.mjs';
import {validateLeadgenVerification,verificationFiles} from '../../scripts/product-map/leadgen-verification.mjs';
import {legacyHostSource} from './deployment-legacy-host-skills.mjs';
import {observeDeployment,candidateArchivePath} from './deployment-release.mjs';
import {commanderMap,verifyPreflightPgBindings} from './deployment-targets.mjs';
import {V1,V2,frozenHelpers,verifyFrozenHelper,retiredGatewayFiles,fixedPackageProtocol,installationProtocol,verifyRetiredComponents} from './deployment-protocol.mjs';
import {buildPublishRelease,publishSkillEntries} from './deployment-publish-release.mjs';
import {installPreflightPg,preflightPgDeployment,verifyPreflightPgLock} from './preflight-pg-dependencies.mjs';
const remoteCode=readFileSync(new URL('./deployment-candidate-remote.py',import.meta.url),'utf8');
const sshOptions=['-C','-o','BatchMode=yes','-o','ControlMaster=no','-o','ControlPath=none'];
function ssh(host,phase,command,options){
 const connect=phase==='presence'?['-o','ConnectTimeout=10']:[];
 try{return execFileSync('ssh',[...sshOptions,...connect,host,command],options);}
 catch(error){throw Object.assign(Error(`候选 SSH ${host}/${phase}: ${error.code||error.status||'unknown'}`),{cause:error});}
}
function remoteCommand(mode,spec){
 const payload=deflateSync(Buffer.from(JSON.stringify(spec))).toString('base64');
 const code=Buffer.from(remoteCode).toString('base64');
 return `python3 -I -c 'import base64;exec(base64.b64decode("${code}"))' ${mode} ${payload}`;
}
function installXianWithProgress(spec,archive){
 const host='xian-m4';
 const command=remoteCommand('install',{...spec,archive_bytes:archive.length,archive_sha256:digest(archive)});
 return new Promise((resolve,reject)=>{
  let received=0,failure;
  const child=execFile('ssh',[...sshOptions,'-o','ConnectTimeout=20',host,command],
   {timeout:candidateInstallTimeout(archive.length,{progressive:true}),killSignal:'SIGKILL'},error=>{
    clearTimeout(idle);
    if(failure||error||received!==archive.length){
     const deadline=received===archive.length?'extraction deadline':'transfer deadline';
     const reason=failure??(error?.signal==='SIGKILL'?deadline:error?.code??'incomplete receive receipt');
     reject(Object.assign(Error(`候选 SSH ${host}/install: ${reason} (${received}/${archive.length} bytes)`),{cause:error}));
    }else resolve();
   });
  const abort=reason=>{failure??=reason;child.kill('SIGKILL');};
  const idle=setTimeout(()=>abort(received===archive.length?'extraction deadline':'no receive progress'),90000);
  createInterface({input:child.stdout}).on('line',line=>{
   const progress=/^candidate_install_received_v1 ([1-9][0-9]{0,8})$/.exec(line);
   const bytes=progress?Number(progress[1]):0;
   if(bytes<=received||bytes>archive.length){abort('invalid receive receipt');return;}
   received=bytes;
   idle.refresh();
  });
  // A closed input is reported by the exit status or the missing receive receipt.
  child.stdin.on('error',()=>{});
  child.stdin.end(archive);
 });
}
function presenceOutput(host,spec){
 // The relayed M4 full-file readback uses the same cap as candidate collection.
 const budgetMs=host==='xian-m4'?60000:30000;
 const started=performance.now(),deadline=started+budgetMs,command=remoteCommand('presence',spec);
 for(let attempt=1;attempt<=2;attempt++){
  const remaining=Math.floor(deadline-performance.now());need(remaining>0,'presence预算耗尽');
  try{
   const output=ssh(host,'presence',command,{encoding:'utf8',timeout:remaining,maxBuffer:1024*1024});
   console.error(JSON.stringify({event:'candidate_presence_attempt',host,attempt,exit_code:0,total_elapsed_ms:Math.ceil(performance.now()-started),stdout_bytes:Buffer.byteLength(output),stdout_digest:digest(output)}));
   return output;
  }catch(error){
   const cause=error.cause,output=cause?.stdout,knownOutput=Buffer.isBuffer(output)||typeof output==='string';
   console.error(JSON.stringify({event:'candidate_presence_attempt',host,attempt,exit_code:cause?.status??null,error_code:cause?.code??null,signal:cause?.signal??null,total_elapsed_ms:Math.ceil(performance.now()-started),stdout_bytes:knownOutput?Buffer.byteLength(output):null,stdout_digest:knownOutput?digest(output):null}));
   // presence只读；已返回内容或真实校验拒绝不得被运输恢复覆盖。
   if(attempt===2||cause?.status!==255||cause.signal!==null||!knownOutput||output.length!==0||performance.now()>=deadline)throw error;
  }
 }
}
function presence(host,spec){
 const value=JSON.parse(presenceOutput(host,spec));
 need(value?.protocol==='candidate_presence_v1'&&['present','absent'].includes(value.state),'候选存在状态未知');
 need(digest(Object.keys(value).sort())===digest((value.state==='present'?['protocol','state','identity']:['protocol','state']).sort()),'候选存在协议异常');
 if(value.state==='present')need(digest(value.identity)===digest(spec.identity),'候选身份不符');
 return value.state;
}
const prefix='services/phone-adb-controller/';
const need=(v,m)=>{if(!v)throw Error('候选准备: '+m);};
export function candidateInstallTimeout(bytes,{progressive=false}={}){
 need(Number.isSafeInteger(bytes)&&bytes>0&&bytes<=128*1024*1024,'invalid archive size');
 const transferMs=Math.ceil(bytes/10240)*1000;
 // Progressive M4 installs have a separate 90s idle limit. Allow steady
 // uploads at 10 KiB/s while reserving at least 8min of the 30min deploy step.
 if(progressive)return Math.min(22*60_000,Math.max(12*60_000,90_000+transferMs));
 return Math.min(300000,Math.max(120000,30000+transferMs));
}
export function candidateRelativeRoot(sha){
 need(/^[a-f0-9]{40}$/.test(sha),'非法版本');
 return `.local/share/zenithjoy/phone-candidates/${sha}/runtime`;
}
function candidateProtocol(root,sha){
 candidateRelativeRoot(sha);
 const path=prefix+'deployment-protocol.json';
 const pinned=execFileSync('git',['-C',root,'ls-tree','--name-only',sha,'--',path],{env:fixedSourceEnvironment(),encoding:'utf8'}).trim();
 return pinned?fixedPackageProtocol(readDeploymentSource(root,sha,path)):V1;
}
function retiredCandidateFile(path){
 if(Object.hasOwn(frozenHelpers,path.slice(prefix.length)))return false;
 if(path===prefix+'deployment-effects.py'||retiredGatewayFiles.some(name=>path===prefix+name))return true;
 return path.startsWith(prefix+'commander/')&&!path.startsWith(prefix+'commander/skills/');
}
export function materializeCandidate({root,sha,destination,release}){
 need(release?.environment===`staging:${sha}`,'只能物化候选release');candidateRelativeRoot(sha);
 const git=(...args)=>execFileSync('git',['-C',root,...args],{env:fixedSourceEnvironment(),maxBuffer:64*1024*1024,encoding:'utf8'});
 const protocol=candidateProtocol(root,sha);
 if(protocol===V2)verifyRetiredComponents({releases:{candidate:release}});
 const paths=new Set(git('ls-tree','-r','--name-only',sha,'--',prefix).trim().split('\n').filter(p=>p.startsWith(prefix)&&!p.includes('/__tests__/')&&!p.includes('/runtime/tests/')));
 const lock=JSON.parse(readDeploymentSource(root,sha,'.skills-source.json'));
 for(const entry of publishSkillEntries(root,sha,lock))if(entry.path.startsWith(prefix))paths.add(entry.path);
 if(protocol===V2)for(const path of paths)if(retiredCandidateFile(path))paths.delete(path);
 const archived=new Map();
 for(const c of release.payload.components)if(c.kind!=='repo'){
  if(c.revision===sha)paths.add(c.path);
  else {
   const archivedPath=candidateArchivePath(c.revision,c.path),existing=archived.get(archivedPath);
   need(!existing||existing.digest===c.digest,'归档组件字节冲突');archived.set(archivedPath,c);
  }
 }
 const legacy=legacyHostSource(root,sha);
 const historicalOnly=new Set([...legacy.selected].filter(path=>!paths.has(path)&&(protocol!==V2||!retiredCandidateFile(path))));
 const files=[],verificationArchives=new Map();
 for(const path of [...paths,...historicalOnly].sort()){
  need(!path.startsWith('/')&&!path.split('/').some(p=>['','..','.'].includes(p)),'非法固定源路径');
  const deployed_path=path.startsWith(prefix)?path.slice(prefix.length):`_components/${path}`;
  const bytes=historicalOnly.has(path)?legacy.read(path):readDeploymentSource(root,sha,path);
  if(protocol===V2)verifyFrozenHelper(deployed_path,digest(bytes));
  const target=join(destination,deployed_path);mkdirSync(join(target,'..'),{recursive:true});writeFileSync(target,bytes,{mode:0o755,flag:'wx'});
  files.push({path,deployed_path,content_sha256:digest(bytes)});
 }
 for(const [deployed_path,component] of [...archived].sort(([a],[b])=>a.localeCompare(b))){
  const {path,revision}=component,bytes=readArchivedDeploymentSource(root,revision,path),content_sha256=digest(bytes);
  need(component.digest===`sha256:${content_sha256}`,'归档组件字节不符');
  if(component.kind==='skill'&&skillOwner(path)&&path.endsWith('/references/activity-methods.json')){
   const manifest=JSON.parse(bytes);
   if(validateLeadgenVerification(manifest).length){
    const owner=skillOwner(path),pin=workflowPins(root,revision)[owner];
    const lock=JSON.parse(readArchivedDeploymentSource(root,revision,'.skills-source.json'));
    need(manifest.workflow_key===owner&&pin&&pin===lock.revision&&lock.repository==='perfectuser21/zenithjoy-skills','核验归档来源不符');
    verificationArchives.set(revision,pin);
   }
  }
  const target=join(destination,deployed_path);mkdirSync(join(target,'..'),{recursive:true});writeFileSync(target,bytes,{mode:0o600,flag:'wx'});
  files.push({path,deployed_path,source_revision:revision,content_sha256});
 }
 // 多个工作流可共享同一份归档。核验依赖随索引安装，保留其中央来源，不扩大发布绑定。
 for(const [revision,pin] of verificationArchives)for(const path of verificationFiles){
  const deployed_path=candidateArchivePath(revision,path);
  const bytes=execFileSync('git',['-C',join(root,'.skills-source'),'cat-file','blob',pin+':'+path],
   {env:fixedSourceEnvironment(),maxBuffer:1024*1024,timeout:15000});
  const target=join(destination,deployed_path);
  mkdirSync(join(target,'..'),{recursive:true});writeFileSync(target,bytes,{mode:0o600,flag:'wx'});
  files.push({path,deployed_path,source_revision:revision,content_sha256:digest(bytes),
   resolved_source:{repo:'perfectuser21/zenithjoy-skills',revision:pin,path}});
 }
 need(files.some(f=>f.deployed_path==='leadgen-run.sh')&&files.some(f=>f.deployed_path==='leadgen-rpc.mjs'),'缺候选执行入口');
 return {schema_version:1,...(protocol===V2?{protocol}:{}),source_repo:'perfectuser21/zenithjoy-workspace',source_commit:sha,files};
}
export async function stageCandidate({root,sha,plan,attemptKey,request,brainUrl,progressiveXianInstall=false}){
 need(plan.environment===`staging:${sha}`,'禁止借候选写production');
 const protocol=candidateProtocol(root,sha);
 need(installationProtocol(plan)===protocol,'候选计划协议与固定源码不同');
 if(protocol===V2)verifyRetiredComponents(plan);
 // 纯Skill与多平台发布的候选保留完整依赖闭包；只build，不activate正式Skill链接。
 const sourcePackage=buildPublishRelease(root,sha);
 const relative=candidateRelativeRoot(sha),temp=mkdtempSync(join(tmpdir(),'phone-candidate-'));
 try{
  const manifests={};let commanderSnapshot;
  for(const host of ['mmv','xian-m4']){
   const directory=join(temp,host,'runtime');mkdirSync(directory,{recursive:true,mode:0o700});
   const release=plan.releases[host],manifest=materializeCandidate({root,sha,destination:directory,release});
   const hostDescriptor=manifest.files.find(f=>f.deployed_path==='preflight-pg-lock.json'&&f.source_revision===undefined);
   if(hostDescriptor){
    const fixed=verifyPreflightPgLock(readDeploymentSource(root,sha,'package-lock.json'));
    verifyPreflightPgBindings(release.payload.activities,release.payload.components,sha,fixed,{archiveFoundation:true,hostDescriptorSha256:hostDescriptor.content_sha256});
    await installPreflightPg({runtimeRoot:directory,sourceCommit:sha});
    manifest.dependencies={preflight_pg:preflightPgDeployment({runtimeRoot:directory,sourceCommit:sha})};
   }
   if(host==='mmv'&&protocol===V1){
    execFileSync('python3',['-B',join(directory,'commander/wf-v2-io.py'),'manifest',join(directory,'commander'),JSON.stringify(commanderMap(release))],{stdio:['ignore','pipe','pipe'],env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});
    commanderSnapshot=JSON.parse(readFileSync(join(directory,'commander/runtime-manifest.json'))).runtime_snapshot_sha256;
   }
   const identity={source_commit:sha,release_id:release.id,manifest_sha256:release.manifest_sha256};
   writeFileSync(join(temp,host,'candidate-identity.json'),JSON.stringify(identity),{mode:0o600});
   writeFileSync(join(temp,host,'run.sh'),`#!/bin/bash\nset -euo pipefail\nunset WF_RELEASE_ID WF_DEPLOYMENT_MANIFEST\nexport WFR_HOME="$HOME/.local/share/zenithjoy/phone-candidate-runs/${sha}"\nexec zsh "$(cd "$(dirname "$0")" && pwd)/runtime/leadgen-run.sh" "$@"\n`,{mode:0o755});
   const spec={sha,identity,...(protocol===V2?{protocol}:{}),files:manifest.files,dependency_files:manifest.dependencies?.preflight_pg.files||[],wrapper_sha256:digest(readFileSync(join(temp,host,'run.sh')))};
   if(presence(host,spec)==='absent'){
    const archive=execFileSync('tar',['-C',join(temp,host),'-cf','-','runtime','candidate-identity.json','run.sh'],{maxBuffer:128*1024*1024});
    if(host==='xian-m4'&&progressiveXianInstall)await installXianWithProgress(spec,archive);
    else ssh(host,'install',remoteCommand('install',spec),{input:archive,stdio:['pipe','pipe','pipe'],timeout:host==='xian-m4'?candidateInstallTimeout(archive.length):120000});
    need(presence(host,spec)==='present','安装后候选仍不存在');
   }
   const observed=await observeDeployment({host,manifest,releaseId:release.id,environment:`staging:${sha}`,collector:'phone-adb-deployer',attemptKey:`${attemptKey}:candidate`,brainUrl,
    stateDir:join(homedir(),'.config/zenithjoy/candidate-observations',sha,host),request,
    collect:async()=>JSON.parse(ssh(host,'collect',`node "$HOME/${relative}/deployment-manifest.mjs" collect "$HOME/${relative}" -`,{input:JSON.stringify(manifest),encoding:'utf8',timeout:60000}))});
   ssh(host,'manifest',`umask 077; cat > "$HOME/${relative}/deployment-manifest.json.tmp"; mv "$HOME/${relative}/deployment-manifest.json.tmp" "$HOME/${relative}/deployment-manifest.json"`,{input:JSON.stringify(observed),timeout:30000});
   manifests[host]=observed;
  }
  const result={source_commit:sha,environment:`staging:${sha}`,release_ids:plan.release_ids,observation_ids:Object.fromEntries(Object.entries(manifests).map(([h,m])=>[h,m.observation_id])),...(protocol===V2?{protocol}:{
    commander_runtime_snapshot_sha256:commanderSnapshot,commander_entry:`~/${relative}/commander/wf-launch.sh`}),
   candidate_root:`~/${relative}`,run_entry:`~/.local/share/zenithjoy/phone-candidates/${sha}/run.sh`,
   runtime_state:`~/.local/share/zenithjoy/phone-candidate-runs/${sha}`,skill_source_package:sourcePackage.package,business_runtime_status:'not_evaluated'};
  const record=join(homedir(),'.config/zenithjoy/candidate-observations',sha,'candidate.json');
  writeFileSync(record,JSON.stringify(result)+'\n',{mode:0o600});return {...result,record};
 }finally{rmSync(temp,{recursive:true,force:true});}
}
