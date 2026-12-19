#!/usr/bin/env node
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync,renameSync,rmSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
const DEFAULT_LIMIT=64000;

export function chunkDiff(source,maxBytes=DEFAULT_LIMIT){
 if(!Buffer.isBuffer(source)||!Number.isSafeInteger(maxBytes)||maxBytes<4)throw Error('invalid diff or chunk limit');
 decoder.decode(source);
 const chunks=[];
 if(!source.length)return [{index:0,start:0,end:0,sha256:digest(source),bytes:source}];
 let start=0;
 while(start<source.length){
  let end=Math.min(source.length,start+maxBytes);
  if(end<source.length){
   while(end>start&&(source[end]&0xc0)===0x80)end--;
   if(end===start)throw Error('chunk limit splits UTF-8 codepoint');
   const fileBoundary=source.lastIndexOf(Buffer.from('\ndiff --git '),end-1);
   const hunkBoundary=source.lastIndexOf(Buffer.from('\n@@ '),end-1);
   const boundary=fileBoundary>=start&&fileBoundary+1>start+Math.floor(maxBytes/2)?fileBoundary:hunkBoundary;
   const newline=source.lastIndexOf(10,end-1);
   if(boundary>=start && boundary+1>start+Math.floor(maxBytes/2))end=boundary+1;
   else if(newline>=start && newline+1>start+Math.floor(maxBytes/2))end=newline+1;
  }
  const bytes=source.subarray(start,end);decoder.decode(bytes);
  const marker=source.lastIndexOf(Buffer.from('\ndiff --git '),Math.max(0,start-1));
  const headerStart=marker>=0?marker+1:0;const headerEnd=source.indexOf(10,headerStart);
  const contextText=(from,to)=>new TextDecoder().decode(source.subarray(from,Math.min(to<0?source.length:to,from+1024)));
  const fileHeader=contextText(headerStart,headerEnd);
  const hunkMarker=source.lastIndexOf(Buffer.from('\n@@ '),Math.max(0,start-1));
  const hunkStart=hunkMarker>headerStart?hunkMarker+1:-1;
  const hunkHeader=hunkStart<0?'':contextText(hunkStart,source.indexOf(10,hunkStart));
  let beforeStart=Math.max(0,start-2048),afterEnd=Math.min(source.length,end+2048);
  while(beforeStart<start&&(source[beforeStart]&0xc0)===0x80)beforeStart++;
  while(afterEnd>end&&afterEnd<source.length&&(source[afterEnd]&0xc0)===0x80)afterEnd--;
  const contextBefore=decoder.decode(source.subarray(beforeStart,start));
  const contextAfter=decoder.decode(source.subarray(end,afterEnd));
  chunks.push({index:chunks.length,start,end,sha256:digest(bytes),bytes,fileHeader,hunkHeader,contextBefore,contextAfter});start=end;
 }
 return chunks;
}
export function verifyChunks(source,chunks){
 if(!Array.isArray(chunks)||!chunks.length)throw Error('missing chunks');
 let offset=0;
 for(let i=0;i<chunks.length;i++){
  const c=chunks[i];if(c.index!==i||c.start!==offset||c.end<c.start||(c.end===c.start&&(source.length!==0||chunks.length!==1))||c.end>source.length||!Buffer.isBuffer(c.bytes)||c.bytes.length!==c.end-c.start||digest(c.bytes)!==c.sha256||!c.bytes.equals(source.subarray(c.start,c.end)))throw Error('diff coverage mismatch');
  decoder.decode(c.bytes);offset=c.end;
 }
 if(offset!==source.length||digest(Buffer.concat(chunks.map(c=>c.bytes)))!==digest(source))throw Error('diff coverage incomplete');
 return true;
}

export async function reviewDiff({source,system,maxBytes=DEFAULT_LIMIT,concurrency=6,deadlineMs=3300000,send}){
 if(typeof system!=='string'||!system.trim()||typeof send!=='function'||!Number.isInteger(concurrency)||concurrency<1||concurrency>12)throw Error('invalid review configuration');
 if(!Buffer.isBuffer(source)||source.length>512*maxBytes)throw Error('diff exceeds review chunk budget');
 const chunks=chunkDiff(source,maxBytes);verifyChunks(source,chunks);
 if(chunks.length>512)throw Error('diff exceeds review chunk budget');
 if(!Number.isSafeInteger(deadlineMs)||deadlineMs<1)throw Error('invalid review deadline');
 const signal=AbortSignal.timeout(deadlineMs);
 const results=new Array(chunks.length);let next=0,failed;
 async function worker(){
  while(!failed){if(signal.aborted){failed=Error('review deadline exceeded');return;}const i=next++;if(i>=chunks.length)return;
   try{const value=await send({chunk:chunks[i],system,total:chunks.length,signal});if(typeof value!=='string'||!value.trim()||Buffer.from(value,'utf8').toString('utf8')!==value)throw Error('empty or invalid review');results[i]=value;}
   catch(e){failed=e;return;}
  }
 }
 await Promise.all(Array.from({length:Math.min(concurrency,chunks.length)},()=>worker()));
 if(signal.aborted)throw Error('review deadline exceeded');if(failed)throw failed;
 if(results.length!==chunks.length||Array.from(results).some(x=>typeof x!=='string'||!x.trim()))throw Error('review coverage incomplete');
 verifyChunks(source,chunks);
 return {chunks,results,output:results.map((value,i)=>`## 审查分块 ${i+1}/${chunks.length}\n\n${value}`).join('\n\n'),sha256:digest(source)};
}

