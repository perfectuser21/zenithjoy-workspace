#!/usr/bin/env node
// 受管服务子进程。stdin 来自宿主，stdout 仅返回业务结果，诊断不回显客户数据。
import fs from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Socket } from 'node:net';
import { isDeepStrictEqual } from 'node:util';
import { activeCollection,priorCollection,boundCompany,requireBusiness,verifyOwnerConnection } from './native-business-task.mjs';
import { performCollection } from './native-collection-business.mjs';
import { loadPool } from './registered-activity/business-scope.mjs';

export async function runCollection(principal,request,live) {
  const frozen=await activeCollection(principal,process.env);
  const context=boundCompany(process.env.LEADGEN_HOST_CONFIG,process.env.LEADGEN_HOST_CONFIG_SHA256,principal,frozen.binding_key);
  const pool=await loadPool(context);
  try {
    return await performCollection(pool,context,frozen,principal,request,{
      readPrior:run=>priorCollection(run,process.env),
      revalidate:async()=>{
        await live();
        requireBusiness(isDeepStrictEqual(frozen,await activeCollection(principal,process.env)),'BUSINESS_SCOPE_CHANGED');
      }
    });
  } finally {await pool.end();}
}

async function main() {
  const {principal,request}=JSON.parse(fs.readFileSync(0,'utf8'));
  const fd=Number(process.env.FOUNDATION_BUSINESS_GUARD_FD);
  requireBusiness(Number.isSafeInteger(fd) && fd>=3);
  const guard=new Socket({fd,readable:true,writable:true});
  const live=()=>verifyOwnerConnection(guard);
  try {
    await live();
    process.stdout.write(JSON.stringify(await runCollection(principal,request,live)));
  } finally {guard.destroy();}
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  main().catch(()=>{process.exitCode=1;});
}
