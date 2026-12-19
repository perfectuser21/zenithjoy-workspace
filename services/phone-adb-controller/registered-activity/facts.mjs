import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {loadCapability,requireBinding,isRecord} from './binding.mjs';

export async function readFact({cwd,request},role='facts') {
  const {identity,context,operation:kind,args,activity_contract:contract}=request;
  const activityKey=contract?.key??identity?.activity;
  requireBinding(isRecord(args),'fact_args');
  const {handler,binding}=await loadCapability({cwd,identity,activityKey,kind,context,role});
  const result=await handler({kind,args,binding,activityKey,identity,cwd});
  requireBinding(isRecord(result) && ['available','unavailable'].includes(result.status) &&
    typeof result.source==='string' && result.source.trim() && (result.status!=='available' ||
    (result.facts!==null && typeof result.facts==='object')),'fact_result');
  return result;
}
if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {
    const chunks=[];for await(const chunk of process.stdin)chunks.push(chunk);
    process.stdout.write(JSON.stringify(await readFact({cwd:process.cwd(),request:JSON.parse(Buffer.concat(chunks))})));
  } catch {
    process.stdout.write(JSON.stringify({status:'unavailable',source:'registered-activity',reason:'fact_unavailable'}));
  }
}
