#!/usr/bin/env node
// 受管服务子进程。stdin 来自宿主，stdout 仅返回业务结果，诊断不回显客户数据。
import fs from 'node:fs';
import { Socket } from 'node:net';
import { once } from 'node:events';
import { isDeepStrictEqual } from 'node:util';
import { activeCollection,boundCompany,requireBusiness } from './native-business-task.mjs';
import { performCollection } from './native-collection-business.mjs';
import { loadPool } from './registered-activity/business-scope.mjs';

let pool,guard;
try {
  const {principal,request}=JSON.parse(fs.readFileSync(0,'utf8'));
  const fd=Number(process.env.FOUNDATION_BUSINESS_GUARD_FD);
  requireBusiness(Number.isSafeInteger(fd) && fd>=3);
  guard=new Socket({fd,readable:true,writable:true});
  guard.setTimeout(7000,()=>guard.destroy(Error('OWNER_CHECK_TIMEOUT')));
  async function live(){
    const result=once(guard,'data');
    guard.write('check\n');
    requireBusiness(String((await result)[0])==='yes\n','OWNER_REVOKED');
  }
  await live();
  const frozen=await activeCollection(principal,process.env);
  const context=boundCompany(process.env.LEADGEN_HOST_CONFIG,process.env.LEADGEN_HOST_CONFIG_SHA256,principal,frozen.binding_key);
  pool=await loadPool(context);
  const result=await performCollection(pool,context,frozen,principal,request,{revalidate:async()=>{
    await live();
    requireBusiness(isDeepStrictEqual(frozen,await activeCollection(principal,process.env)),'BUSINESS_SCOPE_CHANGED');
  }});
  process.stdout.write(JSON.stringify(result));
} catch { process.exitCode=1; }
finally { guard?.destroy();await pool?.end(); }
