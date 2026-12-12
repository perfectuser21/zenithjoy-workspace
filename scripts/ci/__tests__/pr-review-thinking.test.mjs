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
