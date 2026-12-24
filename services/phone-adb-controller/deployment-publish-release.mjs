/** Versioned, self-contained publishing source package. Existing deployment admission serializes writers. */
import {execFileSync} from 'node:child_process';
import {existsSync,lstatSync,readFileSync,writeFileSync,mkdirSync,mkdtempSync,renameSync,rmSync,rmdirSync,symlinkSync,readlinkSync,realpathSync,readdirSync} from 'node:fs';
import {resolve,join,dirname,isAbsolute} from 'node:path';
import {homedir} from 'node:os';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {fixedSourceEnvironment,readDeploymentSource,workflowPins,skillOwner,resolvePinnedSkill} from './deployment-fixed-source.mjs';
const REPO='perfectuser21/zenithjoy-workspace',ENTRY='.agents/skills/multi-platform-publish';
const MANIFEST='publish-source-manifest.json';
const hash=b=>createHash('sha256').update(b).digest('hex');
const env=()=>({...fixedSourceEnvironment(),GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_SYSTEM:'/dev/null'});
function git(root,args,{local=false,input,maxBuffer=32*1024*1024,timeout=30000}={}){
 return execFileSync('git',['--literal-pathspecs','-C',root,...args],{env:{...env(),GIT_ALLOW_PROTOCOL:local?'file':''},stdio:[input===undefined?'ignore':'pipe','pipe','pipe'],input,timeout,maxBuffer});
}
function need(value,message){if(!value)throw Error(message);}
function checkPath(path){
 need(typeof path==='string'&&!isAbsolute(path)&&!path.includes('\\')&&!path.split('/').some(p=>!p||p==='.'||p==='..'),'发布文件路径无效');
}
function regular(root,path){
 checkPath(path);
 let current=resolve(root);for(const part of path.split('/')){current=join(current,part);need(!lstatSync(current).isSymbolicLink(),'发布文件不能经软链接');}
 need(lstatSync(current).isFile(),'发布文件不是普通文件');return readFileSync(current);
}
function safeDirectory(path){
 const absolute=resolve(path),parts=absolute.split('/').filter(Boolean);let current='/';
 for(const part of parts){current=join(current,part);if(!existsSync(current))mkdirSync(current);need(!lstatSync(current).isSymbolicLink()&&lstatSync(current).isDirectory(),'发布安装目录不能经软链接');}
 return absolute;
}
const base=home=>join(resolve(home),'.local/share/zenithjoy/publish-releases');
const V1='phone-package-transaction-v1',V2='phone-package-transaction-v2';
const links=home=>['.codex-team1/skills/multi-platform-publish'].map(p=>join(resolve(home),p));
function ownGit(source,revision,target,{cacheOnly=false}={}){
 need(/^[0-9a-f]{40}$/.test(revision)&&isAbsolute(source),'固定发布来源无效');safeDirectory(target);
 git(target,['init','--quiet']);git(target,['config','core.hooksPath','/dev/null']);
 git(target,['fetch','--quiet','--no-tags','--depth=1',source,revision],{local:true});
 // checkout attributes may rewrite bytes (eol/filter/encoding); materialize raw objects instead.
 git(target,['read-tree',revision]);git(target,['update-ref','--no-deref','HEAD',revision]);
 const rows=git(target,['ls-tree','-rz',revision]).toString().split('\0').filter(Boolean).map(row=>{
  const m=row.match(/^(100644|100755) blob ([0-9a-f]{40})\t(.+)$/s);if(!m&&cacheOnly)return null;need(m,'发布包含非普通Git文件');return {mode:m[1],oid:m[2],path:m[3]};
 }).filter(Boolean);
 const objects=git(target,['cat-file','--batch'],{input:rows.map(row=>row.oid+'\n').join(''),maxBuffer:256*1024*1024,timeout:60000});let offset=0;
 for(const row of rows){
  const end=objects.indexOf(10,offset),header=objects.subarray(offset,end).toString().split(' '),size=Number(header[2]);
  need(end>=offset&&header[0]===row.oid&&header[1]==='blob'&&Number.isSafeInteger(size)&&size>=0&&end+size+1<objects.length&&objects[end+size+1]===10,'Git对象批次不完整');
  const bytes=objects.subarray(end+1,end+1+size);offset=end+size+2;
  need(!isAbsolute(row.path)&&!row.path.split('/').some(part=>!part||part==='.'||part==='..'),'Git发布路径无效');
  safeDirectory(dirname(join(target,row.path)));writeFileSync(join(target,row.path),bytes,{flag:'wx',mode:row.mode==='100755'?0o755:0o644});
 }
 need(offset===objects.length,'Git对象批次多余字节');
 need(!existsSync(join(target,'.git/objects/info/alternates')),'发布Git对象不得共享可变源');
}
function skillCatalog(cache,revision,profile){
 const catalog=JSON.parse(git(cache,['cat-file','blob',revision+':distribution/catalog.json']));
 return catalog.profiles[profile].files.map(({path,source,sha256,mode})=>{
  checkPath(path);
  return {path,source,sha256,mode};
 });
}
export function publishSkillEntries(root,revision,lock){
 const cache=join(root,'.skills-source'),pins=workflowPins(root,revision);
 const entries=skillCatalog(cache,lock.revision,lock.profile).filter(entry=>!pins[skillOwner(entry.path)]);
 for(const [workflow,pin] of Object.entries(pins)){
  const selected=skillCatalog(cache,pin,lock.profile).filter(entry=>skillOwner(entry.path)===workflow);
  need(selected.length,'固定工作流没有发布文件');
  for(const entry of selected){
   need(['100644','100755'].includes(entry.mode),'固定工作流文件模式无效');
   const {bytes}=resolvePinnedSkill(cache,{...lock,revision:pin},entry.path);
   entries.push({...entry,source_revision:pin,bytes});
  }
 }
 return entries;
}
function installWorkflowSkills(stage,revision,lock,pins){
 const cache=join(stage,'.skills-source'),entries=publishSkillEntries(stage,revision,lock);
 for(const entry of skillCatalog(cache,lock.revision,lock.profile)){
  if(!pins[skillOwner(entry.path)])continue;
  need(hash(regular(stage,entry.path))===entry.sha256,'主锁文件摘要不符');
  rmSync(join(stage,entry.path));
 }
 for(const entry of entries){
  if(!entry.source_revision)continue;
  const target=join(stage,entry.path);
  safeDirectory(dirname(target));
  writeFileSync(target,entry.bytes,{flag:'wx',mode:entry.mode==='100755'?0o755:0o644});
 }
}
function closure(packageRoot,revision){
 need(/^[0-9a-f]{40}$/.test(revision),'发布版本必须为完整SHA');
 need(!lstatSync(packageRoot).isSymbolicLink()&&lstatSync(join(packageRoot,'.git')).isDirectory(),'发布包必须自带真实Git对象');
 need(git(packageRoot,['rev-parse','HEAD']).toString().trim()===revision,'发布包Git版本不符');
 need(!existsSync(join(packageRoot,'.git/objects/info/alternates')),'发布包不能共享Git对象');
 const files=new Map(),rows=git(packageRoot,['ls-tree','-rz',revision]).toString().split('\0').filter(Boolean);
 for(const row of rows){
  const m=row.match(/^(100644|100755) blob ([0-9a-f]{40})\t(.+)$/s);need(m,'发布包含非普通Git文件');
  const bytes=regular(packageRoot,m[3]),blob=createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
  need(blob===m[2],'发布Git文件字节漂移: '+m[3]);files.set(m[3],{path:m[3],sha256:hash(bytes),origin:'business'});
 }
 const lock=JSON.parse(readDeploymentSource(packageRoot,revision,'.skills-source.json'));
 need(lock.version===1&&lock.repository==='perfectuser21/zenithjoy-skills'&&/^[0-9a-f]{40}$/.test(lock.revision),'固定Skills锁无效');
 const cache=join(packageRoot,'.skills-source');need(!lstatSync(cache).isSymbolicLink()&&lstatSync(join(cache,'.git')).isDirectory(),'Skills必须自带独立Git对象');
 need(!existsSync(join(cache,'.git/objects/info/alternates')),'Skills对象不能共享');
 for(const entry of publishSkillEntries(packageRoot,revision,lock)){
  need(!files.has(entry.path),'Skill生成物不能覆盖业务代码');
  const bytes=entry.source_revision?regular(packageRoot,entry.path):readDeploymentSource(packageRoot,revision,entry.path);
  need(hash(bytes)===entry.sha256,'Skill依赖摘要不符');
  files.set(entry.path,{path:entry.path,sha256:entry.sha256,origin:'skills',source_path:entry.source,...(entry.source_revision?{source_revision:entry.source_revision}:{})});
 }
 const allowed=new Set([...files.keys(),MANIFEST,'.skills-source-state.json']);
 const inspect=(directory,prefix='')=>{for(const entry of readdirSync(directory,{withFileTypes:true})){
  const relative=prefix?prefix+'/'+entry.name:entry.name;
  if(!prefix&&['.git','.skills-source'].includes(entry.name))continue;
  need(!entry.isSymbolicLink(),'发布包额外路径不能是软链接');
  if(entry.isDirectory())inspect(join(directory,entry.name),relative);else need(allowed.has(relative),'发布包有未知额外文件: '+relative);
 }};inspect(packageRoot);
 need(files.has(ENTRY+'/SKILL.md')&&files.has(ENTRY+'/scripts/publish_catalog.py')&&[...files.keys()].some(p=>p.startsWith('.skills-runtime/')),'发布依赖闭包缺少入口、路由或运行手册');
 return {schema_version:1,source_repo:REPO,source_commit:revision,skills_source:{repository:lock.repository,revision:lock.revision,profile:lock.profile},files:[...files.values()].sort((a,b)=>a.path.localeCompare(b.path))};
}
export function verifyPublishRelease(packageRoot,revision){
 const expected=closure(packageRoot,revision),recorded=JSON.parse(regular(packageRoot,MANIFEST));
 need(JSON.stringify(recorded)===JSON.stringify(expected),'发布依赖闭包manifest不符');return expected;
}
export function buildPublishRelease(source,revision,{home=homedir()}={}){
 source=resolve(source);need(/^[0-9a-f]{40}$/.test(revision),'发布版本必须为完整SHA');
 const root=safeDirectory(base(home)),destination=join(root,revision);
 if(existsSync(destination)){verifyPublishRelease(destination,revision);return {package:destination,revision};}
 const stage=mkdtempSync(join(root,'.prepare-'+revision.slice(0,8)+'-'));
 try{
  ownGit(source,revision,stage);const lock=JSON.parse(git(stage,['show',`${revision}:.skills-source.json`]));
  ownGit(join(source,'.skills-source'),lock.revision,join(stage,'.skills-source'),{cacheOnly:true});
  // The just-restored Git script and pinned loader are checked by the existing bootstrap.
  execFileSync('python3',['-I',join(stage,'scripts/skills-source.py'),'install','--workspace',stage],{env:env(),stdio:['ignore','pipe','pipe'],timeout:120000,maxBuffer:32*1024*1024});
  execFileSync('python3',['-I',join(stage,'scripts/skills-source.py'),'verify','--workspace',stage],{env:env(),stdio:['ignore','pipe','pipe'],timeout:120000,maxBuffer:32*1024*1024});
  const pins=workflowPins(stage,revision);
  for(const pin of new Set(Object.values(pins))){
   git(join(stage,'.skills-source'),['fetch','--quiet','--no-tags','--depth=1',join(source,'.skills-source'),pin+':refs/workflow-skills/'+pin],{local:true});
  }
  if(Object.keys(pins).length)installWorkflowSkills(stage,revision,lock,pins);
  writeFileSync(join(stage,MANIFEST),JSON.stringify(closure(stage,revision)),{mode:0o600});
  verifyPublishRelease(stage,revision);renameSync(stage,destination);return {package:destination,revision};
 }finally{if(existsSync(stage))rmSync(stage,{recursive:true,force:true});}
}
function validatePackage(packageRoot,home){
 const path=resolve(packageRoot);need(dirname(path)===base(home)&&/^[0-9a-f]{40}$/.test(path.split('/').at(-1)),'发布安装根无效');
 safeDirectory(dirname(path));return {path,revision:path.split('/').at(-1),target:join(path,ENTRY)};
}
function atomicLink(path,target){const temp=path+'.publish-'+process.pid;try{symlinkSync(target,temp);renameSync(temp,path);}finally{rmSync(temp,{force:true});}}
function previousLinks(home){
 return links(home).map(path=>{
  safeDirectory(dirname(path));let before=null;
  try{need(lstatSync(path).isSymbolicLink(),'现有Skill入口不是链接，保留目录并拒绝');before=readlinkSync(path);const old=resolve(dirname(path),before);need(dirname(dirname(dirname(dirname(old))))===base(home)&&/^[0-9a-f]{40}$/.test(dirname(dirname(dirname(old))).split('/').at(-1))&&old.endsWith('/'+ENTRY),'现有Skill链接不属于固定发布目录');}catch(error){if(error.code!=='ENOENT')throw error;}
  return {path,before};
 });
}
function rollbackLink(path){
 const stat=lstatSync(path,{bigint:true,throwIfNoEntry:false});
 if(!stat)return {target:null};
 need(stat.isSymbolicLink(),'回退入口已被其他写者替换');
 return {target:readlinkSync(path),dev:stat.dev,ino:stat.ino};
}
function receiptProtocol(receipt){
 const implicit=!Object.hasOwn(receipt,'protocol');
 if(receipt.schema_version===1&&(implicit||receipt.protocol===V1))return V1;
 if(receipt.schema_version===2&&implicit)return V1; // 主线的默认单链接回执
 if(receipt.schema_version===2&&receipt.protocol===V2)return V2;
 throw Error('unsupported publish receipt protocol');
}
export function rollbackPublishRelease(receipt,{home=homedir()}={}){
 need(receipt && typeof receipt==='object','回执身份无效');
 receiptProtocol(receipt);
 const pkg=validatePackage(receipt.package,home),allowed=links(home);
 // 仅已登记的历史双链接回执可以回退旧入口。
 if(receipt.schema_version===1)allowed.push(join(resolve(home),'.openclaw/skills/multi-platform-publish'));
 need(receipt.revision===pkg.revision,'回执版本身份不符');
 need(receipt.links?.length===allowed.length&&new Set(receipt.links.map(r=>r.path)).size===allowed.length,'回退链接清单不完整');
 const checked=receipt.links.map(({path,before})=>{
  need(allowed.includes(path),'非法回退路径');
  if(before!==null){const previous=resolve(dirname(path),before);need(dirname(dirname(dirname(dirname(previous))))===base(home)&&/^[0-9a-f]{40}$/.test(dirname(dirname(dirname(previous))).split('/').at(-1))&&previous.endsWith('/'+ENTRY),'非法回退目标');}
  const current=rollbackLink(path);
  need(current.target===before||current.target===pkg.target,'回退CAS冲突，保留其他写者');
  return {path,before,current};
 });
 for(const {path,before,current} of checked){
  const live=rollbackLink(path);
  need(live.target===current.target&&live.dev===current.dev&&live.ino===current.ino,'回退CAS冲突，保留其他写者');
  if(live.target===before)continue;
  if(before===null)rmSync(path);else atomicLink(path,before);
 }
 return {...receipt,status:'rolled_back'};
}
function verifyCodexPublish(receipt,home){
 const script=fileURLToPath(new URL('./deployment-installed.py',import.meta.url));
 const info=JSON.parse(execFileSync('python3',['-I',script,'verify-publish'],{env:{HOME:home,PATH:process.env.PATH},encoding:'utf8',timeout:30000}));
 need(info.enabled===true&&info.scope==='user'&&info.name==='multi-platform-publish'&&info.path===join(receipt.package,ENTRY,'SKILL.md'),'Codex 实际加载的技能不属于本次发布');
 return info;
}
export function activatePublishRelease(packageRoot,{home=homedir(),protocol=V1,verifyActivated=verifyCodexPublish,persist=()=>{}}={}){
 need(protocol===V1||protocol===V2,'unsupported publish protocol');
 const pkg=validatePackage(packageRoot,home);verifyPublishRelease(pkg.path,pkg.revision);
 const receipt={schema_version:2,package:pkg.path,revision:pkg.revision,links:previousLinks(home),status:'prepared'};
 if(protocol===V2)receipt.protocol=protocol;
 persist(receipt);
 try{for(const row of receipt.links)atomicLink(row.path,pkg.target);receipt.skill=verifyActivated(receipt,home);receipt.status='active';persist(receipt);return receipt;}
 catch(error){persist(rollbackPublishRelease(receipt,{home}));throw error;}
}
function receiptFile(home,revision,protocol=V1){
 need(protocol===V1||protocol===V2,'unsupported publish protocol');
 need(/^[0-9a-f]{40}$/.test(revision),'非法发布事务版本');
 const root=safeDirectory(join(home,'.local/share/zenithjoy/publish-transactions',...(protocol===V2?['v2']:[])));
 return join(root,revision+'.json');
}
function newReceiptFile(home,revision,protocol=V1){
 const file=receiptFile(home,revision,protocol);
 if(protocol===V1)return file;
 try{lstatSync(file);}catch(error){if(error.code==='ENOENT')return file;throw error;}
 throw Error('发布回执已存在，拒绝覆盖');
}
// v2 独占整个技能入口。中断或可能已发生修改的失败保留占用，不按时间猜测所有权。
function withV2Publisher(home,operation){
 const root=safeDirectory(join(home,'.local/share/zenithjoy/publish-transactions/v2'));
 const lock=join(root,'.publisher.lock');
 try{mkdirSync(lock,{mode:0o700});}catch(error){if(error.code==='EEXIST')throw Error('发布事务占用，拒绝并发或接管未知状态');throw error;}
 const owner=lstatSync(lock);let safe=true;
 const phase={mutating(){safe=false;},verified(){safe=true;}};
 try{return operation(phase);}
 finally{
  if(safe){
   const current=lstatSync(lock);
   need(current.isDirectory()&&!current.isSymbolicLink()&&current.dev===owner.dev&&current.ino===owner.ino,'发布占用身份漂移');
   rmdirSync(lock);
  }
 }
}
function saveReceipt(file,data){const temp=file+'.tmp-'+process.pid;writeFileSync(temp,JSON.stringify(data),{mode:0o600,flag:'wx'});renameSync(temp,file);}
// 只有本次回退落盘并读回一致，才可从不确定状态恢复。原验收异常仍由调用方抛出。
function persistPublisher(file,receipt,phase){
 if(!phase||receipt.status!=='rolled_back')return saveReceipt(file,receipt);
 const restored=receipt.links.map(({path,before})=>{
  const link=rollbackLink(path);
  need(link.target===before,'回退入口未恢复');
  return link;
 });
 saveReceipt(file,receipt);
 const bytes=regular(dirname(file),file.split('/').at(-1));
 need(bytes.equals(Buffer.from(JSON.stringify(receipt))),'回退回执读回不一致');
 for(const [index,{path,before}] of receipt.links.entries()){
  const live=rollbackLink(path),expected=restored[index];
  need(live.target===before&&live.dev===expected.dev&&live.ino===expected.ino,'回退入口身份漂移');
 }
 phase.verified();
}
if(process.argv[1]&&realpathSync(process.argv[1])===fileURLToPath(import.meta.url)){
 try{
  const [action,arg,revision]=process.argv.slice(2),home=homedir();let result;
  if(action==='deploy-stdin'){
   const input=JSON.parse(readFileSync(0,'utf8'));
   need(input&&typeof input==='object'&&!Array.isArray(input),'invalid publish input');
   const protocol=Object.hasOwn(input,'protocol')?input.protocol:V1;
   need(protocol===V1||protocol===V2,'unsupported publish protocol');
   const publish=phase=>{
    const file=newReceiptFile(home,input.revision,protocol);const pkg=buildPublishRelease(input.source,input.revision,{home});
    phase?.mutating();const value=activatePublishRelease(pkg.package,{home,protocol,persist:r=>persistPublisher(file,r,phase)});phase?.verified();return value;
   };
   result=protocol===V2?withV2Publisher(home,publish):publish(null);
  }
  else if(action==='build')result=buildPublishRelease(arg,revision,{home});
  else if(action==='verify')result=verifyPublishRelease(arg,revision);
  else if(action==='deploy'){
   const file=newReceiptFile(home,revision),pkg=buildPublishRelease(arg,revision,{home});
   result=activatePublishRelease(pkg.package,{home,persist:r=>saveReceipt(file,r)});
  }else if(action==='rollback'){
   const protocol=revision===undefined?V1:revision;
   need(protocol===V1||protocol===V2,'unsupported publish protocol');
   const rollback=phase=>{
    const file=receiptFile(home,arg,protocol);let value;
    if(existsSync(file)){
     const receipt=JSON.parse(regular(dirname(file),file.split('/').at(-1)));
     need(receipt.revision===arg,'回执版本与请求身份不符');
     need(receiptProtocol(receipt)===protocol,'回执协议与请求不符');
     phase?.mutating();value=rollbackPublishRelease(receipt,{home});persistPublisher(file,value,phase);
    }else value={status:'not_activated'};
    return value;
   };
   result=protocol===V2?withV2Publisher(home,rollback):rollback(null);
  }else throw Error('未知发布操作');
  process.stdout.write(JSON.stringify(result)+'\n');
 }catch(error){process.stderr.write(error.message+'\n');process.exitCode=1;}
}
