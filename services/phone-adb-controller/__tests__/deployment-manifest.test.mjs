import {copyLegacyHostFixture} from './fixtures/legacy-host-source.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync,mkdtempSync,mkdirSync,writeFileSync,symlinkSync,copyFileSync,readFileSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join,dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { hostname } from 'node:os';
import { spawnSync } from 'node:child_process';
import { deploymentManifest,collectDeployment } from '../deployment-manifest.mjs';
import {installPreflightPg,preflightPgDeployment} from '../preflight-pg-dependencies.mjs';
// Use the original SSRI installer and actual private files, never a fabricated dependency summary.
async function installFixtureDependencies(target,manifest,tarballs){
 await installPreflightPg({runtimeRoot:target,sourceCommit:manifest.source_commit,tarballs});
 manifest.dependencies={preflight_pg:preflightPgDeployment({runtimeRoot:target,sourceCommit:manifest.source_commit})};
 const lock=JSON.parse(readFileSync(new URL('../preflight-pg-lock.json',import.meta.url)));
 return new Map(lock.packages.map(e=>[e.name,readFileSync(join(target,'_dependencies/preflight-pg/tarballs',e.name+'-'+e.version+'.tgz'))]));
}
test('部署manifest必须绑定git固定commit的真实字节，dirty同HEAD不能盖章',()=>{
 const root=mkdtempSync(join(tmpdir(),'deployment-fixed-'));const source=join(root,'services/phone-adb-controller');mkdirSync(source,{recursive:true});writeFileSync(join(source,'run.sh'),'original\n');
 const git=(...args)=>execFileSync('git',['-C',root,...args],{stdio:'pipe'});
 git('init','-b','cp-10021800-runtime-fixture');git('add','.');const tree=git('write-tree').toString().trim();const commit=git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit-tree',tree,'-m','fixture').toString().trim();
 const manifest=deploymentManifest(root,['run.sh'],{commit});assert.match(manifest.source_commit,/^[a-f0-9]{40}$/);assert.equal(manifest.files[0].deployed_path,'run.sh');
 git('update-ref','HEAD',commit);
 const cli=join(root,'manifest-cli-link.mjs');symlinkSync(new URL('../deployment-manifest.mjs',import.meta.url).pathname,cli);
 const output=execFileSync(process.execPath,[cli,root,'run.sh'],{encoding:'utf8'});
 assert.deepEqual(JSON.parse(output),manifest,'符号链接部署入口必须真正执行并输出manifest');
 writeFileSync(join(source,'run.sh'),'dirty\n');assert.throws(()=>deploymentManifest(root,['run.sh'],{commit}),/固定commit/);
});

test('部署后collect必须读实际文件字节和机器身份，篡改拒绝而非复制声明摘要',()=>{
 const root=mkdtempSync(join(tmpdir(),'deployment-readback-'));writeFileSync(join(root,'run.sh'),'actual\n');
 const manifest={source_repo:'fixture/repo',source_commit:'a'.repeat(40),files:[{path:'services/phone-adb-controller/run.sh',deployed_path:'run.sh',content_sha256:createHash('sha256').update('actual\n').digest('hex')}]};
 const mf=join(root,'manifest.json');writeFileSync(mf,JSON.stringify(manifest));
 const cli=new URL('../deployment-manifest.mjs',import.meta.url).pathname;
 const r=spawnSync(process.execPath,[cli,'collect',root,mf],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);
 const result=JSON.parse(r.stdout);assert.equal(result.files[0].content_sha256,manifest.files[0].content_sha256);assert.equal(result.observed_hostname,hostname());
 writeFileSync(join(root,'run.sh'),'tampered');const bad=spawnSync(process.execPath,[cli,'collect',root,mf],{encoding:'utf8'});assert.notEqual(bad.status,0);assert.match(bad.stderr,/实际.*digest/);

});

