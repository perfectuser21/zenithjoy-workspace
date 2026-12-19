import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chunkDiff,sendReview} from '../pr-review-chunks.mjs';

const workflow=readFileSync(new URL('../../../.github/workflows/pr-review-terra.yml',import.meta.url),'utf8');
const chunk=chunkDiff(Buffer.from('diff --git a/a b/a\n+x\n'))[0];
test('single chunk keeps the original model, prompt, output budget and no thinking',async()=>{
 let request;
 const result=await sendReview({chunk,system:'审查代码',total:1},{token:'fixture-only',fetchFn:async(url,opts)=>{request={url,opts,body:JSON.parse(opts.body)};return {ok:true,json:async()=>({choices:[{message:{content:'审查完成'},finish_reason:'stop'}]})};},sleep:async()=>{}});
 assert.equal(result,'审查完成');assert.equal(request.url,'https://openrouter.ai/api/v1/chat/completions');assert.equal(request.body.model,'openai/gpt-6.1-terra');assert.deepEqual(request.body.reasoning,{effort:'none',exclude:true});assert.equal(request.body.max_completion_tokens,4096);
 assert.equal(request.body.messages[1].content,'请审查以下代码变更：\n\n```diff\ndiff --git a/a b/a\n+x\n\n```');
});
for(const kind of ['http','empty','reasoning','length','transport'])test(`${kind} cannot become a successful review`,async()=>{
 let calls=0,sleeps=0;
 const fetchFn=async()=>{calls++;if(kind==='transport')throw Error('fixture token must not leak');return {ok:kind!=='http',json:async()=>({choices:[{message:{content:kind==='empty'?'  ':kind==='reasoning'?undefined:'content'},finish_reason:kind==='length'?'length':'stop'}]})};};
 await assert.rejects(sendReview({chunk,system:'s',total:1},{token:'fixture-key',fetchFn,sleep:async()=>{sleeps++;}}),error=>!error.message.includes('fixture-key'));
 assert.equal(calls,3);assert.equal(sleeps,2);
});
test('workflow uses complete local diff and fails if a chunk fails',()=>{
 assert.match(workflow,/node scripts\/ci\/pr-review-diff\.mjs/);assert.match(workflow,/node scripts\/ci\/pr-review-chunks\.mjs/);assert.match(workflow,/--body-file/);assert.doesNotMatch(workflow,/\|\|\s*true/);
});
test('a UTF-8 byte order mark at a chunk boundary reaches the model',async()=>{
 const marked=Buffer.from('\ufeffabc');let body;
 await sendReview({chunk:chunkDiff(marked)[0],system:'s',total:1},{token:'fixture',fetchFn:async(_url,opts)=>{body=JSON.parse(opts.body);return {ok:true,json:async()=>({choices:[{message:{content:'ok'},finish_reason:'stop'}]})};},sleep:async()=>{}});
 assert.ok(body.messages[1].content.includes('\ufeffabc'));
});

test('审查只向固定地址发送一次 POST，拒绝跟随重定向',async()=>{
 const calls=[];
 const fetchFn=async(url,opts)=>{
  calls.push({url,opts});
  return new Response(JSON.stringify({choices:[{message:{content:'完成'},finish_reason:'stop'}]}));
 };
 await sendReview({chunk,system:'审查',total:1},{token:'fixture',fetchFn});
 assert.equal(calls.length,1);
 const [{url,opts}]=calls;
 assert.equal(url,'https://openrouter.ai/api/v1/chat/completions');
 assert.equal(opts.method,'POST');
 assert.equal(opts.redirect,'error');
 assert.equal(opts.headers.Authorization,'Bearer fixture');
 assert.equal(opts.headers['Content-Type'],'application/json');
 assert.ok(opts.signal instanceof AbortSignal);
});

const finalChoice={message:{content:'不可接受的正文'},finish_reason:'stop'};
for(const [name,body] of [
 ['正文尚未结束',{choices:[{...finalChoice,finish_reason:null}]}],
 ['正文缺少结束标记',{choices:[{message:finalChoice.message}]}],
 ['伪数组响应',{choices:{0:finalChoice}}],
 ['额度错误',{error:{code:402}}],
 ['错误同时带有正文',{error:{code:402},choices:[finalChoice]}],
 ['分块错误同时带有正文',{choices:[{...finalChoice,error:{code:500}}]}],
 ['拒绝回答同时带有正文',{choices:[{message:{...finalChoice.message,refusal:'拒绝'}}]}],
 ['正文类型错误',{choices:[{message:{content:{text:'无效'}}}]}],
 ['仅有推理',{choices:[{message:{reasoning:'不能替代正文'}}]}],
 ['空白响应',' \n  \t '],
 ['读取超时',null]
])test(name+' 必须失败并保留三次请求预算',async()=>{
 let count=0;
 const delays=[];
 const fetchFn=async()=>{
  count++;
  if(body===null)throw new DOMException('fixture-sensitive-error','TimeoutError');
  return new Response(typeof body==='string'?body:JSON.stringify(body));
 };
 await assert.rejects(sendReview({chunk,system:'测试',total:1},
  {token:'fixture-key',fetchFn,sleep:async ms=>delays.push(ms)}),
  error=>/review chunk 1\/1 failed/.test(error.message)&&!/fixture|不可接受/.test(error.message));
 assert.equal(count,3);
 assert.deepEqual(delays,[5000,5000]);
});
