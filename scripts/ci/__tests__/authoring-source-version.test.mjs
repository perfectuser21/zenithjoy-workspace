import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {execFileSync} from 'node:child_process';
import {AUTHORING_FILES,checkAuthoringVersions} from '../authoring-source-version.mjs';
test('README 和排版不升版，fix 只改正文变化的合同顶层版本，保护 main',()=>{
 const root=mkdtempSync(join(tmpdir(),'source-version-'));
 const git=(...args)=>execFileSync('git',['-c','core.hooksPath=/dev/null','-c','commit.gpgsign=false','-C',root,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 try{
  git('init','-q','-b','main');git('config','user.email','fixture@example.invalid');git('config','user.name','Fixture');git('remote','add','origin','https://github.com/perfectuser21/zenithjoy-workspace.git');
  for(const p of AUTHORING_FILES){mkdirSync(dirname(join(root,p)),{recursive:true});writeFileSync(join(root,p),JSON.stringify({key:p,version:'1.0.0',runtime:{revision:'unchanged'}}));}
  git('add','.');git('commit','-qm','fixture');const base=git('rev-parse','HEAD');git('update-ref','refs/remotes/origin/main',base);
  assert.throws(()=>checkAuthoringVersions(root,{base,fix:true}),/FIX_MAIN_FORBIDDEN/);
  git('switch','-qc','cp-fixture');
  writeFileSync(join(root,'README.md'),'docs');
  checkAuthoringVersions(root,{base});
  const [first,second]=AUTHORING_FILES;
  const read=path=>readFileSync(join(root,path),'utf8');
  writeFileSync(join(root,second),JSON.stringify({runtime:{revision:'unchanged'},version:'1.0.0',key:second},null,4));
  checkAuthoringVersions(root,{base});
  const changed=JSON.stringify({key:first,runtime:{version:'1.0.0',revision:'unchanged'},version:'1.0.0'},null,2);
  writeFileSync(join(root,first),changed);
  const expected=AUTHORING_FILES.map(read);
  expected[0]=changed.replace(/1.0.0"\n}/,'1.0.1"\n}');
  assert.throws(()=>checkAuthoringVersions(root,{base}),error=>error.message.startsWith(`AUTHORING_SOURCE_VERSION_BUMP_REQUIRED: ${first};`));
  for(let i=0;i<2;i++){
   checkAuthoringVersions(root,{base,fix:true});
   assert.deepEqual(AUTHORING_FILES.map(read),expected);
   checkAuthoringVersions(root,{base});
  }
  git('add','.');git('commit','-qm','unreleased');const unpublished=git('rev-parse','HEAD');
  assert.throws(()=>checkAuthoringVersions(root,{base:unpublished,fix:true}),/BASE_NOT_MAIN/);
  git('remote','set-url','origin','https://github.com/fork/repo.git');assert.throws(()=>checkAuthoringVersions(root,{base,fix:true}),/REPOSITORY_INVALID/);
 }finally{rmSync(root,{recursive:true,force:true});}
});

test('真实checkout无.git HTTPS origin经过原版头/祖先检查且fix保持幂等',()=>{
 const root=mkdtempSync(join(tmpdir(),'source-version-checkout-'));
 const git=(...args)=>execFileSync('git',['-c','core.hooksPath=/dev/null','-c','commit.gpgsign=false','-C',root,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 try{
  git('init','-q','-b','cp-fixture');git('config','user.email','fixture@example.invalid');git('config','user.name','Fixture');git('remote','add','origin','https://github.com/perfectuser21/zenithjoy-workspace');
  for(const p of AUTHORING_FILES){mkdirSync(dirname(join(root,p)),{recursive:true});writeFileSync(join(root,p),JSON.stringify({key:p,version:'1.0.0',runtime:{revision:'unchanged'}}));}
  const pilot=join(root,'services/phone-adb-controller/commander/contracts/bilibili-verify-existing.json');
  const write=(version,steps)=>writeFileSync(pilot,JSON.stringify({version,steps}));
  write('1.0.0',[1,2]);
  git('add','.');git('commit','-qm','fixture');const base=git('rev-parse','HEAD');git('update-ref','refs/remotes/origin/main',base);
  write('1.0.0',[2,1]);
  assert.throws(()=>checkAuthoringVersions(root,{base}),/VERSION_BUMP_REQUIRED: .*bilibili-verify-existing/);
  checkAuthoringVersions(root,{base,fix:true});
  assert.deepEqual(JSON.parse(readFileSync(pilot,'utf8')),{version:'1.0.1',steps:[2,1]});
  checkAuthoringVersions(root,{base,fix:true});
  checkAuthoringVersions(root,{base});
  assert.equal(git('diff','--name-only'), 'services/phone-adb-controller/commander/contracts/bilibili-verify-existing.json');
  write('0.9.9',[1,2]);
  assert.throws(()=>checkAuthoringVersions(root,{base}),/VERSION_REGRESSION/);
  write('01.0.0',[1,2]);
  assert.throws(()=>checkAuthoringVersions(root,{base}),/VERSION_INVALID/);
  rmSync(pilot);
  assert.throws(()=>checkAuthoringVersions(root,{base}),/ENOENT/);
  symlinkSync(join(root,AUTHORING_FILES[0]),pilot);
  assert.throws(()=>checkAuthoringVersions(root,{base,fix:true}),/NOT_REGULAR/);
 }finally{rmSync(root,{recursive:true,force:true});}
});
