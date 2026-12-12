import test from 'node:test';
import assert from 'node:assert/strict';
import {fetchBrainAuthorityGet} from '../brain-authority-get.mjs';

test('Brain 授权读取只对 socket 断连重试一次，并保持 GET 和原始请求头', async () => {
 const calls=[];
 const result=await fetchBrainAuthorityGet('http://127.0.0.1:5221/api/brain/tasks/t',{
  headers:{'x-internal-token':'fixture'},timeoutMs:1000,
  fetcher:async(url,options)=>{calls.push({url,options});if(calls.length===1)throw new TypeError('socket',{cause:{code:'UND_ERR_SOCKET'}});return {ok:true};},
 });
 assert.equal(result.ok,true);assert.equal(calls.length,2);
 assert.ok(calls.every(({options})=>options.method==='GET'&&options.redirect==='error'&&options.headers['x-internal-token']==='fixture'));
});

test('非 socket 故障不重试，连续 socket 故障最多请求两次', async () => {
 for(const [failure,expected] of [[new TypeError('other',{cause:{code:'OTHER'}}),1],[new TypeError('socket',{cause:{code:'UND_ERR_SOCKET'}}),2]]){
  let calls=0;await assert.rejects(()=>fetchBrainAuthorityGet('http://127.0.0.1:5221/api/brain/tasks/t',{headers:{},timeoutMs:1000,fetcher:async()=>{calls++;throw failure;}}));assert.equal(calls,expected);
 }
});

test('授权读取超过总时限即拒绝，不因迟到响应报成功', async () => {
 let calls=0;
 await assert.rejects(()=>fetchBrainAuthorityGet('http://127.0.0.1:5221/api/brain/tasks/t',{headers:{},timeoutMs:5,fetcher:async()=>{calls++;await new Promise(resolve=>setTimeout(resolve,20));return {ok:true};}}),/timeout|timed out/i);
 assert.equal(calls,1);
});