test('设备冻结及MMV读回保留checks/plans嵌套路径，同commit绑定全部RPC来源',async t=>{
 const {RPC_FILES,rpcSource}=await import('../leadgen-client.mjs');
 const root=mkdtempSync(join(tmpdir(),'rpc-nested-source-')),device=mkdtempSync(join(tmpdir(),'rpc-nested-device-')),mmv=mkdtempSync(join(tmpdir(),'rpc-nested-mmv-'));
 t.after(()=>{for(const dir of [root,device,mmv])rmSync(dir,{recursive:true,force:true});});
 const prefix=join(root,'services/phone-adb-controller');
 for(const path of RPC_FILES){const dest=join(prefix,path);mkdirSync(dirname(dest),{recursive:true});writeFileSync(dest,path==='preflight-pg-lock.json'?readFileSync(new URL('../'+path,import.meta.url)):`fixture fixed bytes: ${path}\n`);}
 const git=(...args)=>execFileSync('git',['-C',root,...args],{stdio:'pipe'});git('init','-b','cp-rpc-nested-fixture');git('add','.');
 const tree=git('write-tree').toString().trim();const commit=git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit-tree',tree,'-m','fixture').toString().trim();
 const manifest=deploymentManifest(root,RPC_FILES,{commit});
 for(const target of [device,mmv])for(const entry of manifest.files){const dest=join(target,entry.deployed_path);mkdirSync(dirname(dest),{recursive:true});copyFileSync(join(root,entry.path),dest);}
 const frozen={deployment:manifest,files:Object.fromEntries(manifest.files.map(f=>[`runtime/${f.deployed_path}`,f.content_sha256]))};
 const source=rpcSource(frozen);assert.equal(source.commit,commit);assert.deepEqual(source.files.map(f=>f.path),RPC_FILES);
 assert.throws(()=>collectDeployment(device,manifest),/PREFLIGHT_PG_DEPLOYMENT_MISSING/,'Git descriptor alone cannot stand in for private artifacts');
 let tarballs;for(const target of [device,mmv]){tarballs=await installFixtureDependencies(target,manifest,tarballs);const actual=collectDeployment(target,manifest);assert.equal(actual.source_commit,commit);assert.deepEqual(actual.files,manifest.files);assert.deepEqual(actual.dependencies,manifest.dependencies);}
 for(const entry of source.files.filter(f=>f.path.startsWith('checks/')||f.path.startsWith('plans/')))assert.ok(manifest.files.some(f=>f.deployed_path===entry.path&&f.content_sha256===entry.sha256));
 assert.equal(source.files.filter(f=>f.path.startsWith('checks/douyin-')).length,4);assert.equal(source.files.filter(f=>f.path.startsWith('plans/')).length,4);
 writeFileSync(join(mmv,'checks/douyin-video-discovery.yaml'),'tampered');assert.throws(()=>collectDeployment(mmv,manifest),/实际文件digest不符/);
 delete frozen.files['runtime/plans/douyin_video_processing.steps.json'];assert.throws(()=>rpcSource(frozen),/缺远端依赖/);
});

test('已退役的独立 Activity 外壳不再随设备或 MMV 发布',()=>{
 const source=readFileSync(new URL('../deploy.sh',import.meta.url),'utf8');
 const arrays=source.slice(source.indexOf('MMV_JS_FILES=('),source.indexOf('# 在任何SSH前'));
 const files=execFileSync('bash',['-c',arrays+'\nprintf "%s\n" "${DEVICE_SH_FILES[@]}" "${MMV_RUNTIME_FILES[@]}"'],{encoding:'utf8'}).trim().split('\n');
 assert.ok(files.includes('leadgen-run.sh'));
 assert.equal(files.includes('leadgen-activity.sh'),false);
 assert.equal(existsSync(new URL('../leadgen-activity.sh',import.meta.url)),false);
});

