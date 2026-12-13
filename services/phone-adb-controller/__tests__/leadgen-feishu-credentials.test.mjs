import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync,chmodSync,rmSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';

const require=createRequire(import.meta.url);
const fakeAccounts={jinoshengyuan:{appId:'fake-jinuo',appSecret:'fake-secret-a'},main:{appId:'fake-yuesheng',appSecret:'fake-secret-b'}};

function fixture(){
 const dir=mkdtempSync(join(tmpdir(),'feishu-account-regression-'));
 const cache=join(dir,'accounts.json'),marker=join(dir,'requests'),preload=join(dir,'preload.cjs');
 writeFileSync(cache,JSON.stringify(fakeAccounts),{mode:0o600});
 writeFileSync(preload,`const fs=require('fs'),read=fs.readFileSync;fs.readFileSync=function(path,...args){if(String(path)==='/Users/administrator/.openclaw/clawdbot.json'){const e=Error('fixture: old OpenClaw path unavailable');e.code='ENOENT';throw e;}return read.call(this,path,...args);};global.fetch=async(url,opts={})=>{fs.appendFileSync(process.env.TEST_MARKER,'request\\n');if(String(url).includes('/auth/')){const body=JSON.parse(opts.body);if(body.app_id!=='fake-jinuo'||body.app_secret!=='fake-secret-a')throw Error('wrong fake account');return {json:async()=>({tenant_access_token:'fake-token'})};}if(opts.headers.Authorization!=='Bearer fake-token')throw Error('wrong fake token');return {json:async()=>({data:{items:[{fields:{'视频ID':'video-123'}}],has_more:false}})};};`);
 const env={PATH:process.env.PATH,HOME:dir,LEADGEN_FEISHU_CREDENTIALS:cache,TEST_MARKER:marker};
 return {dir,cache,marker,preload,env};
}

test('批准缓存按账号读取，缺失、不安全文件和符号链接拒绝',()=>{
 const f=fixture();
 try{
  const {loadFeishuAccount}=require('../leadgen-feishu-account.js');
  assert.equal(loadFeishuAccount('jinoshengyuan',f.env).appId,'fake-jinuo');
  assert.equal(loadFeishuAccount('main',f.env).appId,'fake-yuesheng');
  assert.throws(()=>loadFeishuAccount('unknown',f.env),/凭据/);
  chmodSync(f.cache,0o644);assert.throws(()=>loadFeishuAccount('main',f.env),/凭据/);
  chmodSync(f.cache,0o600);const link=join(f.dir,'alias.json');symlinkSync(f.cache,link);
  assert.throws(()=>loadFeishuAccount('main',{...f.env,LEADGEN_FEISHU_CREDENTIALS:link}),/凭据/);
 }finally{rmSync(f.dir,{recursive:true,force:true});}
});

test('真实探针入口按业务线选择账号，缺失账号不借用其他业务线',()=>{
 const f=fixture();
 try{
  const url=new URL('../verify-step.mjs',import.meta.url).href;
  const code=`import {loadFeishuCreds} from ${JSON.stringify(url)};console.log(JSON.stringify([loadFeishuCreds('jinuo').appId,loadFeishuCreds('yuesheng').appId]));`;
  const args=['--require',f.preload,'--input-type=module','-e',code];
  let r=spawnSync(process.execPath,args,{encoding:'utf8',env:f.env,timeout:10000});
  assert.equal(r.status,0,r.stderr);assert.deepEqual(JSON.parse(r.stdout),['fake-jinuo','fake-yuesheng']);
  writeFileSync(f.cache,JSON.stringify({jinoshengyuan:fakeAccounts.jinoshengyuan}));
  r=spawnSync(process.execPath,args,{encoding:'utf8',env:f.env,timeout:10000});
  assert.notEqual(r.status,0);assert.equal(r.stdout,'');assert.match(r.stderr,/凭据/);
  assert.equal(existsSync(f.marker),false,'探针读取凭据时不得发起网络请求');
 }finally{rmSync(f.dir,{recursive:true,force:true});}
});

test('真实探针保留显式飞书环境变量优先级',()=>{
 const f=fixture();
 try{
  const url=new URL('../verify-step.mjs',import.meta.url).href;
  const code=`import {loadFeishuCreds} from ${JSON.stringify(url)};console.log(JSON.stringify(loadFeishuCreds('jinuo')));`;
  const env={...f.env,FEISHU_APP_ID:'fake-explicit-id',FEISHU_APP_SECRET:'fake-explicit-secret',LEADGEN_FEISHU_CREDENTIALS:join(f.dir,'missing')};
  const r=spawnSync(process.execPath,['--require',f.preload,'--input-type=module','-e',code],{encoding:'utf8',env,timeout:10000});
  assert.equal(r.status,0,r.stderr);assert.deepEqual(JSON.parse(r.stdout),{appId:'fake-explicit-id',appSecret:'fake-explicit-secret'});
  assert.equal(existsSync(f.marker),false);
 }finally{rmSync(f.dir,{recursive:true,force:true});}
});

test('真实视频查重入口使用批准缓存，缺失账号时不请求飞书',()=>{
 const f=fixture();
 try{
  const args=['--require',f.preload,new URL('../fetch-seen-videos.js',import.meta.url).pathname,'jinuo'];
  let r=spawnSync(process.execPath,args,{encoding:'utf8',env:f.env,timeout:10000});
  assert.equal(r.status,0,r.stderr);assert.equal(r.stdout.trim(),'video-123');
  assert.equal(readFileSync(f.marker,'utf8'),'request\nrequest\n');
  writeFileSync(f.marker,'');writeFileSync(f.cache,JSON.stringify({main:fakeAccounts.main}));
  r=spawnSync(process.execPath,args,{encoding:'utf8',env:f.env,timeout:10000});
  assert.notEqual(r.status,0);assert.equal(r.stdout,'');assert.match(r.stderr,/凭据/);
  assert.equal(readFileSync(f.marker,'utf8'),'','账号缺失不得请求飞书');
 }finally{rmSync(f.dir,{recursive:true,force:true});}
});

test('未覆盖路径时，真实查重入口读取当前 HOME 的批准缓存',()=>{
 const f=fixture();
 try{
  const dir=join(f.dir,'.credentials');mkdirSync(dir);
  writeFileSync(join(dir,'leadgen-feishu-accounts.json'),JSON.stringify(fakeAccounts),{mode:0o600});
  const env={...f.env};delete env.LEADGEN_FEISHU_CREDENTIALS;
  const args=['--require',f.preload,new URL('../fetch-seen-videos.js',import.meta.url).pathname,'jinuo'];
  const r=spawnSync(process.execPath,args,{encoding:'utf8',env,timeout:10000});
  assert.equal(r.status,0,r.stderr);assert.equal(r.stdout.trim(),'video-123');
  assert.equal(readFileSync(f.marker,'utf8'),'request\nrequest\n');
 }finally{rmSync(f.dir,{recursive:true,force:true});}
});
