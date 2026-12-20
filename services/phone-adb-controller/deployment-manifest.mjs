#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { lstatSync,readFileSync,realpathSync } from 'node:fs';
import { resolve,sep,basename } from 'node:path';
import { hostname } from 'node:os';
import { fileURLToPath } from 'node:url';
import {createRequire} from 'node:module';
import {fixedSourceEnvironment} from './deployment-fixed-source.mjs';
import {legacyHostSource} from './deployment-legacy-host-skills.mjs';
import { digest } from './runtime-definition.mjs';
export function deploymentManifest(root,files,{commit,repo='perfectuser21/zenithjoy-workspace',repositoryFiles=[]}={}){
  const git=(...args)=>execFileSync('git',['-C',root,...args],{encoding:null,env:fixedSourceEnvironment(),timeout:15000,maxBuffer:32*1024*1024});
  commit=commit||git('rev-parse','HEAD').toString().trim();
  if(!/^[a-f0-9]{40}$/.test(commit))throw Error('部署必须使用固定commit');
  const sources=files.map(name=>({path:`services/phone-adb-controller/${name}`,deployed_path:name}));
  for(const entry of repositoryFiles){
    const migration=entry&&/^apps\/api\/db\/migrations\/[A-Za-z0-9_-]+\.sql$/.test(entry.path)&&entry.deployed_path===`release-evidence/${basename(entry.path)}`;
    const bilibiliOcr=entry?.path==='scripts/phone-account-patrol/ocr.swift'&&entry.deployed_path==='_components/scripts/phone-account-patrol/ocr.swift';
    if(!migration&&!bilibiliOcr)throw Error('非法部署附件路径');
    sources.push(entry);
  }
  const seen=new Set(),source=legacyHostSource(root,commit);
  const entries=sources.map(({path,deployed_path:name})=>{
    if(name.startsWith('/')||name.split('/').includes('..'))throw Error('非法部署文件路径');
    if(seen.has(name))throw Error('重复部署落点');seen.add(name);
    const actual=source.read(path);
    return {path,deployed_path:name,content_sha256:digest(actual)};
  });
  return {schema_version:1,source_repo:repo,source_commit:commit,files:entries};
}
export function bindPrivatePg(manifests,runtimeRoot,sourceCommit){
  const {preflightPgDeployment}=createRequire(import.meta.url)('./preflight-pg-dependencies.mjs');
  const pg=preflightPgDeployment({runtimeRoot,sourceCommit});
  if(manifests.length!==2||manifests.some(m=>{
    const locks=m.files.filter(f=>f.deployed_path==='preflight-pg-lock.json');
    return m.source_commit!==sourceCommit||Object.hasOwn(m,'dependencies')||locks.length!==1||
      locks[0].path!=='services/phone-adb-controller/preflight-pg-lock.json'||locks[0].content_sha256!==pg.lock_sha256;
  }))throw Error('PREFLIGHT_PG_PACKAGE_BINDING');
  for(const manifest of manifests)manifest.dependencies={preflight_pg:pg};
  return pg;
}
function retirementEvidence(root,manifest){
  if(!Object.hasOwn(manifest,'protocol'))return {};
  const {installationProtocol,V2,retiredInstallationFiles,frozenHelpers,verifyFrozenHelper}=createRequire(import.meta.url)('./deployment-protocol.mjs');
  if(installationProtocol(manifest)!==V2)return {};
  for(const name of Object.keys(frozenHelpers)){
    const path=resolve(root,name),st=lstatSync(path,{throwIfNoEntry:false});
    if(!st)continue;
    if(!st.isFile()||realpathSync(path)!==path)throw Error('V2_HELPER_PATH');
    verifyFrozenHelper(name,digest(readFileSync(path)));
  }
  for(const name of retiredInstallationFiles){
    let path=root;
    for(const part of name.split('/')){
      path=resolve(path,part);
      const st=lstatSync(path,{throwIfNoEntry:false});
      if(!st)break;
      if(path===resolve(root,name)||!st.isDirectory())throw Error('安装目录有退役残留或路径异常: '+name);
    }
  }
  return {protocol:V2,retired_files_sha256:digest(retiredInstallationFiles)};
}
export function collectDeployment(root,manifest){
  root=realpathSync(root);
  if(!/^[a-f0-9]{40}$/.test(manifest.source_commit)||!manifest.source_repo||!manifest.files?.length)throw Error('部署来源不完整');
  const files=manifest.files.map(entry=>{
    if(!entry.deployed_path||entry.deployed_path.startsWith('/')||entry.deployed_path.split('/').includes('..'))throw Error('非法部署文件路径');
    const file=realpathSync(resolve(root,entry.deployed_path));
    if(!file.startsWith(root+sep))throw Error('部署文件越界');
    const content_sha256=digest(readFileSync(file));
    if(content_sha256!==entry.content_sha256)throw Error(`实际文件digest不符: ${entry.path}`);
    return {...entry,content_sha256};
  });
  let dependencies;
  if(manifest.files.some(f=>f.deployed_path==='preflight-pg-lock.json')&&manifest.dependencies===undefined)throw Error('PREFLIGHT_PG_DEPLOYMENT_MISSING');
  if(manifest.dependencies!==undefined){
    const {preflightPgDeployment}=createRequire(import.meta.url)('./preflight-pg-dependencies.mjs');
    if(!manifest.dependencies||Object.keys(manifest.dependencies).join(',')!=='preflight_pg')throw Error('PREFLIGHT_PG_DEPLOYMENT_SCHEMA');
    dependencies={preflight_pg:preflightPgDeployment({runtimeRoot:root,sourceCommit:manifest.source_commit})};
    if(digest(dependencies)!==digest(manifest.dependencies))throw Error('PREFLIGHT_PG_DEPLOYMENT_DIGEST');
  }
  return {...retirementEvidence(root,manifest),source_repo:manifest.source_repo,source_commit:manifest.source_commit,files,...(dependencies?{dependencies}:{}),observed_hostname:hostname()};
}
if(process.argv[1]&&realpathSync(process.argv[1])===realpathSync(fileURLToPath(import.meta.url))){
  try{const arguments_=process.argv.slice(3),repositoryFiles=[],files=[];
    for(const arg of arguments_){if(arg.startsWith('--repository-file=')){const pair=arg.slice('--repository-file='.length).split('=');if(pair.length!==2)throw Error('非法部署附件参数');repositoryFiles.push({path:pair[0],deployed_path:pair[1]});}else files.push(arg);}
    const result=process.argv[2]==='collect'?collectDeployment(process.argv[3],JSON.parse(readFileSync(process.argv[4]==='-'?0:process.argv[4],'utf8'))):deploymentManifest(resolve(process.argv[2]),files,{repositoryFiles});process.stdout.write(JSON.stringify(result,null,2)+'\n');}
  catch(err){process.stderr.write(err.message+'\n');process.exitCode=1;}
}