test('MMV完整正式部署清单用固定Git字节覆盖CORE/SH/PLAN/CTL及原数据层，双实际路径collect一致',async t=>{
 const source=readFileSync(new URL('../deploy.sh',import.meta.url),'utf8');
 const arrays=source.slice(source.indexOf('MMV_JS_FILES=('),source.indexOf('# 在任何SSH前'));
 const files=execFileSync('bash',['-c',arrays+'\nprintf "%s\\n" "${MMV_RUNTIME_FILES[@]}"'],{encoding:'utf8'}).trim().split('\n');
 assert.equal(new Set(files).size,files.length);
 for(const path of ['leadgen-run.sh','leadgen-workflow.mjs','runtime-receipts.mjs','qualification-identity-snapshot.mjs','douyin-phone-adb','adb-existing-route.py','phone-lock-helper.py','leadgen-rpc.mjs','leadgen-queue.js','sort-comments.js','plans/douyin_comment_scoring.plan','checks/douyin-comment-scoring.yaml'])assert.ok(files.includes(path),`MMV正式包缺 ${path}`);
 const root=mkdtempSync(join(tmpdir(),'mmv-full-fixed-')),prefix=join(root,'services/phone-adb-controller'),runner=mkdtempSync(join(tmpdir(),'mmv-full-runner-')),rpc=mkdtempSync(join(tmpdir(),'mmv-full-rpc-'));
 t.after(()=>{for(const dir of [root,runner,rpc])rmSync(dir,{recursive:true,force:true});});
 for(const path of files){const dest=join(prefix,path);mkdirSync(dirname(dest),{recursive:true});copyLegacyHostFixture(path,dest);}
 const git=(...args)=>execFileSync('git',['-C',root,...args],{stdio:'pipe'});git('init','-b','cp-mmv-full-fixture');git('add','.');const tree=git('write-tree').toString().trim();
 const commit=git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit-tree',tree,'-m','fixture').toString().trim();const manifest=deploymentManifest(root,files,{commit});
 let tarballs;for(const target of [runner,rpc]){for(const f of manifest.files){const dest=join(target,f.deployed_path);mkdirSync(dirname(dest),{recursive:true});copyFileSync(join(root,f.path),dest);}
  if(!tarballs)assert.throws(()=>collectDeployment(target,manifest),/PREFLIGHT_PG_DEPLOYMENT_MISSING/);
  tarballs=await installFixtureDependencies(target,manifest,tarballs);const actual=collectDeployment(target,manifest);assert.equal(actual.source_commit,commit);assert.deepEqual(actual.files,manifest.files);assert.deepEqual(actual.dependencies,manifest.dependencies);}
 writeFileSync(join(rpc,'leadgen-queue.js'),'drift');assert.throws(()=>collectDeployment(rpc,manifest),/实际文件digest不符/);
});

test('101指标迁移必须进入正式固定release附件并由实际部署字节读回',()=>{
 const source=readFileSync(new URL('../deploy.sh',import.meta.url),'utf8'),marker='# 在任何SSH前核验部署源字节';
 const mappings=execFileSync('/bin/bash',['-c',source.slice(0,source.indexOf(marker))+"\nprintf '%s\\0' \"${RELEASE_EVIDENCE_FILES[@]}\"",new URL('../deploy.sh',import.meta.url).pathname],{encoding:'utf8'}).split('\0').filter(Boolean);
 const path='apps/api/db/migrations/20261022_120000_discovery_metrics.sql',deployed_path='release-evidence/20261022_120000_discovery_metrics.sql';
 assert.ok(mappings.includes(path+'='+deployed_path),'正式deploy漏掉本次指标迁移证据');
 const root=mkdtempSync(join(tmpdir(),'metrics-migration-release-')),runtime=join(root,'runtime');mkdirSync(dirname(join(root,path)),{recursive:true});mkdirSync(join(root,'services/phone-adb-controller'),{recursive:true});
 const bytes=readFileSync(new URL('../../../'+path,import.meta.url));writeFileSync(join(root,path),bytes);
 const git=(...args)=>execFileSync('git',['-C',root,...args],{stdio:'pipe'});git('init','-b','cp-10221140-migration-fixture');git('add','.');const tree=git('write-tree').toString().trim(),commit=git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit-tree',tree,'-m','fixture').toString().trim();git('update-ref','HEAD',commit);
 const manifest=deploymentManifest(root,[],{commit,repositoryFiles:[{path,deployed_path}]});mkdirSync(join(runtime,'release-evidence'),{recursive:true});writeFileSync(join(runtime,deployed_path),bytes);
 assert.equal(collectDeployment(runtime,manifest).files[0].content_sha256,createHash('sha256').update(bytes).digest('hex'));
 writeFileSync(join(runtime,deployed_path),'wrong migration');assert.throws(()=>collectDeployment(runtime,manifest),/digest/);
});

