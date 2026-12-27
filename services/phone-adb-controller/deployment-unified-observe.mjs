// 先提交xian真实观测，再提交唯一MMV聚合观测；本机视图不混入远端路径。
import {readFileSync,realpathSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {dirname,join} from 'node:path';
import {homedir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {digest} from './runtime-definition.mjs';
import {observeDeployment} from './deployment-release.mjs';
import {brainRequest} from './deployment-preflight.mjs';
import {localManifestView,verifyDeploymentPlan} from './deployment-targets.mjs';
const HERE=dirname(fileURLToPath(import.meta.url));
const quote=s=>"'"+s.replaceAll("'","'\\''")+"'";
const run=(cmd,args,input)=>execFileSync(cmd,args,{input,encoding:'utf8',timeout:120000,maxBuffer:32*1024*1024});
const need=(v,m)=>{if(!v)throw Error(m);};
import {readDeploymentSource} from './deployment-fixed-source.mjs';
import {bindPrivatePg} from './deployment-manifest.mjs';
import {V1,V2,retiredInstallationFiles,fixedPackageProtocol,verifyRetiredComponents} from './deployment-protocol.mjs';
function manifestRoot(plan,protocol){
 need(protocol===V1||protocol===V2,'未知安装观测协议');
 need(!Object.hasOwn(plan,'protocol')||plan.protocol===protocol,'计划与观测协议不一致');
 if(protocol===V1)return '.openclaw/leadgen-scripts';
 verifyRetiredComponents(plan);
 return '.local/share/zenithjoy/leadgen-scripts';
}
export function observationPaths(plan,protocol=V1){
 return [['xian-m4','bin-harvest/deployment-manifest.json'],
  ['mmv',manifestRoot(plan,protocol)+'/deployment-manifest.json'],['mmv','bin-harvest/deployment-manifest.json']];
}
export function aggregateManifest(plan,local){
 need(plan.source_repo===local.source_repo&&plan.source_commit===local.source_commit,'聚合源与本机manifest不一致');
 const files=new Map(local.files.map(f=>[f.path,{path:f.path,deployed_path:'component:'+f.path,content_sha256:f.content_sha256}]));
 for(const c of plan.releases.mmv.payload.components.filter(c=>c.kind!=='repo')){
  const entry={path:c.path,deployed_path:'component:'+c.path,content_sha256:c.digest.slice(7)};
  need(!files.has(c.path)||files.get(c.path).content_sha256===entry.content_sha256,'本机视图binding漂移');files.set(c.path,entry);
 }
 return{schema_version:1,source_repo:plan.source_repo,source_commit:plan.source_commit,...(local.dependencies?{dependencies:local.dependencies}:{}),files:[...files.values()].sort((a,b)=>a.path.localeCompare(b.path))};
}
export function atomicManifest(host,relative,manifest,expected,transaction,protocol=V1){
 const allowed=observationPaths({},protocol).filter(([target])=>target===host).map(([,path])=>path);
 need(allowed.includes(relative),'安装回执路径与协议不符');
 const py=`import os,json,hashlib,sys,tempfile,importlib.util,re,pwd
from pathlib import Path
x=json.load(sys.stdin);home=Path(pwd.getpwuid(os.getuid()).pw_dir).resolve();p=home/x['path']
assert x['path'] in ${JSON.stringify(allowed)}
for parent in [p,*p.parents]:assert not parent.is_symlink()
raw=p.read_bytes() if p.exists() else None
assert (hashlib.sha256(raw).hexdigest() if raw is not None else None)==x['expected'],'manifest CAS conflict'
b=json.dumps(x['manifest'],ensure_ascii=False).encode()
t=x.get('transaction')
if t:
 assert re.fullmatch('[a-f0-9]{40}',t['sha']) and t['direction'] in ['installed','restored']
 root=home/'.local/share/zenithjoy/phone-deploy-tools'/t['sha']
 for parent in [root,*root.parents]:assert not parent.is_symlink()
 f=root/'deployment-transaction.py';m=root/'manifest.json';assert not f.is_symlink() and not m.is_symlink()
 assert hashlib.sha256(f.read_bytes()).hexdigest()==json.loads(m.read_bytes())[f.name],'fixed transaction tool changed'
 spec=importlib.util.spec_from_file_location('transaction',f);tx=importlib.util.module_from_spec(spec);spec.loader.exec_module(tx)
 fn=tx.authorize_restored if t['direction']=='restored' else tx.authorize
 fn(home,t['id'],x['path'],{'kind':'file','sha256':hashlib.sha256(b).hexdigest(),'mode':0o600})
 assert (p.read_bytes() if p.exists() else None)==raw,'manifest CAS conflict'
 tx.atomic_bytes(p,b)
else:
 fd,tmp=tempfile.mkstemp(prefix='.deployment-manifest.',dir=p.parent)
 try:
  with os.fdopen(fd,'wb') as f:f.write(b);f.flush();os.fchmod(f.fileno(),0o600);os.fsync(f.fileno())
  os.replace(tmp,p)
  fd=os.open(p.parent,os.O_RDONLY)
  try:os.fsync(fd)
  finally:os.close(fd)
 finally:
  if os.path.exists(tmp):os.unlink(tmp)
`;
 run('ssh',['-T',host,'python3 -c '+quote(py)],JSON.stringify({path:relative,manifest,expected,transaction}));
}

export function manifestHash(host,relative){
 const py="import sys,hashlib;from pathlib import Path;p=Path.home()/sys.argv[1];print(hashlib.sha256(p.read_bytes()).hexdigest() if p.exists() else 'missing')";
 const value=run('ssh',['-T',host,'python3 -c '+quote(py)+' '+quote(relative)]).trim();return value==='missing'?null:value;
}
export function runtimeFiles(){
 const py="import importlib.util,json,sys;from pathlib import Path;p=Path(sys.argv[1]);s=importlib.util.spec_from_file_location('wfio',p/'wf-v2-io.py');m=importlib.util.module_from_spec(s);s.loader.exec_module(m);print(json.dumps(m.components(p)))";
 return JSON.parse(run('python3',['-c',py,join(HERE,'commander')]));
}
export function measurePrivatePg(local,aggregate,ack,read){
 const expected=local.dependencies;
 need(expected?.preflight_pg&&aggregate.dependencies&&ack.dependencies&&
  digest(expected)===digest(aggregate.dependencies)&&digest(expected)===digest(ack.dependencies),'三处独立依赖清单不一致');
 let measured;
 for(const [host,root] of [['xian-m4','bin-harvest'],['mmv','bin-harvest'],['mmv','.local/share/zenithjoy/leadgen-scripts']]){
  measured=read(host,root,host==='mmv'?local:ack);
  need(measured?.preflight_pg&&digest(measured)===digest(expected),'独立依赖实机漂移: '+host+'/'+root);
 }
 return measured;
}
export function collectInstalledRuntime(host,root,manifest,protocol,execute=run){
 need(observationPaths({},protocol).some(([machine,path])=>machine===host&&path===root+'/deployment-manifest.json'),'观测位置不属于当前协议');
 need(!Object.hasOwn(manifest,'protocol')||manifest.protocol===protocol,'观测清单协议冲突');
 const input=protocol===V2?{...manifest,protocol}:manifest;
 const value=JSON.parse(execute('ssh',['-T',host,'node ~/'+root+'/deployment-manifest.mjs collect ~/'+root+' -'],JSON.stringify(input)));
 if(protocol===V2)need(value?.protocol===V2&&value.retired_files_sha256===digest(retiredInstallationFiles),'缺少完整退役检查');
 return value;
}
export async function collectMmv(plan,local,manifest,xianAck,request,commanderFiles,protocol=V1){
 manifestRoot(plan,protocol);
 need(protocol!==V2||commanderFiles===undefined,'新版观测不得传入 Commander 文件');
 const endpoint=`/api/brain/releases/${xianAck.release_id}`;
 const gate=await request(endpoint+'/gate');need(gate.deployed&&gate.actual_matches&&gate.current_observation_id===xianAck.observation_id,'xian正式观测已被其它release覆盖');
 const receipt=(await request(endpoint+'/observations/'+xianAck.observation_id)).observation;need(receipt?.release_id===xianAck.release_id,'xian ACK身份错误');
 const spec={manifest,local_manifest:local,xian_ack:xianAck,protocol};
 if(protocol===V1){
  spec.commander_files=commanderFiles===undefined?runtimeFiles():commanderFiles;
  spec.commander_releases=plan.commander_releases;
 }
 const measured=JSON.parse(run('ssh',['-T','mmv','python3 -c '+quote(readFileSync(join(HERE,'deployment-installed.py'),'utf8'))],JSON.stringify(spec)));
 need(protocol!==V2||measured.protocol===V2,'实际观测回执协议不符');
 if(protocol===V2){
  measured.dependencies=measurePrivatePg(local,manifest,xianAck,(host,root,m)=>{
   const value=collectInstalledRuntime(host,root,m,protocol);
   need(value.source_commit===m.source_commit&&digest(value.files)===digest(m.files),'依赖采集来源不符');
   return value.dependencies;
  });
 }
 const finalGate=await request(endpoint+'/gate');need(finalGate.deployed&&finalGate.actual_matches&&finalGate.current_observation_id===xianAck.observation_id,'采集期间xian正式观测变化');
 return{...measured,xian_formal_ack:{observation:receipt,gate:finalGate}};
}
export async function observeUnified({protocol=V1,plan,xianManifest,mmvManifest,options,collectXian,collectMmv:measureMmv,publish}){
 const paths=observationPaths(plan,protocol);
 for(const manifest of [xianManifest,mmvManifest])
  need(!Object.hasOwn(manifest,'protocol')||manifest.protocol===protocol,'安装清单与观测协议不一致');
 const installed=value=>protocol===V2?{...value,protocol}:value;
 const xianAck=installed(await observeDeployment({...options,host:'xian-m4',releaseId:plan.release_ids['xian-m4'],manifest:xianManifest,collect:collectXian}));
 await publish(...paths[0],xianAck);
 const aggregate=aggregateManifest(plan,mmvManifest);
 const mmvAck=await observeDeployment({...options,host:'mmv',releaseId:plan.release_ids.mmv,manifest:aggregate,collect:()=>measureMmv(aggregate,xianAck)});
 const view=installed(localManifestView(mmvManifest,mmvAck));
 await publish(...paths[1],view);
 await publish(...paths[2],view);
 return{xian:xianAck,mmv:view};
}
if(process.argv[1]&&realpathSync(process.argv[1])===realpathSync(fileURLToPath(import.meta.url))){
 try{
  const [planFile,xianFile,mmvFile]=process.argv.slice(2),env=process.env;
  const plan=JSON.parse(readFileSync(planFile)),xian=JSON.parse(readFileSync(xianFile)),mmv=JSON.parse(readFileSync(mmvFile));
  const protocol=fixedPackageProtocol(readDeploymentSource(join(HERE,'../..'),plan.source_commit,'services/phone-adb-controller/deployment-protocol.json'));
  if(protocol===V2){
   need(env.WF_PHONE_TRANSACTION&&env.WF_PHONE_PG_STAGE&&plan.protocol===V2,'缺新版部署事务或依赖暂存');
   bindPrivatePg([xian,mmv],env.WF_PHONE_PG_STAGE,plan.source_commit);
  }
  const request=brainRequest(env.BRAIN_URL,env.BRAIN_INTERNAL_TOKEN);await verifyDeploymentPlan(plan,request,join(HERE,'../..'));
  const previous=new Map();for(const [host,path]of observationPaths(plan,protocol))previous.set(host+':'+path,manifestHash(host,path));
  // observeDeployment传绝对URL，既有Brain request同时接受同origin绝对路径。
  const options={environment:'production',collector:env.WF_DEPLOY_COLLECTOR,attemptKey:env.WF_DEPLOY_ATTEMPT_KEY,brainUrl:env.BRAIN_URL,stateDir:env.WF_DEPLOY_STATE_DIR||join(homedir(),'.config/zenithjoy/deployments'),request};
  const result=await observeUnified({protocol,plan,xianManifest:xian,mmvManifest:mmv,options,
   collectXian:async m=>collectInstalledRuntime('xian-m4','bin-harvest',m,protocol),
   collectMmv:(manifest,ack)=>collectMmv(plan,mmv,manifest,ack,request,undefined,protocol),
   publish:async(host,path,value)=>atomicManifest(host,path,value,previous.get(host+':'+path),env.WF_PHONE_TRANSACTION?{id:env.WF_PHONE_TRANSACTION,sha:plan.source_commit,direction:'installed'}:undefined,protocol)});
  console.log(JSON.stringify(result));
 }catch(e){console.error(e.message);process.exitCode=1;}
}
