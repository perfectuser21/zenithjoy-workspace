#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Socket } from 'node:net';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { requireBusiness,verifyOwnerConnection,sealNativeAudio,verifyNativeAudio } from './native-business-task.mjs';
import { readNativeBusinessScope } from './native-business-router.mjs';
import { captureAdbOriginal } from './native-adb-original.mjs';
import { runBusinessRequest } from './native-business-dispatch.mjs';
import { performDiscovery,readDiscovery } from './native-discovery-business.mjs';
import { performScoring,readScoring } from './native-scoring-business.mjs';
import { performOutreach,readOutreach } from './native-outreach-business.mjs';
import { runCollection } from './native-collection-business-cli.mjs';
import { runCollectionReadback } from './native-collection-readback-cli.mjs';
import { readNativeRecord, updateNativeRecord, insertNativeRecord } from './native-record-read.mjs';
import { captureNativeAudio } from './native-audio-original.mjs';
import { invokeNativeOutbox } from './native-outbox-delivery.mjs';
import { invokeNativeActionReservation } from './native-action-reservation.mjs';
import { transcribeNativeAudio } from './native-asr.mjs';
import { loadPool } from './registered-activity/business-scope.mjs';

const handlers=new Map([
  ['douyin_video_discovery',{perform:performDiscovery,read:readDiscovery}],
  ['douyin_comment_scoring',{perform:performScoring,read:readScoring}],
  ['douyin_lead_outreach',{perform:performOutreach,read:readOutreach}]
]);

export async function runCommand(readOnly) {
  const {managed_receipts, ...input}=JSON.parse(readFileSync(0,'utf8'));
  const managed=!readOnly&&process.env.FOUNDATION_BUSINESS_MANAGED_RECEIPTS==='1';
  requireBusiness(managed_receipts===undefined||managed,'BUSINESS_RECEIPT_TRANSPORT');
  let scope;
  let guard;
  if (!readOnly) {
    const fd=Number(process.env.FOUNDATION_BUSINESS_GUARD_FD);
    requireBusiness(Number.isSafeInteger(fd) && fd>=3);
    guard=new Socket({fd,readable:true,writable:true});
  }
  try {
    const verifyProof=(digest,proof)=>verifyNativeAudio(guard,digest,proof);
    const result=await runBusinessRequest(input,{
      readOnly,handlers,connect:loadPool,capture:captureAdbOriginal,readRecord:readNativeRecord,
      updateRecord:updateNativeRecord,insertRecord:insertNativeRecord,managedReceipts:managed_receipts,
      transcribeAudio:(scope,principal,body,options)=>transcribeNativeAudio(scope,principal,body,{...options,verifyProof}),
      recordAudio:(scope,principal,body,options)=>captureNativeAudio(scope,principal,body,{
        ...options,verifyProof,sealProof:digest=>sealNativeAudio(guard,digest),
      }),
      invokeOutbox:invokeNativeOutbox,invokeActionReservation:invokeNativeActionReservation,
      readScope:async(principal,mode)=>{
        scope=await readNativeBusinessScope(principal,process.env,mode);
        return scope;
      },
      live:()=>verifyOwnerConnection(guard),collection:{perform:runCollection,read:runCollectionReadback}
    });
    const resultJson=JSON.stringify(result);
    const producer=managed&&scope?.skillOnly&&['record_read','company_snapshot','asr'].includes(input.request.operation);
    process.stdout.write(producer ? JSON.stringify({
      protocol:'foundation-business-receipt/v1',result,deadline_ms:scope.deadline,
      sha256:createHash('sha256').update(resultJson).digest('hex'),
    }) : resultJson);
  } finally {guard?.destroy();}
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  runCommand(false).catch(()=>{process.exitCode=1;});
}