test('新版实际观测拒绝清单外退役残留和悬空链接，旧版保留原读回',async t=>{
 const root=mkdtempSync(join(tmpdir(),'clean-observation-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const bytes=Buffer.from('current');
 writeFileSync(join(root,'job'),bytes);
 const manifest={source_repo:'fixture/repo',source_commit:'a'.repeat(40),files:[
  {path:'job',deployed_path:'job',content_sha256:createHash('sha256').update(bytes).digest('hex')}]};
 const {V2,retiredGatewayFiles}=await import('../deployment-protocol.mjs');
 const current={...manifest,protocol:V2};
 for(const file of [...retiredGatewayFiles,'deployment-effects.py']){
  const path=join(root,file);mkdirSync(dirname(path),{recursive:true});
  writeFileSync(path,'retired');
  assert.throws(()=>collectDeployment(root,current),/退役残留/,file);
  assert.equal(collectDeployment(root,manifest).files.length,1);
  rmSync(path);symlinkSync('missing',path);
  assert.throws(()=>collectDeployment(root,current),/退役残留/,file);
  rmSync(path);
 }
 assert.equal(collectDeployment(root,current).protocol,V2);
 assert.throws(()=>collectDeployment(root,{...manifest,protocol:'unexpected'}),/protocol/);
});

test('新版实际观测遇到无法检查退役残留的旧采集器时拒绝回执',async()=>{
 const {collectInstalledRuntime}=await import('../deployment-unified-observe.mjs');
 const {V1,V2}=await import('../deployment-protocol.mjs');
 const old=()=>JSON.stringify({files:[]});
 assert.throws(()=>collectInstalledRuntime('xian-m4','bin-harvest',{},V2,old),/退役检查/);
 assert.deepEqual(collectInstalledRuntime('xian-m4','bin-harvest',{},V1,old),{files:[]});
});

test('双机三个安装目录经真实命令读回退役残留检查结果，旧摘要不可复用',async t=>{
 const {collectInstalledRuntime}=await import('../deployment-unified-observe.mjs');
 const {V2}=await import('../deployment-protocol.mjs');
 const base=mkdtempSync(join(tmpdir(),'three-installations-'));
 t.after(()=>rmSync(base,{recursive:true,force:true}));
 const cli=new URL('../deployment-manifest.mjs',import.meta.url).pathname;
 const m={source_repo:'fixture/repo',source_commit:'b'.repeat(40),files:[
  {path:'job',deployed_path:'job',content_sha256:createHash('sha256').update('current').digest('hex')}]};
 for(const [host,root] of [['xian-m4','bin-harvest'],['mmv','bin-harvest'],['mmv','.local/share/zenithjoy/leadgen-scripts']]){
  const dir=join(base,host,root);mkdirSync(dir,{recursive:true});
  writeFileSync(join(dir,'job'),'current');
  const invoke=(cmd,args,input)=>{
   assert.equal(cmd,'ssh');
   assert.deepEqual(args,['-T',host,'node ~/'+root+'/deployment-manifest.mjs collect ~/'+root+' -']);
   assert.equal(JSON.parse(input).protocol,V2);
   return execFileSync(process.execPath,[cli,'collect',dir,'-'],{input,stdio:'pipe',encoding:'utf8'});
  };
  const actual=collectInstalledRuntime(host,root,m,V2,invoke);
  assert.deepEqual(actual.files,m.files);
  assert.throws(()=>collectInstalledRuntime(host,root,m,V2,()=>JSON.stringify({...actual,retired_files_sha256:'0'.repeat(64)})),/退役检查/);
  writeFileSync(join(dir,'legacy-commander-cli.mjs'),'old');
  assert.throws(()=>collectInstalledRuntime(host,root,m,V2,invoke),/退役残留/);
 }
});
