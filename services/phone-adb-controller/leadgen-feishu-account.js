'use strict';
const {openSync,fstatSync,readFileSync,closeSync,constants}=require('node:fs');
const {homedir}=require('node:os');
const {join}=require('node:path');

function loadFeishuAccount(account,env=process.env){
 const path=env.LEADGEN_FEISHU_CREDENTIALS||join(homedir(),'.credentials/leadgen-feishu-accounts.json');
 let fd;
 try{
  fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  const st=fstatSync(fd);
  if(!st.isFile()||st.uid!==process.getuid()||(st.mode&0o777)!==0o600)throw Error();
  const accounts=JSON.parse(readFileSync(fd,'utf8'));
  if(!accounts||typeof accounts!=='object'||Array.isArray(accounts)||!Object.hasOwn(accounts,account))throw Error();
  const acc=accounts[account];
  if(typeof acc?.appId!=='string'||!acc.appId||typeof acc.appSecret!=='string'||!acc.appSecret)throw Error();
  return {appId:acc.appId,appSecret:acc.appSecret};
 }catch{throw Error('飞书凭据缓存不可用或账号缺失');}
 finally{if(fd!==undefined)closeSync(fd);}
}
module.exports={loadFeishuAccount};
