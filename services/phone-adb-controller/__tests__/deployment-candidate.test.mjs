import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {materializeCandidate} from '../deployment-candidate.mjs';
import {collectDeployment} from '../deployment-manifest.mjs';
import {createHash} from 'node:crypto';
test('真实Git候选物化保持生产文件不动，逐字节manifest能读回，污染版本拒绝重写',t=>{
 const temp=mkdtempSync(join(tmpdir(),'phone-candidate-test-'));t.after(()=>rmSync(temp,{recursive:true,force:true}));
 const root=join(temp,'repo'),cache=join(root,'.skills-source'),destination=join(temp,'candidate'),production=join(temp,'production');
 mkdirSync(join(cache,'distribution'),{recursive:true});mkdirSync(join(root,'services/phone-adb-controller'),{recursive:true});
 const git=(dir,...args)=>execFileSync('git',['-C',dir,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 const commit=dir=>{git(dir,'init','-q');git(dir,'config','core.hooksPath','/dev/null');git(dir,'add','.');git(dir,'-c','user.name=fixture','-c','user.email=fixture@example.invalid','commit','-qm','fixture');return git(dir,'rev-parse','HEAD');};
 writeFileSync(join(cache,'distribution/catalog.json'),JSON.stringify({profiles:{zenithjoy:{files:[]}}}));const skillSha=commit(cache);
 writeFileSync(join(root,'.gitignore'),'.skills-source\n');
 writeFileSync(join(root,'.skills-source.json'),JSON.stringify({version:1,repository:'perfectuser21/zenithjoy-skills',revision:skillSha,profile:'zenithjoy'}));
 for(const name of ['leadgen-run.sh','leadgen-rpc.mjs'])writeFileSync(join(root,'services/phone-adb-controller',name),'fixed candidate '+name);
 const progress=readFileSync(new URL('../recording-progress.py',import.meta.url));writeFileSync(join(root,'services/phone-adb-controller/recording-progress.py'),progress);
 writeFileSync(production,'original V1');const sha=commit(root),release={environment:`staging:${sha}`,payload:{components:[]}};
 const manifest=materializeCandidate({root,sha,destination,release});
 assert.equal(collectDeployment(destination,manifest).files.length,3);
 assert.equal(manifest.files.find(f=>f.deployed_path==='recording-progress.py').content_sha256,createHash('sha256').update(progress).digest('hex'));
 assert.deepEqual(readFileSync(join(destination,'recording-progress.py')),progress);
 assert.equal(readFileSync(production,'utf8'),'original V1');
 assert.equal(readFileSync(join(destination,'leadgen-run.sh'),'utf8'),'fixed candidate leadgen-run.sh');
 assert.throws(()=>materializeCandidate({root,sha,destination,release}));
 assert.equal(existsSync(join(destination,'deployment-manifest.json')),false,'观测ACK前不能宣称候选已安装');
});

test('候选不恢复历史专用 Skill 归档，保留当前 Skill 发布组件字节', t => {
 const root=mkdtempSync(join(tmpdir(),'phone-candidate-archive-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const prefix='services/phone-adb-controller/';
 const source=join(root,'repo'),cache=join(source,'.skills-source'),destination=join(root,'runtime');
 const historicalPath=prefix+'skills/douyin-leadgen-103/references/runtime-calls.json';
 const currentPath=prefix+'skills/douyin-leadgen-103/SKILL.md';
 const archived=Buffer.from('{"historical":true}'), current=Buffer.from('当前 Activity Skill');
 const git=(directory,...args)=>execFileSync('git',['-C',directory,'-c','core.hooksPath=/dev/null','-c','user.name=fixture','-c','user.email=fixture@example.invalid',...args],{encoding:'utf8'}).trim();
 function commit(directory) {
  git(directory,'add','.');git(directory,'commit','-qm','fixture');
  return git(directory,'rev-parse','HEAD');
 }
 function write(path,bytes) {
  mkdirSync(join(path,'..'),{recursive:true});writeFileSync(path,bytes);
 }
 mkdirSync(cache,{recursive:true});
 git(cache,'init','-q');git(source,'init','-q');
 write(join(cache,'distribution/catalog.json'),JSON.stringify({profiles:{zenithjoy:{files:[]}}}));
 write(join(source,'.gitignore'),'.skills-source\n');
 write(join(source,'.skills-source.json'),JSON.stringify({repository:'perfectuser21/zenithjoy-skills',revision:commit(cache),profile:'zenithjoy'}));
 write(join(source,historicalPath),archived);
 write(join(source,currentPath),'历史 Activity Skill');
 const revision=commit(source);
 rmSync(join(source,historicalPath));
 write(join(source,currentPath),current);
 write(join(source,prefix,'legacy-host-skill-archive.json'),JSON.stringify({revision,paths:[historicalPath,currentPath]}));
 for(const file of ['leadgen-run.sh','leadgen-rpc.mjs'])write(join(source,prefix,file),file);
 const sha=commit(source);
 const digest=createHash('sha256').update(current).digest('hex');
 const release={environment:`staging:${sha}`,payload:{components:[{kind:'skill',revision:sha,path:currentPath,digest:'sha256:'+digest}]}};
 const materialized=materializeCandidate({root:source,sha,destination,release});
 const archiveEntry=materialized.files.find(file=>file.path===historicalPath);
 assert.equal(archiveEntry,undefined,'已删除的历史 Skill 不应重新放入候选');
 assert.deepEqual(readFileSync(join(destination,currentPath.slice(prefix.length))),current);
 assert.equal(collectDeployment(destination,materialized).files.length,materialized.files.length);
 assert.equal(existsSync(join(source,historicalPath)),false);
});

test('通用 Skill 候选不需要获客专用执行入口', t => {
 const temp=mkdtempSync(join(tmpdir(),'generic-skill-candidate-'));t.after(()=>rmSync(temp,{recursive:true,force:true}));
 const root=join(temp,'repo'),cache=join(root,'.skills-source'),destination=join(temp,'candidate');
 mkdirSync(join(cache,'distribution'),{recursive:true});mkdirSync(join(root,'services/phone-adb-controller'),{recursive:true});
 const git=(dir,...args)=>execFileSync('git',['-C',dir,'-c','core.hooksPath=/dev/null','-c','user.name=fixture','-c','user.email=fixture@example.invalid',...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 const commit=dir=>{git(dir,'init','-q');git(dir,'add','.');git(dir,'commit','-qm','fixture');return git(dir,'rev-parse','HEAD');};
 writeFileSync(join(cache,'distribution/catalog.json'),JSON.stringify({profiles:{zenithjoy:{files:[]}}}));const skillSha=commit(cache);
 writeFileSync(join(root,'.gitignore'),'.skills-source\n');
 writeFileSync(join(root,'.skills-source.json'),JSON.stringify({version:1,repository:'perfectuser21/zenithjoy-skills',revision:skillSha,profile:'zenithjoy'}));
 writeFileSync(join(root,'services/phone-adb-controller/adb-host-service.py'),'# common host\n');
 const sha=commit(root),release={environment:`staging:${sha}`,payload:{components:[]}};
 const manifest=materializeCandidate({root,sha,destination,release});
 assert.deepEqual(manifest.files.map(f=>f.deployed_path),['adb-host-service.py']);
 assert.equal(existsSync(join(destination,'leadgen-run.sh')),false);
});

test('被当前源码删除的历史组件不能由旧发行重新注入', t => {
 const temp=mkdtempSync(join(tmpdir(),'retired-component-'));t.after(()=>rmSync(temp,{recursive:true,force:true}));
 const root=join(temp,'repo'),cache=join(root,'.skills-source'),destination=join(temp,'candidate');
 mkdirSync(join(cache,'distribution'),{recursive:true});mkdirSync(join(root,'services/phone-adb-controller'),{recursive:true});
 const git=(dir,...args)=>execFileSync('git',['-C',dir,'-c','core.hooksPath=/dev/null','-c','user.name=fixture','-c','user.email=fixture@example.invalid',...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 git(cache,'init','-q');writeFileSync(join(cache,'distribution/catalog.json'),JSON.stringify({profiles:{zenithjoy:{files:[]}}}));git(cache,'add','.');git(cache,'commit','-qm','fixture');const skillSha=git(cache,'rev-parse','HEAD');
 git(root,'init','-q');writeFileSync(join(root,'.gitignore'),'.skills-source\n');writeFileSync(join(root,'.skills-source.json'),JSON.stringify({version:1,repository:'perfectuser21/zenithjoy-skills',revision:skillSha,profile:'zenithjoy'}));
 const path='services/phone-adb-controller/retired.mjs',bytes='old execution';writeFileSync(join(root,path),bytes);git(root,'add','.');git(root,'commit','-qm','old');const old=git(root,'rev-parse','HEAD');
 rmSync(join(root,path));writeFileSync(join(root,'services/phone-adb-controller/adb-host-service.py'),'# host\n');git(root,'add','-A');git(root,'commit','-qm','new');const sha=git(root,'rev-parse','HEAD');
 const release={environment:`staging:${sha}`,payload:{components:[{kind:'skill',revision:old,path,digest:'sha256:'+createHash('sha256').update(bytes).digest('hex')}]}};
 assert.throws(()=>materializeCandidate({root,sha,destination,release}),/归档组件已从当前源码删除/);
});
