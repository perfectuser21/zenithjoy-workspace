// 固定飞书多维表的单记录读写、分页和订单进程锁，共用于现役与 Activity 工具。
'use strict';
const fs=require('node:fs');
const crypto=require('node:crypto');
const recordId=v=>typeof v==='string'&&/^rec[A-Za-z0-9]{6,40}$/.test(v);
async function request(url,opts,fetcher,deadlineAt=Infinity){const remaining=deadlineAt-Date.now();if(remaining<=0)throw Error('BRIDGE_DEADLINE');const r=await fetcher(url,{...opts,signal:AbortSignal.timeout(Math.max(1,Math.min(15000,Math.floor(remaining))))});if(!r.ok)throw Error('触达批准话术HTTP失败');const b=await r.json();if(b.code!==0)throw Error('触达批准话术API失败');return b;}
async function withOrderLock(line,fn,{directory=require('path').join(require('os').homedir(),'.config/zenithjoy/outreach-order-locks')}={}){
 const {spawn}=require('node:child_process');
 const child=spawn('python3',[require('path').join(__dirname,'outreach-order-lock.py'),directory,line,String(process.pid),crypto.randomUUID()],{stdio:['pipe','pipe','pipe']});
 child.stdin.on('error',()=>{}); // 已退出的broker pipe错误不变成未捕获崩溃；close退出码仍是正式清理门禁。
 let text='',ready=false;const closed=new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',code=>resolve(code));});
 try {
  await new Promise((resolve,reject)=>{const timer=setTimeout(()=>{child.kill('SIGTERM');reject(Error('触达原订单锁启动超时'));},5000);
   child.stdout.on('data',chunk=>{text+=chunk;if(text==='ORDER_LOCK_READY\n'){ready=true;clearTimeout(timer);resolve();}});
   closed.then(code=>{if(!ready){clearTimeout(timer);reject(Error(code===3?'触达原订单领单锁忙':'触达原订单锁证据失败'));}},e=>{clearTimeout(timer);reject(e);});
  });
  return await fn();
 } finally {child.stdin.end();const code=await closed;if(ready&&code!==0)throw Error('触达原订单锁清理证据未确认');}
}
async function orderClient(route,{credentialsPath,fetcher=fetch,read=fs.readFileSync,deadlineAt=Infinity}={}){
 if(typeof credentialsPath!=='string'||!require('path').isAbsolute(credentialsPath))throw Error('CREDENTIALS_PATH_REQUIRED');
 const cache=credentialsPath;
 const acc=JSON.parse(read(cache,'utf8'))[route.account];if(!acc?.appId||!acc.appSecret)throw Error('触达1Password批准账号缓存缺失');
 const tok=(await request('https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({app_id:acc.appId,app_secret:acc.appSecret})},fetcher,deadlineAt)).tenant_access_token;
 if(!tok)throw Error('触达授权失败');
 const headers={Authorization:'Bearer '+tok,'Content-Type':'application/json'};
 const base=`https://open.feishu.cn/open-apis/bitable/v1/apps/${route.base}/tables/${route.lead}/records`;
 const api=(url,opts={},callDeadline=Infinity)=>request(url,{headers,...opts},fetcher,Math.min(deadlineAt,callDeadline));
 return {
  async all({deadlineAt:callDeadline=Infinity}={}){let page='',out=[];for(let i=0;i<30;i++){const b=await api(base+'?page_size=100&automatic_fields=true'+(page?'&page_token='+encodeURIComponent(page):''),{},callDeadline);out.push(...(b.data?.items||[]));if(!b.data?.has_more)return out;page=b.data.page_token;if(!page)throw Error('触达订单分页损坏');}throw Error('触达订单分页超界');},
  async fields(){let page='',out=[];for(let n=0;n<5;n++){const b=await api(base.replace(/\/records$/,'/fields')+'?page_size=100'+(page?'&page_token='+encodeURIComponent(page):''));out.push(...(b.data?.items||[]));if(!b.data?.has_more)return out;page=b.data.page_token;if(!page)throw Error('触达字段分页损坏');}throw Error('触达字段分页超界');},
  async post(fields){return (await api(base,{method:'POST',body:JSON.stringify({fields})})).data?.record;},
  async get(id){if(!recordId(id))throw Error('触达原订单ID无效');return (await api(base+'/'+id)).data?.record;},
  async put(id,fields){if(!recordId(id))throw Error('触达原订单ID无效');await api(base+'/'+id,{method:'PUT',body:JSON.stringify({fields})});}
 };
}
module.exports={request,withOrderLock,orderClient};
