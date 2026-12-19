import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chunkDiff,verifyChunks,reviewDiff} from '../pr-review-chunks.mjs';

test('955 file diff including a long UTF-8 line is reconstructed byte-for-byte',()=>{
 const sections=Array.from({length:955},(_,i)=>`diff --git a/${i}.txt b/${i}.txt\n--- a/${i}.txt\n+++ b/${i}.txt\n@@ -1 +1 @@\n-old\n+${'中🙂'.repeat(i===2?20000:2)}\n`);
 const source=Buffer.from(sections.join(''));const chunks=chunkDiff(source,2048);
 assert.ok(chunks.length>1);assert.deepEqual(Buffer.concat(chunks.map(c=>c.bytes)),source);assert.equal(verifyChunks(source,chunks),true);
 for(const c of chunks){assert.ok(c.bytes.length<=2048);assert.doesNotThrow(()=>new TextDecoder('utf-8',{fatal:true}).decode(c.bytes));}
});
for(const mutation of ['missing','reorder','duplicate','hash','offset'])test(`coverage fails closed for ${mutation}`,()=>{
 const source=Buffer.from('diff --git a/a b/a\n'+'ab中'.repeat(100));const chunks=chunkDiff(source,40).map(c=>({...c}));
 if(mutation==='missing')chunks.pop();if(mutation==='reorder')[chunks[0],chunks[1]]=[chunks[1],chunks[0]];if(mutation==='duplicate')chunks.push(chunks[0]);if(mutation==='hash')chunks[0].sha256='0'.repeat(64);if(mutation==='offset')chunks[0].start=1;
 assert.throws(()=>verifyChunks(source,chunks));
});
test('one failed chunk causes complete failure without a partial result',async()=>{
 const source=Buffer.from('diff --git a/a b/a\n'+ 'a'.repeat(1000));let calls=0;
 await assert.rejects(reviewDiff({source,system:'system',maxBytes:200,concurrency:3,send:async()=>{calls++;if(calls===2)throw new Error('fixture failure');return 'ok';}}));
});
test('all findings are preserved in order and model receives every byte',async()=>{
 const source=Buffer.from('diff --git a/a b/a\n'+ '测'.repeat(500));const received=[];
 const result=await reviewDiff({source,system:'system',maxBytes:160,concurrency:3,send:async({chunk})=>{received[chunk.index]=chunk.bytes;return `finding-${chunk.index}`;}});
 assert.deepEqual(Buffer.concat(received),source);for(let i=0;i<received.length;i++)assert.match(result.output,new RegExp(`finding-${i}(?![0-9])`));
});
test('invalid UTF-8 cannot silently lose bytes',()=>assert.throws(()=>chunkDiff(Buffer.from([0xff]),40)));