function requestBody(system,chunk,total){
 const text=decoder.decode(chunk.bytes);
 const content=total===1?`请审查以下代码变更：\n\n\`\`\`diff\n${text}\n\`\`\``:`请审查完整差异的第 ${chunk.index+1}/${total} 块，原始字节区间 [${chunk.start}, ${chunk.end})，当前文件头为 ${chunk.fileHeader}，最近修改段为 ${chunk.hunkHeader}；相邻上下文是重叠副本；跨文件关系无法确认时明确指出。\n\n前文上下文：\n\`\`\`diff\n${chunk.contextBefore}\n\`\`\`\n\n本块原文：\n\`\`\`diff\n${text}\n\`\`\`\n\n后文上下文：\n\`\`\`diff\n${chunk.contextAfter}\n\`\`\``;
 return {model:'openai/gpt-6.1-terra',messages:[{role:'system',content:system},{role:'user',content}],max_completion_tokens:4096,reasoning:{effort:'none',exclude:true}};
}
export async function sendReview({chunk,system,total,signal},{fetchFn=fetch,token=process.env.OPENROUTER_API_KEY,sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))}={}){
 if(!token)throw Error('review credential missing');
 let reason='unknown';
 for(let attempt=0;attempt<3;attempt++){
  try{
   const response=await fetchFn('https://openrouter.ai/api/v1/chat/completions',{method:'POST',redirect:'error',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json','X-Title':'ZenithJoy PR Review'},body:JSON.stringify(requestBody(system,chunk,total)),signal:signal?AbortSignal.any([signal,AbortSignal.timeout(180000)]):AbortSignal.timeout(180000)});
   if(response.ok){
    const body=await response.json();const choice=Array.isArray(body?.choices)?body.choices[0]:undefined;const content=choice?.message?.content;
    if(body?.error!=null||choice?.error!=null||choice?.message?.error!=null)reason='provider_error';
    else if(choice?.message?.refusal)reason='refusal';
    else if(choice?.finish_reason!=='stop')reason='incomplete';
    else if(typeof content==='string'&&content.trim())return content;
    else reason='empty_or_invalid';
   }else reason=Number.isInteger(response.status)&&response.status>=100&&response.status<=599?`http_${response.status}`:'http_error';
  }catch(error){reason=['AbortError','TimeoutError'].includes(error?.name)?'timeout':'transport_or_invalid_response';}
  if(signal?.aborted)throw Error('review deadline exceeded');
  if(attempt<2)await sleep(5000);
 }
 throw Error(`review chunk ${chunk.index+1}/${total} failed (${reason})`);
}

async function main(){
 const dir=process.env.RUNNER_TEMP;if(!dir)throw Error('RUNNER_TEMP is required');
 const output=join(dir,'review-result.txt'),partial=output+'.tmp',resultDir=join(dir,'review-parts');
 rmSync(output,{force:true});rmSync(partial,{force:true});rmSync(join(dir,'pr-review-coverage.json'),{force:true});rmSync(resultDir,{recursive:true,force:true});
 const source=readFileSync(join(dir,'pr-review.diff'));const system=readFileSync(join(dir,'pr-review-system.txt'),'utf8');
 const reviewed=await reviewDiff({source,system,send:sendReview});
 mkdirSync(resultDir,{mode:0o700});
 const pages=[];let page='';
 function flush(){if(page){pages.push(page);page='';}}
 for(let i=0;i<reviewed.results.length;i++){
  const pieces=chunkDiff(Buffer.from(reviewed.results[i]),45000);
  for(const piece of pieces){
   const text=`## 🤖 AI 代码审查块 ${i+1}/${reviewed.results.length} · 结果 ${piece.index+1}/${pieces.length}\n\n${decoder.decode(piece.bytes)}\n\n`;
   if(Buffer.byteLength(page)+Buffer.byteLength(text)>47000)flush();
   page+=text;
  }
 }
 flush();
 for(let i=0;i<pages.length;i++)writeFileSync(join(resultDir,`${String(i+1).padStart(5,'0')}.txt`),`本次审查第 ${i+1}/${pages.length} 页；若页数不齐则发布未完成。\n\n${pages[i]}`,{mode:0o600});
 const manifest={sha256:reviewed.sha256,bytes:source.length,chunks:reviewed.chunks.map(({index,start,end,sha256})=>({index,start,end,sha256}))};
 writeFileSync(join(dir,'pr-review-coverage.json'),JSON.stringify(manifest,null,2)+'\n',{mode:0o600});
 writeFileSync(partial,reviewed.output+'\n',{mode:0o600});renameSync(partial,output);
 console.log(`review complete: ${reviewed.chunks.length} chunks, ${source.length} bytes, sha256 ${reviewed.sha256}`);
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url)main().catch(error=>{console.error(`review failed: ${error.message}`);process.exitCode=1;});
