import {pathToFileURL} from 'node:url';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,symlinkSync,readlinkSync,existsSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {execFileSync,spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
const hash=x=>createHash('sha256').update(x).digest('hex');
function concurrentPublisher(f,gate,target,protocol){
 const preload=join(f.top,'barrier.cjs');
 writeFileSync(preload,`const fs=require('node:fs'),original=fs.lstatSync,open=fs.openSync,write=fs.writeFileSync;let reached=false;
function barrier(){
 if(reached)return;reached=true;write(process.env.TEST_MARKER,'ready');
 const until=Date.now()+20000,cell=new Int32Array(new SharedArrayBuffer(4));
 while(!fs.existsSync(process.env.TEST_PEER)&&!fs.existsSync(process.env.TEST_RELEASE)){if(Date.now()>until)throw Error('test barrier timed out');Atomics.wait(cell,0,0,10)}
}
fs.lstatSync=function(path,...args){
 if(!reached&&String(path)===process.env.TEST_RECEIPT){
  try{return original.call(this,path,...args)}catch(error){
   if(error.code!=='ENOENT')throw error;barrier();throw error;
  }
 }
 return original.call(this,path,...args);
};
fs.openSync=function(path,flags,...args){if(String(path)===process.env.TEST_RECEIPT&&flags==='wx')barrier();return open.call(this,path,flags,...args)};
fs.writeFileSync=function(path,data,options){if(String(path)===process.env.TEST_RECEIPT&&options?.flag==='wx')barrier();return write.call(this,path,data,options)};
require('node:module').syncBuiltinESMExports();`);
 const script=releaseModule(f).pathname;
 return (id,revision=f.revision)=>new Promise((resolve,reject)=>{
  const child=spawn(process.execPath,[script,'deploy-stdin'],{env:{...process.env,HOME:f.home,NODE_OPTIONS:`--require=${preload}`,
   TEST_RECEIPT:target,TEST_RELEASE:join(gate,'release'),TEST_MARKER:join(gate,String(id)),TEST_PEER:join(gate,String(3-id))},stdio:['pipe','pipe','pipe']});
  let stdout='',stderr='';child.stdout.setEncoding('utf8').on('data',s=>stdout+=s);child.stderr.setEncoding('utf8').on('data',s=>stderr+=s);
  const timer=setTimeout(()=>child.kill('SIGKILL'),30000);
  child.on('error',error=>{clearTimeout(timer);reject(error)});
  child.on('close',(status,signal)=>{clearTimeout(timer);if(status!==0)writeFileSync(join(gate,'release'),'rejected');resolve({status,signal,stdout,stderr,revision})});
  child.stdin.end(JSON.stringify({source:f.source,revision,protocol}));
 });
}
test('CLI v2 同版本并发发布必须保留唯一回执和完整技能入口',async t=>{
 const {f,m,pkg}=await builtFixture(t);
 const protocol='phone-package-transaction-v2',root=join(f.home,'.local/share/zenithjoy/publish-transactions/v2');
 const receipt=join(root,f.revision+'.json'),gate=join(f.top,'barrier');
 mkdirSync(root,{recursive:true});mkdirSync(gate);mkdirSync(join(f.home,'.codex-team1/skills'),{recursive:true});
 const oldReceipt=join(dirname(root),f.revision+'.json'),oldBytes=Buffer.from('{"schema_version":1,"fixture":"retain old receipt"}');
 writeFileSync(oldReceipt,oldBytes);
 const run=concurrentPublisher(f,gate,receipt,protocol);
 const results=await Promise.all([run(1),run(2)]);
 assert.ok(results.every(result=>!result.signal),'测试子进程不得超时退出');
 const successes=results.filter(result=>result.status===0);
 assert.equal(successes.length,1,`两个并发发布必须恰有一个成功：${JSON.stringify(results)}`);
 assert.match(results.find(result=>result.status!==0).stderr,/冲突|占用|busy|held|concurr|lock|已存在|reservation/i);
 const record=JSON.parse(readFileSync(receipt,'utf8'));
 assert.equal(record.protocol,protocol);assert.equal(record.revision,f.revision);assert.equal(record.status,'active');
 const link=join(f.home,'.codex-team1/skills/multi-platform-publish');
 assert.equal(readlinkSync(link),join(pkg.package,'.agents/skills/multi-platform-publish'));
 assert.equal(readFileSync(join(link,'SKILL.md'),'utf8'),readFileSync(join(pkg.package,f.skill),'utf8'));
 assert.deepEqual(readFileSync(oldReceipt),oldBytes,'新事务不得覆盖历史回执');
 assert.equal(existsSync(join(f.home,'.openclaw')),false);
});
test('CLI v2 未知占用阻断发布和回滚，不清除占用',async t=>{
 const f=fixture(t),m=await import(releaseModule(f));
 m.buildPublishRelease(f.source,f.revision,{home:f.home});
 const lock=join(f.home,'.local/share/zenithjoy/publish-transactions/v2/.publisher.lock');
 mkdirSync(lock,{recursive:true});writeFileSync(join(lock,'unknown-owner'),'keep');
 const script=releaseModule(f).pathname;
 const options={env:{...process.env,HOME:f.home},encoding:'utf8',stdio:['pipe','pipe','pipe']};
 assert.throws(()=>execFileSync(process.execPath,[script,'deploy-stdin'],{...options,input:JSON.stringify({source:f.source,revision:f.revision,protocol:'phone-package-transaction-v2'})}),/占用|lock|busy/i);
 assert.throws(()=>execFileSync(process.execPath,[script,'rollback',f.revision,'phone-package-transaction-v2'],{...options,input:''}),/占用|lock|busy/i);
 assert.equal(readFileSync(join(lock,'unknown-owner'),'utf8'),'keep');
 assert.equal(existsSync(join(f.home,'.codex-team1/skills/multi-platform-publish')),false);
 assert.equal(existsSync(join(f.home,'.openclaw')),false);
});
test('CLI v2 进程中断后保留占用并阻断后续操作',async t=>{
 const f=fixture(t),m=await import(releaseModule(f));
 m.buildPublishRelease(f.source,f.revision,{home:f.home});
 const root=join(f.home,'.local/share/zenithjoy/publish-transactions/v2');mkdirSync(root,{recursive:true});
 const lock=join(root,'.publisher.lock'),receipt=join(root,f.revision+'.json'),marker=join(f.top,'process-entered');
 const preload=join(f.top,'pause.cjs');
 writeFileSync(preload,`const fs=require('node:fs'),original=fs.lstatSync;fs.lstatSync=function(path,...args){if(String(path)===process.env.TEST_RECEIPT){fs.writeFileSync(process.env.TEST_MARKER,'entered');const cell=new Int32Array(new SharedArrayBuffer(4));for(;;)Atomics.wait(cell,0,0,1000)}return original.call(this,path,...args)};require('node:module').syncBuiltinESMExports();`);
 const script=releaseModule(f).pathname;
 const child=spawn(process.execPath,[script,'deploy-stdin'],{env:{...process.env,HOME:f.home,NODE_OPTIONS:`--require=${preload}`,TEST_RECEIPT:receipt,TEST_MARKER:marker},stdio:['pipe','ignore','ignore']});
 t.after(()=>{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL')});
 child.stdin.end(JSON.stringify({source:f.source,revision:f.revision,protocol:'phone-package-transaction-v2'}));
 const until=Date.now()+15000;
 while(!existsSync(marker)&&Date.now()<until)await new Promise(resolve=>setTimeout(resolve,25));
 assert.ok(existsSync(marker),'子进程未抵达受控中断点');
 const stopped=new Promise(resolve=>child.once('close',(_code,signal)=>resolve(signal)));child.kill('SIGKILL');
 assert.equal(await stopped,'SIGKILL');
 assert.ok(existsSync(lock),'中断后必须保留占用，禁止自动接管');
 const options={env:{...process.env,HOME:f.home},encoding:'utf8',stdio:['pipe','pipe','pipe']};
 assert.throws(()=>execFileSync(process.execPath,[script,'rollback',f.revision,'phone-package-transaction-v2'],{...options,input:''}),/占用|lock|busy/i);
 assert.throws(()=>execFileSync(process.execPath,[script,'deploy-stdin'],{...options,input:JSON.stringify({source:f.source,revision:f.revision,protocol:'phone-package-transaction-v2'})}),/占用|lock|busy/i);
 assert.ok(existsSync(lock));
 assert.equal(existsSync(join(f.home,'.codex-team1/skills/multi-platform-publish')),false);
});
test('CLI v2 不释放被替换的占用目录',async t=>{
 const f=fixture(t),m=await import(releaseModule(f));m.buildPublishRelease(f.source,f.revision,{home:f.home});
 const root=join(f.home,'.local/share/zenithjoy/publish-transactions/v2');mkdirSync(root,{recursive:true});
 const lock=join(root,'.publisher.lock'),preload=join(f.top,'replace-lock.cjs');
 writeFileSync(preload,`const fs=require('node:fs'),original=fs.lstatSync;let seen=0;fs.lstatSync=function(path,...args){if(String(path)===process.env.TEST_LOCK&&++seen===2){fs.renameSync(path,path+'.original');fs.mkdirSync(path);fs.writeFileSync(path+'/unknown-owner','keep')}return original.call(this,path,...args)};require('node:module').syncBuiltinESMExports();`);
 const script=releaseModule(f).pathname;
 assert.throws(()=>execFileSync(process.execPath,[script,'deploy-stdin'],{env:{...process.env,HOME:f.home,NODE_OPTIONS:`--require=${preload}`,TEST_LOCK:lock},input:JSON.stringify({source:f.source,revision:f.revision,protocol:'phone-package-transaction-v2'}),encoding:'utf8',stdio:['pipe','pipe','pipe']}),/占用身份漂移/);
 assert.equal(readFileSync(join(lock,'unknown-owner'),'utf8'),'keep');
 assert.ok(existsSync(lock+'.original'),'原占用目录亦须保留');
});
test('CLI v2 入口已切换后中断仍保留占用及原始回执',async t=>{
 const {f,m,pkg}=await builtFixture(t);
 const root=join(f.home,'.local/share/zenithjoy/publish-transactions/v2');mkdirSync(root,{recursive:true});
 const lock=join(root,'.publisher.lock'),receipt=join(root,f.revision+'.json'),marker=join(f.top,'entry-switched');
 const entry=join(f.home,'.codex-team1/skills/multi-platform-publish'),preload=join(f.top,'pause-after-link.cjs');
 writeFileSync(preload,`const fs=require('node:fs'),original=fs.renameSync;fs.renameSync=function(a,b){const result=original.call(this,a,b);if(String(b)===process.env.TEST_ENTRY){fs.writeFileSync(process.env.TEST_MARKER,'switched');const cell=new Int32Array(new SharedArrayBuffer(4));for(;;)Atomics.wait(cell,0,0,1000)}return result};require('node:module').syncBuiltinESMExports();`);
 const script=releaseModule(f).pathname;
 const child=spawn(process.execPath,[script,'deploy-stdin'],{env:{...process.env,HOME:f.home,NODE_OPTIONS:`--require=${preload}`,TEST_ENTRY:entry,TEST_MARKER:marker},stdio:['pipe','ignore','ignore']});
 t.after(()=>{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL')});
 child.stdin.end(JSON.stringify({source:f.source,revision:f.revision,protocol:'phone-package-transaction-v2'}));
 const until=Date.now()+15000;
 while(!existsSync(marker)&&Date.now()<until)await new Promise(resolve=>setTimeout(resolve,25));
 assert.ok(existsSync(marker),'子进程未抵达入口切换中断点');
 const stopped=new Promise(resolve=>child.once('close',(_code,signal)=>resolve(signal)));child.kill('SIGKILL');assert.equal(await stopped,'SIGKILL');
 const before=readFileSync(receipt);assert.equal(JSON.parse(before).status,'prepared');
 assert.equal(readlinkSync(entry),join(pkg.package,'.agents/skills/multi-platform-publish'));assert.ok(existsSync(lock));
 assert.throws(()=>execFileSync(process.execPath,[script,'rollback',f.revision,'phone-package-transaction-v2'],{env:{...process.env,HOME:f.home},encoding:'utf8',stdio:['ignore','pipe','pipe']}),/占用|lock|busy/i);
 assert.deepEqual(readFileSync(receipt),before);assert.ok(existsSync(lock));
 assert.equal(readlinkSync(entry),join(pkg.package,'.agents/skills/multi-platform-publish'));
});
test('CLI v2 不清除占用目录中的未知内容',async t=>{
 const f=fixture(t),m=await import(releaseModule(f));m.buildPublishRelease(f.source,f.revision,{home:f.home});
 const root=join(f.home,'.local/share/zenithjoy/publish-transactions/v2');mkdirSync(root,{recursive:true});
 const lock=join(root,'.publisher.lock'),receipt=join(root,f.revision+'.json'),preload=join(f.top,'contaminate-lock.cjs');
 writeFileSync(preload,`const fs=require('node:fs'),original=fs.renameSync;fs.renameSync=function(a,b){const result=original.call(this,a,b);if(String(b)===process.env.TEST_RECEIPT&&JSON.parse(fs.readFileSync(b,'utf8')).status==='active')fs.writeFileSync(process.env.TEST_LOCK+'/unknown-owner','keep');return result};require('node:module').syncBuiltinESMExports();`);
 const script=releaseModule(f).pathname;
 assert.throws(()=>execFileSync(process.execPath,[script,'deploy-stdin'],{env:{...process.env,HOME:f.home,NODE_OPTIONS:`--require=${preload}`,TEST_LOCK:lock,TEST_RECEIPT:receipt},input:JSON.stringify({source:f.source,revision:f.revision,protocol:'phone-package-transaction-v2'}),encoding:'utf8',stdio:['pipe','pipe','pipe']}),/ENOTEMPTY|not empty|Directory not empty/i);
 assert.equal(readFileSync(join(lock,'unknown-owner'),'utf8'),'keep');
});
test('CLI v2 不同版本并发发布不得同时占有同一技能入口',async t=>{
 const f=fixture(t),m=await import(releaseModule(f));
 const first=m.buildPublishRelease(f.source,f.revision,{home:f.home});
 f.put(f.source,'extra-runtime-contract.json','{"fixed":"second concurrent release"}\n');
 const otherRevision=f.commit(f.source),second=m.buildPublishRelease(f.source,otherRevision,{home:f.home});
 const protocol='phone-package-transaction-v2',root=join(f.home,'.local/share/zenithjoy/publish-transactions/v2');
 const link=join(f.home,'.codex-team1/skills/multi-platform-publish'),gate=join(f.top,'barrier-different');
 mkdirSync(root,{recursive:true});mkdirSync(gate);mkdirSync(dirname(link),{recursive:true});
 const oldReceipt=join(dirname(root),f.revision+'.json'),oldBytes=Buffer.from('{"schema_version":1,"fixture":"preserve legacy"}');
 writeFileSync(oldReceipt,oldBytes);
 const run=concurrentPublisher(f,gate,link,protocol);
 const results=await Promise.all([run(1,f.revision),run(2,otherRevision)]);
 assert.ok(results.every(result=>!result.signal),'测试子进程不得超时退出');
 const successes=results.filter(result=>result.status===0),rejected=results.filter(result=>result.status!==0);
 if(successes.length===2)assert.ok(existsSync(join(gate,'1'))&&existsSync(join(gate,'2')),'两个成功进程必须均抵达技能入口屏障');
 assert.equal(successes.length,1,`同一技能入口只允许一个成功：${JSON.stringify(results)}`);
 assert.match(rejected[0].stderr,/冲突|占用|busy|held|concurr|lock|已存在|active|reservation/i,'另一事务必须明确拒绝');
 const winner=successes[0].revision,loser=rejected[0].revision;
 const record=JSON.parse(readFileSync(join(root,winner+'.json'),'utf8'));
 assert.equal(record.protocol,protocol);assert.equal(record.revision,winner);assert.equal(record.status,'active');
 const loserPath=join(root,loser+'.json');
 if(existsSync(loserPath))assert.notEqual(JSON.parse(readFileSync(loserPath,'utf8')).status,'active');
 assert.equal(readlinkSync(link),join(winner===f.revision?first.package:second.package,'.agents/skills/multi-platform-publish'));
 assert.deepEqual(readFileSync(oldReceipt),oldBytes,'新事务不得覆盖历史回执');
 assert.ok(existsSync(join(first.package,f.skill))&&existsSync(join(second.package,f.skill)),'两份技能实体必须保留');
 assert.equal(existsSync(join(f.home,'.openclaw')),false);
});
async function builtFixture(t){
 const f=fixture(t),m=await import(releaseModule(f));return {f,m,pkg:m.buildPublishRelease(f.source,f.revision,{home:f.home})};
}
function cli(f,script=releaseModule(f)){
 return (args,input)=>JSON.parse(execFileSync(process.execPath,[script.pathname,...args],{env:{...process.env,HOME:f.home},input,encoding:'utf8',stdio:['pipe','pipe','pipe']}));
}
function fixture(t){
 const top=realpathSync(mkdtempSync(join(tmpdir(),'publish-release-')));t.after(()=>rmSync(top,{recursive:true,force:true}));
 const home=join(top,'home'),source=join(top,'business'),central=join(source,'.skills-source');mkdirSync(central,{recursive:true});mkdirSync(home);
 const git=(root,...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 for(const root of [source,central]){git(root,'init','-q','-b','cp-fixture');git(root,'config','core.hooksPath','/dev/null');}
 const put=(root,path,bytes)=>{mkdirSync(dirname(join(root,path)),{recursive:true});writeFileSync(join(root,path),bytes);};
 const skill='.agents/skills/multi-platform-publish/SKILL.md',runtime='.skills-runtime/android-publish/SKILL.md';
 const payloads={[skill]:'---\nname: multi-platform-publish\ndescription: fixture publish\n---\n# publishing skill\n',[runtime]:'# fixed phone base\n','.agents/skills/multi-platform-publish/references/catalog.json':'{"routes":[]}\n'};
 const files=Object.entries(payloads).map(([path,payload],i)=>{put(central,'manual-'+i,payload);return {path,source:'manual-'+i,sha256:hash(payload),mode:'100644'};});
 put(central,'distribution/catalog.json',JSON.stringify({version:1,profiles:{zenithjoy:{files}}}));
 const loader='import argparse,json,pathlib,hashlib\np=argparse.ArgumentParser();p.add_argument("command");p.add_argument("--workspace");p.add_argument("--source");a=p.parse_args();w=pathlib.Path(a.workspace);s=pathlib.Path(a.source);c=json.loads((s/"distribution/catalog.json").read_text());files=c["profiles"]["zenithjoy"]["files"];\nfor e in files:\n b=(s/e["source"]).read_bytes();assert hashlib.sha256(b).hexdigest()==e["sha256"];t=w/e["path"];t.parent.mkdir(parents=True,exist_ok=True);t.write_bytes(b) if a.command=="install" else None;assert t.read_bytes()==b\n';
 put(central,'distribution/skills_source.py',loader);
 const commit=root=>{git(root,'add','.');git(root,'-c','user.name=fixture','-c','user.email=fixture@example.invalid','commit','-qm','fixture');return git(root,'rev-parse','HEAD');};
 const centralSha=commit(central);put(source,'scripts/skills-source.py',readFileSync(new URL('../../../scripts/skills-source.py',import.meta.url)));
 put(source,'.skills-source.json',JSON.stringify({version:1,repository:'perfectuser21/zenithjoy-skills',revision:centralSha,profile:'zenithjoy',loader_sha256:hash(loader)}));
 put(source,'.gitignore','.skills-source/\n.skills-runtime/\n.agents/skills/multi-platform-publish/SKILL.md\n.agents/skills/multi-platform-publish/references/\n');
 put(source,'.agents/skills/multi-platform-publish/scripts/publish_catalog.py','from pathlib import Path\nr=Path(__file__).resolve().parents[4];print((r/".skills-runtime/android-publish/SKILL.md").read_text())\n');
 put(source,'extra-runtime-contract.json','{"fixed":true}\n');const revision=commit(source);
 return {top,home,source,revision,put,git,commit,runtime,skill};
}
test('published package owns both Git histories, full dependency closure and survives source deletion',async t=>{
 const f=fixture(t),m=await import(releaseModule(f));const result=m.buildPublishRelease(f.source,f.revision,{home:f.home});
 assert.equal(result.package,join(f.home,'.local/share/zenithjoy/publish-releases',f.revision));
 rmSync(f.source,{recursive:true,force:true});const report=m.verifyPublishRelease(result.package,f.revision);
 assert.ok(report.files.some(x=>x.path===f.runtime));assert.ok(report.files.some(x=>x.path==='extra-runtime-contract.json'));
 assert.match(execFileSync('python3',[join(result.package,'.agents/skills/multi-platform-publish/scripts/publish_catalog.py')],{encoding:'utf8'}),/fixed phone base/);
 writeFileSync(join(result.package,f.runtime),'changed dependency');assert.throws(()=>m.verifyPublishRelease(result.package,f.revision),/漂移|checksum|不符/);
});
test('atomic activation keeps prior package and rolls links back on verification failure',async t=>{
 const f=fixture(t),m=await import(releaseModule(f));const first=m.buildPublishRelease(f.source,f.revision,{home:f.home});
 m.activatePublishRelease(first.package,{home:f.home});const link=join(f.home,'.codex-team1/skills/multi-platform-publish'),before=readlinkSync(link);
 f.put(f.source,'extra-runtime-contract.json','{"fixed":"new"}\n');const next=f.commit(f.source),second=m.buildPublishRelease(f.source,next,{home:f.home});
 assert.throws(()=>m.activatePublishRelease(second.package,{home:f.home,verifyActivated(){throw Error('official verification failed');}}),/official verification failed/);
 assert.equal(readlinkSync(link),before);assert.ok(existsSync(first.package));
 const receipt=m.activatePublishRelease(second.package,{home:f.home});assert.notEqual(readlinkSync(link),before);
 m.rollbackPublishRelease(receipt,{home:f.home});assert.equal(readlinkSync(link),before);assert.ok(existsSync(second.package));
 assert.equal(existsSync(join(f.home,'.openclaw/skills/multi-platform-publish')),false);
});
test('activation rejects foreign directories and package symlink escape without replacing existing entries',async t=>{
 const f=fixture(t),m=await import(releaseModule(f)),result=m.buildPublishRelease(f.source,f.revision,{home:f.home});
 const entry=join(f.home,'.codex-team1/skills/multi-platform-publish');mkdirSync(entry,{recursive:true});writeFileSync(join(entry,'keep'),'existing directory');
 assert.throws(()=>m.activatePublishRelease(result.package,{home:f.home}),/链接|目录/);assert.equal(readFileSync(join(entry,'keep'),'utf8'),'existing directory');
 rmSync(entry,{recursive:true});rmSync(join(result.package,f.runtime));symlinkSync(join(f.top,'outside'),join(result.package,f.runtime));assert.throws(()=>m.activatePublishRelease(result.package,{home:f.home}),/链接/);
});
test('package materialization preserves raw Git bytes despite checkout eol attributes',async t=>{
 const f=fixture(t),m=await import(releaseModule(f));
 f.put(f.source,'.gitattributes','*.bat text eol=crlf\n');f.put(f.source,'runner.bat','echo fixed\n');const revision=f.commit(f.source);
 const result=m.buildPublishRelease(f.source,revision,{home:f.home});
 assert.equal(readFileSync(join(result.package,'runner.bat'),'utf8'),f.git(f.source,'show',revision+':runner.bat')+'\n');
 m.verifyPublishRelease(result.package,revision);
});
test('unrelated central symlink is not materialized into the independent Skill cache',async t=>{
 const f=fixture(t),m=await import(releaseModule(f)),central=join(f.source,'.skills-source');
 symlinkSync('/outside/device-runtime',join(central,'douyin-phone-runtime'));const centralRevision=f.commit(central);
 const lock=JSON.parse(readFileSync(join(f.source,'.skills-source.json')));lock.revision=centralRevision;f.put(f.source,'.skills-source.json',JSON.stringify(lock));
 const revision=f.commit(f.source),result=m.buildPublishRelease(f.source,revision,{home:f.home});
 assert.equal(existsSync(join(result.package,'.skills-source/douyin-phone-runtime')),false);m.verifyPublishRelease(result.package,revision);
});
test('CLI durable receipt restores managed entries after official observation failure',t=>{
 const f=fixture(t),run=cli(f);
 const first=run(['deploy-stdin'],JSON.stringify({source:f.source,revision:f.revision}));
 const link=join(f.home,'.codex-team1/skills/multi-platform-publish'),before=readlinkSync(link);
 f.put(f.source,'extra-runtime-contract.json','{"fixed":"cli-new"}\n');const next=f.commit(f.source);
 run(['deploy-stdin'],JSON.stringify({source:f.source,revision:next}));assert.notEqual(readlinkSync(link),before);
 const result=run(['rollback',next]);assert.equal(result.status,'rolled_back');assert.equal(readlinkSync(link),before);
 assert.equal(run(['rollback',next]).status,'rolled_back');assert.ok(existsSync(first.package));
});
function historicReceipt(receipt){
 const legacy=receipt.links[0].path.replace('/.codex-team1/','/.openclaw/');
 mkdirSync(dirname(legacy),{recursive:true});symlinkSync(readlinkSync(receipt.links[0].path),legacy);
 return {...receipt,schema_version:1,links:[...receipt.links,{path:legacy,before:null}]};
}
test('v2 发布技能：失败回滚及成功回退只更新 Codex，旧入口和技能文件保持不变',async t=>{
 const f=fixture(t),m=await import(releaseModule(f));
 const first=m.buildPublishRelease(f.source,f.revision,{home:f.home});
 const v1Receipt=historicReceipt(m.activatePublishRelease(first.package,{home:f.home}));
 const legacy=join(f.home,'.openclaw/skills/multi-platform-publish');
 const codex=join(f.home,'.codex-team1/skills/multi-platform-publish');
 const original=readlinkSync(legacy),originalSkill=readFileSync(join(first.package,f.skill),'utf8');
 assert.equal(readlinkSync(codex),original);
 f.put(f.source,'extra-runtime-contract.json','{"fixed":"retirement-v2"}\n');
 const next=f.commit(f.source),second=m.buildPublishRelease(f.source,next,{home:f.home});
 const protocol='phone-package-transaction-v2';
 assert.throws(()=>m.activatePublishRelease(second.package,{home:f.home,protocol,verifyActivated(){throw Error('模拟验收失败');}}),/模拟验收失败/);
 assert.equal(readlinkSync(codex),original);
 assert.equal(readlinkSync(legacy),original);
 const receipt=m.activatePublishRelease(second.package,{home:f.home,protocol});
 assert.notEqual(readlinkSync(codex),original);
 assert.equal(readlinkSync(legacy),original,'v2 不得改变旧链接');
 assert.equal(readFileSync(join(first.package,f.skill),'utf8'),originalSkill);
 m.rollbackPublishRelease(receipt,{home:f.home});
 assert.equal(readlinkSync(codex),original);
 assert.equal(readlinkSync(legacy),original);
 assert.equal(readFileSync(join(second.package,f.skill),'utf8'),originalSkill);
 m.rollbackPublishRelease(v1Receipt,{home:f.home});
 assert.equal(existsSync(codex),false);
 assert.equal(existsSync(legacy),false);
 assert.ok(existsSync(join(first.package,f.skill))&&existsSync(join(second.package,f.skill)));
});
test('v2 全新发布不创建 OpenClaw 目录，技能入口指向固定发布包',async t=>{
 const {f,m,pkg}=await builtFixture(t);
 const receipt=m.activatePublishRelease(pkg.package,{home:f.home,protocol:'phone-package-transaction-v2'});
 const codex=join(f.home,'.codex-team1/skills/multi-platform-publish');
 assert.equal(receipt.skill.path,join(pkg.package,f.skill));assert.equal(existsSync(join(f.home,'.openclaw')),false,'v2 不能创建旧目录');
 assert.equal(readlinkSync(codex),join(pkg.package,'.agents/skills/multi-platform-publish'));
 assert.equal(readFileSync(join(codex,'SKILL.md'),'utf8'),readFileSync(join(pkg.package,f.skill),'utf8'));
 m.rollbackPublishRelease(receipt,{home:f.home});
 assert.equal(existsSync(codex),false);
 assert.equal(existsSync(join(f.home,'.openclaw')),false);
 assert.ok(existsSync(join(pkg.package,f.skill)));
});
test('发布拒绝未知协议和回执身份冲突，保留当前技能入口',async t=>{
 const {f,m,pkg}=await builtFixture(t);
 for(const protocol of ['phone-package-transaction-v999','',null]){
  assert.throws(()=>m.activatePublishRelease(pkg.package,{home:f.home,protocol}),/protocol|协议/i);
  assert.equal(existsSync(join(f.home,'.codex-team1/skills/multi-platform-publish')),false);
  assert.equal(existsSync(join(f.home,'.openclaw')),false);
 }
 const receipt=m.activatePublishRelease(pkg.package,{home:f.home,protocol:'phone-package-transaction-v2'});
 const codex=join(f.home,'.codex-team1/skills/multi-platform-publish'),before=readlinkSync(codex);
 assert.throws(()=>m.rollbackPublishRelease({...receipt,revision:'a'.repeat(40)},{home:f.home}),/身份|版本|revision|identity/i);
 assert.equal(readlinkSync(codex),before);
 assert.throws(()=>m.rollbackPublishRelease({...receipt,protocol:'phone-package-transaction-v999'},{home:f.home}),/protocol|协议/i);
 assert.equal(readlinkSync(codex),before);
});
test('历史发布回执版本与包路径不一致时不得改变两个技能入口',async t=>{
 const {f,m,pkg}=await builtFixture(t);
 const receipt=historicReceipt(m.activatePublishRelease(pkg.package,{home:f.home}));
 const codex=join(f.home,'.codex-team1/skills/multi-platform-publish');
 const legacy=join(f.home,'.openclaw/skills/multi-platform-publish');
 const codexBefore=readlinkSync(codex),legacyBefore=readlinkSync(legacy);
 const wrongRevision=f.revision==='a'.repeat(40)?'b'.repeat(40):'a'.repeat(40);
 assert.throws(()=>m.rollbackPublishRelease({...receipt,revision:wrongRevision},{home:f.home}),/身份|版本|revision|identity/i);
 assert.equal(readlinkSync(codex),codexBefore);
 assert.equal(readlinkSync(legacy),legacyBefore);
});
test('CLI v2 全新发布只建立 Codex 入口并以持久回执回滚',t=>{
 const f=fixture(t),run=cli(f);
 const protocol='phone-package-transaction-v2';
 const activated=run(['deploy-stdin'],JSON.stringify({source:f.source,revision:f.revision,protocol}));
 const codex=join(f.home,'.codex-team1/skills/multi-platform-publish');
 const legacy=join(f.home,'.openclaw');
 const receiptPath=join(f.home,'.local/share/zenithjoy/publish-transactions/v2',f.revision+'.json');
 assert.equal(existsSync(legacy),false,'v2 不能创建旧目录');
 assert.equal(readlinkSync(codex),join(activated.package,'.agents/skills/multi-platform-publish'));
 const persisted=JSON.parse(readFileSync(receiptPath,'utf8'));
 assert.equal(persisted.schema_version,2);
 assert.equal(persisted.protocol,protocol);
 assert.equal(persisted.revision,f.revision);
 assert.equal(run(['rollback',f.revision,protocol]).status,'rolled_back');
 assert.equal(existsSync(codex),false);
 assert.equal(existsSync(legacy),false);
 assert.ok(existsSync(join(activated.package,f.skill)),'回滚须保留技能实体');
});
test('CLI v2 回滚保留历史旧入口和技能包',t=>{
 const f=fixture(t),run=cli(f);
 const first=run(['deploy-stdin'],JSON.stringify({source:f.source,revision:f.revision}));
 const codex=join(f.home,'.codex-team1/skills/multi-platform-publish');
 const legacy=join(f.home,'.openclaw/skills/multi-platform-publish');
 historicReceipt(first);const before=readlinkSync(legacy);
 assert.equal(readlinkSync(codex),before);
 f.put(f.source,'extra-runtime-contract.json','{"fixed":"cli-retirement-v2"}\n');
 const next=f.commit(f.source);
 const second=run(['deploy-stdin'],JSON.stringify({source:f.source,revision:next,protocol:'phone-package-transaction-v2'}));
 assert.equal(readlinkSync(legacy),before,'v2 不能改历史旧入口');
 assert.notEqual(readlinkSync(codex),before);
 assert.equal(run(['rollback',next,'phone-package-transaction-v2']).status,'rolled_back');
 assert.equal(readlinkSync(legacy),before);
 assert.equal(readlinkSync(codex),before);
 assert.ok(existsSync(join(first.package,f.skill))&&existsSync(join(second.package,f.skill)));
});
test('CLI 发布未知协议须在建立技能入口前拒绝',t=>{
 const f=fixture(t),script=releaseModule(f);
 const input=JSON.stringify({source:f.source,revision:f.revision,protocol:'phone-package-transaction-v999'});
 assert.throws(()=>execFileSync(process.execPath,[script.pathname,'deploy-stdin'],{env:{...process.env,HOME:f.home},input,encoding:'utf8',stdio:['pipe','pipe','pipe']}),/protocol|协议/i);
 assert.equal(existsSync(join(f.home,'.codex-team1/skills/multi-platform-publish')),false);
 assert.equal(existsSync(join(f.home,'.openclaw')),false);
});
test('CLI 回执文件名与回执版本不一致时拒绝回滚并保留技能入口',t=>{
 const f=fixture(t),run=cli(f);
 run(['deploy-stdin'],JSON.stringify({source:f.source,revision:f.revision,protocol:'phone-package-transaction-v2'}));
 const codex=join(f.home,'.codex-team1/skills/multi-platform-publish'),before=readlinkSync(codex);
 const transactions=join(f.home,'.local/share/zenithjoy/publish-transactions/v2');
 const wrongRevision=f.revision==='a'.repeat(40)?'b'.repeat(40):'a'.repeat(40);
 writeFileSync(join(transactions,wrongRevision+'.json'),readFileSync(join(transactions,f.revision+'.json')));
 assert.throws(()=>run(['rollback',wrongRevision,'phone-package-transaction-v2']),/回执版本与请求身份不符/);
 assert.equal(readlinkSync(codex),before);
 assert.equal(existsSync(join(f.home,'.openclaw')),false);
 assert.equal(run(['rollback',f.revision,'phone-package-transaction-v2']).status,'rolled_back');
});
test('CLI 同一版本 v1 和 v2 回执并存且各自回滚',t=>{
 const f=fixture(t),run=cli(f);
 run(['deploy-stdin'],JSON.stringify({source:f.source,revision:f.revision}));
 const codex=join(f.home,'.codex-team1/skills/multi-platform-publish');
 const legacy=join(f.home,'.openclaw/skills/multi-platform-publish');
 const receipt=join(f.home,'.local/share/zenithjoy/publish-transactions',f.revision+'.json');
 const beforeReceipt=readFileSync(receipt),beforeCodex=readlinkSync(codex);assert.equal(existsSync(join(f.home,'.openclaw')),false);
 run(['deploy-stdin'],JSON.stringify({source:f.source,revision:f.revision,protocol:'phone-package-transaction-v2'}));
 const receiptV2=join(f.home,'.local/share/zenithjoy/publish-transactions/v2',f.revision+'.json');
 assert.equal(JSON.parse(readFileSync(receiptV2,'utf8')).protocol,'phone-package-transaction-v2');
 assert.deepEqual(readFileSync(receipt),beforeReceipt);
 assert.equal(readlinkSync(codex),beforeCodex);
 assert.equal(existsSync(legacy),false);
 assert.equal(run(['rollback',f.revision,'phone-package-transaction-v2']).status,'rolled_back');
 assert.deepEqual(readFileSync(receipt),beforeReceipt);
 assert.equal(readlinkSync(codex),beforeCodex);
 assert.equal(existsSync(legacy),false);
 assert.equal(run(['rollback',f.revision]).status,'rolled_back');
 assert.equal(existsSync(codex),false);
 assert.equal(existsSync(legacy),false);
});
test('CLI 同一版本 v1 原有重复发布行为保持，v2 同版本重复发布拒绝覆盖回执',t=>{
 const f=fixture(t),run=cli(f);
 const input={source:f.source,revision:f.revision};
 run(['deploy-stdin'],JSON.stringify(input));
 const compatibility=run(['deploy-stdin'],JSON.stringify({...input,protocol:'phone-package-transaction-v1'}));
 assert.equal(compatibility.revision,f.revision);assert.equal(compatibility.schema_version,2);
 assert.equal(compatibility.links.length,1);assert.equal(existsSync(join(f.home,'.openclaw')),false);
 const v2={...input,protocol:'phone-package-transaction-v2'};
 run(['deploy-stdin'],JSON.stringify(v2));
 const file=join(f.home,'.local/share/zenithjoy/publish-transactions/v2',f.revision+'.json'),before=readFileSync(file);
 assert.throws(()=>run(['deploy-stdin'],JSON.stringify(v2)),/回执|receipt/i);
 assert.deepEqual(readFileSync(file),before);
});
test('CLI 回滚未知协议时拒绝操作',t=>{
 const f=fixture(t),script=releaseModule(f);
 assert.throws(()=>execFileSync(process.execPath,[script.pathname,'rollback',f.revision,'phone-package-transaction-v999'],{env:{...process.env,HOME:f.home},encoding:'utf8',stdio:['ignore','pipe','pipe']}),/protocol|协议/i);
 assert.equal(existsSync(join(f.home,'.openclaw')),false);
 assert.equal(existsSync(join(f.home,'.codex-team1/skills/multi-platform-publish')),false);
});
test('V1 双链接回退先检查全部入口，旧入口冲突时 Codex 与回执均不变',async t=>{
 const {rollbackPublishRelease}=await import('../deployment-publish-release.mjs');
 const home=realpathSync(mkdtempSync(join(tmpdir(),'rollback-cas-')));
 t.after(()=>rmSync(home,{recursive:true,force:true}));
 const releases=join(home,'.local/share/zenithjoy/publish-releases'),revision='b'.repeat(40);
 const entry='.agents/skills/multi-platform-publish',pkg=join(releases,revision),target=join(pkg,entry);
 const before=join(releases,'a'.repeat(40),entry);
 const links=['.codex-team1','.openclaw'].map(dir=>({path:join(home,dir,'skills/multi-platform-publish'),before}));
 const receipt={schema_version:1,package:pkg,revision,links,status:'active'};
 const original=JSON.stringify(receipt),[codex,legacy]=links.map(row=>row.path);
 for(const {path} of links)mkdirSync(dirname(path),{recursive:true});
 symlinkSync(target,codex);
 const rollback=()=>rollbackPublishRelease(receipt,{home});
 assert.throws(rollback,/CAS/);
 assert.equal(readlinkSync(codex),target);
 assert.throws(()=>readlinkSync(legacy),{code:'ENOENT'});
 symlinkSync('another-writer',legacy);
 assert.throws(rollback,/CAS/);
 assert.equal(readlinkSync(codex),target);
 assert.equal(readlinkSync(legacy),'another-writer');
 rmSync(legacy);symlinkSync(target,legacy);
 assert.throws(()=>rollbackPublishRelease({...receipt,links:[links[0],{path:legacy,before:'/unmanaged'}]},{home}),/非法回退目标/);
 assert.equal(readlinkSync(codex),target);
 // 在预检第二行时插入同目标的新链接。写入前仍须核对第一行原件身份。
 const {renameSync,lstatSync}=await import('node:fs');
 const changed={path:legacy,get before(){
  renameSync(codex,codex+'.original');symlinkSync(target,codex);
  return before;
 }};
 assert.throws(()=>rollbackPublishRelease({...receipt,links:[links[0],changed]},{home}),/CAS/);
 assert.notEqual(lstatSync(codex).ino,lstatSync(codex+'.original').ino);
 assert.equal(readlinkSync(codex),target);
 assert.equal(readlinkSync(legacy),target);
 assert.equal(rollback().status,'rolled_back');
 for(const {path} of links)assert.equal(readlinkSync(path),before);
 assert.equal(rollback().status,'rolled_back');
 assert.equal(JSON.stringify(receipt),original);
});
// Linux CI 没有 Mac 的 Codex。只在隔离副本替换可执行文件，保留 stdio 握手和真实链接解析。
function releaseModule(f,simulated=process.platform!=='darwin'){
 if(!simulated)return new URL('../deployment-publish-release.mjs',import.meta.url);
 const client=join(f.top,'app-server-fixture');
 writeFileSync(client,`#!/usr/bin/env python3
import json,os,sys
from pathlib import Path
assert sys.argv[1:]==['app-server','--listen','stdio://']
home=Path(os.environ['CODEX_HOME'])
def receive(method):
 data=json.loads(input())
 assert data['method']==method
 return data
def reply(request,result):
 print(json.dumps(dict(id=request['id'],result=result)),flush=True)
reply(receive('initialize'),dict(codexHome=str(home)))
receive('initialized')
request=receive('skills/list')
assert request['params']==dict(cwds=[os.getcwd()],forceReload=True)
path=(home/'skills/multi-platform-publish/SKILL.md').resolve(strict=True)
assert 'name: multi-platform-publish' in path.read_text()
skill=dict(name='multi-platform-publish',enabled=True,scope='user',path=str(path))
reply(request,dict(data=[dict(cwd=os.getcwd(),skills=[skill],errors=[])]))
`,{mode:0o700});
 for(const name of ['deployment-fixed-source.mjs','deployment-publish-release.mjs','deployment-installed.py']){
  const source=readFileSync(new URL('../'+name,import.meta.url),'utf8');
  if(name.endsWith('.py'))assert.ok(source.includes("'/opt/homebrew/bin/codex'"));
  writeFileSync(join(f.top,name),source.replace("'/opt/homebrew/bin/codex'",JSON.stringify(client)));
 }
 return pathToFileURL(join(f.top,'deployment-publish-release.mjs'));
}
test('隔离 app-server 通过真实链接观察发布包',async t=>{
 const f=fixture(t),m=await import(releaseModule(f,true));
 const pkg=m.buildPublishRelease(f.source,f.revision,{home:f.home});
 const receipt=m.activatePublishRelease(pkg.package,{home:f.home});
 assert.equal(receipt.skill.path,join(pkg.package,f.skill));
});
for(const fault of ['clean','receipt','link','lock','write'])test('CLI v2 观察失败后仅完整回退可以解锁 '+fault,t=>{
 const f=fixture(t),script=releaseModule(f,true),protocol='phone-package-transaction-v2';
 const root=join(f.home,'.local/share/zenithjoy/publish-transactions/v2'),file=join(root,f.revision+'.json'),lock=join(root,'.publisher.lock');
 const entry=join(f.home,'.codex-team1/skills/multi-platform-publish'),preload=join(f.top,'fault.cjs');
 writeFileSync(join(f.top,'app-server-fixture'),'#!/bin/sh\nexit 9\n');
 writeFileSync(preload,`const fs=require('node:fs'),rename=fs.renameSync,{file,lock,entry,fault}=process.env;
 fs.renameSync=(a,b)=>{
  if(b!==file||JSON.parse(fs.readFileSync(a)).status!=='rolled_back')return rename(a,b);
  if(fault==='write')throw Error('no storage');
  rename(a,b);
  if(fault==='receipt')fs.writeFileSync(b,JSON.stringify({...JSON.parse(fs.readFileSync(b)),revision:'other'}));
  if(fault==='link')fs.symlinkSync('other',entry);
  if(fault==='lock'){rename(lock,lock+'.old');fs.mkdirSync(lock)}
 };require('node:module').syncBuiltinESMExports();`);
 const input=JSON.stringify({source:f.source,revision:f.revision,protocol});
 const env={...process.env,HOME:f.home,NODE_OPTIONS:'--require='+preload,file,lock,entry,fault};
 assert.throws(()=>execFileSync(process.execPath,[script.pathname,'deploy-stdin'],{input,env,stdio:'pipe'}),fault==='clean'?/verify-publish/:/./);
 const receipt=JSON.parse(readFileSync(file));assert.equal(receipt.status,fault==='write'?'prepared':'rolled_back');
 if(fault==='receipt')assert.equal(receipt.revision,'other');
 if(fault==='link')assert.equal(readlinkSync(entry),'other');else assert.throws(()=>readlinkSync(entry),{code:'ENOENT'});
 if(fault==='lock')assert.ok(existsSync(lock+'.old'));
 assert.equal(existsSync(lock),fault!=='clean');
 const rollback=()=>cli(f,script)(['rollback',f.revision,protocol]);
 if(fault==='clean')assert.equal(rollback().status,'rolled_back');else assert.throws(rollback,/占用/);
});

test('101–105 独立发布包只升级和回退 102，104 保留主锁字节，拒绝换回旧版 105',async t=>{
 const f=fixture(t),m=await import(releaseModule(f)),central=join(f.source,'.skills-source');
 const catalogPath='distribution/catalog.json',catalog=JSON.parse(readFileSync(join(central,catalogPath)));
 const profile=catalog.profiles.zenithjoy;
 profile.origin='perfectuser21/zenithjoy-workspace';
 const paths={
  douyin_video_discovery:'activity-101-collect-videos',douyin_video_processing:'activity-102-preflight',
  douyin_comment_scoring:'activity-103-scoring',douyin_lead_outreach:'104',douyin_inbox_review:'activity-105-review',
 };
 for(const key in paths)paths[key]='services/phone-adb-controller/skills/douyin-leadgen-'+paths[key]+'/SKILL.md';
 function release(version){
  for(const path of Object.values(paths)){
   const payload=version+path;
   f.put(central,path,payload);
   const entry=profile.files.find(item=>item.path===path);
   if(entry)entry.sha256=hash(payload);
   else profile.files.push({path,source:path,sha256:hash(payload),mode:'100644'});
  }
  f.put(central,catalogPath,JSON.stringify(catalog));
  return f.commit(central);
 }
 const original=release('原版'),upgraded=release('新版'),next=release('升级版');
 const lock=JSON.parse(readFileSync(join(f.source,'.skills-source.json')));
 f.put(f.source,'.skills-source.json',JSON.stringify({...lock,revision:original}));
 const pins={douyin_video_discovery:upgraded,douyin_video_processing:original,douyin_comment_scoring:original,
  douyin_lead_outreach:original,douyin_inbox_review:upgraded};
 const options={home:f.home,protocol:'phone-package-transaction-v2'};
 function build(selected){
  f.put(f.source,'product-map/workflow-skill-sources.json',JSON.stringify(selected));
  return m.buildPublishRelease(f.source,f.commit(f.source),options);
 }
 const changed={...pins,douyin_video_processing:next};
 const legacy=build({douyin_inbox_review:upgraded});
 const first=build(pins),second=build(changed);
 rmSync(f.source,{recursive:true,force:true});
 const fallback=m.verifyPublishRelease(legacy.package,legacy.revision);
 const outreach=paths.douyin_lead_outreach;
 assert.equal(fallback.skills_source.revision,original);
 assert.equal(fallback.files.find(item=>item.path===outreach).source_revision,undefined);
 assert.equal(readFileSync(join(legacy.package,outreach),'utf8'),'原版'+outreach);
 function checkActive(pkg,expected){
  const link=join(f.home,'.codex-team1/skills/multi-platform-publish');
  assert.equal(readlinkSync(link),join(pkg.package,dirname(f.skill)));
  const report=m.verifyPublishRelease(pkg.package,pkg.revision);
  assert.equal(report.skills_source.revision,original);
  for(const [key,path] of Object.entries(paths)){
   const revision=expected[key],payload=({[original]:'原版',[upgraded]:'新版',[next]:'升级版'})[revision]+path;
   const entry=report.files.find(item=>item.path===path);
   assert.equal(entry.source_revision,revision);
   assert.equal(entry.sha256,hash(payload));
   assert.equal(readFileSync(join(pkg.package,path),'utf8'),payload);
  }
 }
 m.activatePublishRelease(first.package,options);
 checkActive(first,pins);
 const receipt=m.activatePublishRelease(second.package,options);
 checkActive(second,changed);
 m.rollbackPublishRelease(receipt,options);
 checkActive(first,pins);
 const inbox=paths.douyin_inbox_review;
 writeFileSync(join(second.package,inbox),'原版'+inbox);
 assert.throws(()=>m.verifyPublishRelease(second.package,second.revision),/Skill依赖摘要不符/);
});