test('actual entrypoint writes all results only after every HTTP response succeeds',async()=>{
 const {mkdtempSync,writeFileSync,readFileSync,existsSync,rmSync}=await import('node:fs');const {tmpdir}=await import('node:os');const {join}=await import('node:path');const {spawnSync}=await import('node:child_process');
 const dir=mkdtempSync(join(tmpdir(),'review-chunk-cli-'));
 try{
  const preload=join(dir,'stub.mjs');writeFileSync(preload,`import {appendFileSync} from 'node:fs';globalThis.fetch=async(_url,opts)=>{const body=JSON.parse(opts.body);appendFileSync(process.env.CALLS,JSON.stringify(body)+'\\n');if(body.messages[1].content.includes('FAILMARK'))return {ok:false};return {ok:true,json:async()=>({choices:[{message:{content:'审查通过'},finish_reason:'stop'}]})}};globalThis.setTimeout=(fn)=>{queueMicrotask(fn);return 0};`);
  const cli=new URL('../pr-review-chunks.mjs',import.meta.url).pathname;writeFileSync(join(dir,'pr-review-system.txt'),'system');
  const invoke=()=>spawnSync(process.execPath,[cli],{encoding:'utf8',timeout:10000,env:{...process.env,RUNNER_TEMP:dir,OPENROUTER_API_KEY:'fixture-secret',NODE_OPTIONS:`--import=${preload}`,CALLS:join(dir,'calls')}});
  writeFileSync(join(dir,'pr-review.diff'),'diff --git a/a b/a\n'+'x'.repeat(70000));let r=invoke();assert.equal(r.status,0,r.stderr);assert.ok(existsSync(join(dir,'review-result.txt')));let calls=readFileSync(join(dir,'calls'),'utf8').trim().split('\n').map(JSON.parse);assert.ok(calls.length>=2);assert.ok(calls.every(x=>x.model==='openai/gpt-6.1-terra'));
  writeFileSync(join(dir,'pr-review.diff'),'diff --git a/a b/a\n'+'x'.repeat(70000)+'FAILMARK');r=invoke();assert.notEqual(r.status,0);assert.equal(existsSync(join(dir,'review-result.txt')),false,'失败不能保留上次成功结果');assert.ok(!(r.stdout+r.stderr).includes('fixture-secret'));
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('continued chunks retain original file and hunk context without altering covered bytes',()=>{
 const source=Buffer.from('diff --git a/example b/example\n--- a/example\n+++ b/example\n@@ -1 +1 @@ label\n+'+'x'.repeat(5000)+'\n');
 const chunks=chunkDiff(source,512);assert.ok(chunks.length>2);const later=chunks.at(-1);assert.match(later.fileHeader,/diff --git a\/example b\/example/);assert.match(later.hunkHeader,/@@ -1 \+1 @@/);assert.equal(verifyChunks(source,chunks),true);
});
test('over-budget input fails without invoking the model',async()=>{
 let calls=0;await assert.rejects(reviewDiff({source:Buffer.alloc(512*16+1,65),system:'s',maxBytes:16,send:async()=>{calls++;return 'ok';}}),/budget/);assert.equal(calls,0);
});
test('ill-formed Unicode in provider findings fails rather than being silently replaced',async()=>{
 await assert.rejects(reviewDiff({source:Buffer.from('x'),system:'s',send:async()=>String.fromCharCode(0xd800)}),/invalid review/);
});
test('overall deadline aborts review instead of reporting partial success',async()=>{
 await assert.rejects(reviewDiff({source:Buffer.from('x'),system:'s',deadlineMs:15,send:({signal})=>new Promise((resolve,reject)=>{
  // Simulate an active request: AbortSignal.timeout alone does not keep Node alive.
  const pending=setTimeout(()=>resolve('late result'),1000);
  signal.addEventListener('abort',()=>{clearTimeout(pending);reject(Error('aborted'));},{once:true});
 })}),/deadline/);
});
test('split prefers file/hunk boundaries and includes adjacent overlap without changing source coverage',()=>{
 const source=Buffer.from('diff --git a/a b/a\n@@ -1 +1 @@\n+'+'x'.repeat(330)+'\ndiff --git a/b b/b\n@@ -1 +1 @@\n+'+'y'.repeat(330)+'\n');const chunks=chunkDiff(source,512);assert.ok(chunks.length>1);assert.ok(chunks[1].bytes.toString().startsWith('diff --git a/b'));assert.ok(chunks[1].contextBefore.endsWith('x'.repeat(330)+'\n'));assert.ok(chunks[0].contextAfter.includes('diff --git a/b'));assert.equal(verifyChunks(source,chunks),true);
});

test('real Git diff entrypoint feeds all large-line chunks into actual reviewer entrypoint',async()=>{
 const {mkdtempSync,writeFileSync,readFileSync,existsSync,rmSync,mkdirSync,readdirSync}=await import('node:fs');const {tmpdir}=await import('node:os');const {join}=await import('node:path');const {spawnSync,execFileSync}=await import('node:child_process');const {createHash}=await import('node:crypto');
 const dir=mkdtempSync(join(tmpdir(),'review-full-chain-'));
 try{
  const git=(...args)=>execFileSync('git',args,{cwd:dir,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  git('init','-q');mkdirSync(join(dir,'hooks'));git('config','core.hooksPath',join(dir,'hooks'));git('config','user.name','test');git('config','user.email','test@example.invalid');git('remote','add','origin','https://github.com/test/repo.git');writeFileSync(join(dir,'base.txt'),'base');git('add','.');git('commit','-qm','base');const base=git('rev-parse','HEAD');
  writeFileSync(join(dir,'large.xml'),'<node text="数据"/>'.repeat(18000));git('add','.');git('commit','-qm','head');const head=git('rev-parse','HEAD');
  const event=join(dir,'event.json');writeFileSync(event,JSON.stringify({pull_request:{base:{sha:base,repo:{full_name:'test/repo'}},head:{sha:head}}}));writeFileSync(join(dir,'pr-review-system.txt'),'system');
  const env={...process.env,RUNNER_TEMP:dir,GITHUB_EVENT_PATH:event,GITHUB_EVENT_NAME:'pull_request',GITHUB_REPOSITORY:'test/repo',GITHUB_SERVER_URL:'https://github.com',PR_BASE_SHA:base,PR_HEAD_SHA:head,OPENROUTER_API_KEY:'fixture'};
  const generate=spawnSync(process.execPath,[new URL('../pr-review-diff.mjs',import.meta.url).pathname],{cwd:dir,env,encoding:'utf8'});assert.equal(generate.status,0,generate.stderr);
  const stub=join(dir,'stub.mjs');writeFileSync(stub,`import {appendFileSync} from 'node:fs';globalThis.fetch=async(_u,o)=>{appendFileSync(process.env.CALLS,JSON.stringify(JSON.parse(o.body))+'\\n');return {ok:true,json:async()=>({choices:[{message:{content:'ok'},finish_reason:'stop'}]})}};`);
  const review=spawnSync(process.execPath,[new URL('../pr-review-chunks.mjs',import.meta.url).pathname],{cwd:dir,encoding:'utf8',timeout:10000,env:{...env,NODE_OPTIONS:`--import=${stub}`,CALLS:join(dir,'calls')}});assert.equal(review.status,0,review.stderr);
  const diff=readFileSync(join(dir,'pr-review.diff')),manifest=JSON.parse(readFileSync(join(dir,'pr-review-coverage.json'))),calls=readFileSync(join(dir,'calls'),'utf8').trim().split('\n').map(JSON.parse);assert.ok(calls.length>1);assert.equal(manifest.chunks.length,calls.length);assert.equal(manifest.bytes,diff.length);assert.equal(manifest.sha256,createHash('sha256').update(diff).digest('hex'));assert.ok(existsSync(join(dir,'review-result.txt')));assert.ok(readdirSync(join(dir,'review-parts')).length>0);
  const reconstructed=Buffer.concat(calls.map(x=>{const m=x.messages[1].content.match(/本块原文：\n```diff\n([\s\S]*?)\n```\n\n后文上下文：/);assert.ok(m);return Buffer.from(m[1]);}));assert.deepEqual(reconstructed,diff);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('large provider finding survives paging into publishable comment files',async()=>{
 const {mkdtempSync,writeFileSync,readFileSync,rmSync,readdirSync,statSync}=await import('node:fs');const {tmpdir}=await import('node:os');const {join}=await import('node:path');const {spawnSync}=await import('node:child_process');const dir=mkdtempSync(join(tmpdir(),'review-pages-'));
 try{
  const finding='汉'.repeat(30000),stub=join(dir,'stub.mjs');writeFileSync(stub,`globalThis.fetch=async()=>({ok:true,json:async()=>({choices:[{message:{content:'汉'.repeat(30000)},finish_reason:'stop'}]})});`);writeFileSync(join(dir,'pr-review-system.txt'),'system');writeFileSync(join(dir,'pr-review.diff'),'diff --git a/a b/a\n+x\n');
  const result=spawnSync(process.execPath,[new URL('../pr-review-chunks.mjs',import.meta.url).pathname],{encoding:'utf8',env:{...process.env,RUNNER_TEMP:dir,OPENROUTER_API_KEY:'fixture',NODE_OPTIONS:`--import=${stub}`}});assert.equal(result.status,0,result.stderr);
  const files=readdirSync(join(dir,'review-parts')).sort();assert.ok(files.length>1);let combined='';for(const file of files){const path=join(dir,'review-parts',file);assert.ok(statSync(path).size<48000);const text=readFileSync(path,'utf8');const match=text.match(/^本次审查第 \d+\/\d+ 页；若页数不齐则发布未完成。\n\n## 🤖 AI 代码审查块 1\/1 · 结果 \d+\/\d+\n\n([\s\S]*)\n\n$/);assert.ok(match);combined+=match[1];}assert.equal(combined,finding);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
