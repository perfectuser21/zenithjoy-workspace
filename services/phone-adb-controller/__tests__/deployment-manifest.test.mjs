import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,mkdirSync,writeFileSync,symlinkSync,copyFileSync,readFileSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join,dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { hostname } from 'node:os';
import { spawnSync } from 'node:child_process';
import { deploymentManifest,collectDeployment } from '../deployment-manifest.mjs';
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

test('两台机器读取相同固定版本的嵌套文件，篡改任一文件会被拒绝', t => {
 const root=mkdtempSync(join(tmpdir(),'generic-deployment-source-'));
 const targets=[mkdtempSync(join(tmpdir(),'generic-deployment-device-')),mkdtempSync(join(tmpdir(),'generic-deployment-mmv-'))];
 t.after(()=>{for(const dir of [root,...targets])rmSync(dir,{recursive:true,force:true});});
 const files=['runtime-process.mjs','checks/fixture.json','plans/fixture.json'];
 for(const path of files){const dest=join(root,'services/phone-adb-controller',path);mkdirSync(dirname(dest),{recursive:true});writeFileSync(dest,`fixed bytes: ${path}\n`);}
 const git=(...args)=>execFileSync('git',['-C',root,...args],{stdio:'pipe'});git('init','-b','cp-generic-deployment-fixture');git('add','.');
 const tree=git('write-tree').toString().trim();const commit=git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit-tree',tree,'-m','fixture').toString().trim();
 const manifest=deploymentManifest(root,files,{commit});
 for(const target of targets){for(const entry of manifest.files){const dest=join(target,entry.deployed_path);mkdirSync(dirname(dest),{recursive:true});copyFileSync(join(root,entry.path),dest);}
  const actual=collectDeployment(target,manifest);assert.equal(actual.source_commit,commit);assert.deepEqual(actual.files,manifest.files);}
 writeFileSync(join(targets[1],'checks/fixture.json'),'tampered');assert.throws(()=>collectDeployment(targets[1],manifest),/实际文件digest不符/);
});
