// 运行身份和路由来自宿主。操作名称、参数与数据库事务归业务服务所有。
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { exact, need } from './registered-activity/business-scope.mjs';
import { outboxOperations } from './native-outbox-delivery.mjs';
import { actionReservationOperations } from './native-action-reservation.mjs';
import { describeNativeBusiness } from './native-business-description.mjs';
import { readNativeCompanySnapshot } from './native-company-snapshot.mjs';
import { readExternalRecord } from './native-external-record.mjs';

export async function runBusinessRequest(input, {
  readOnly=false, readScope, connect, live, handlers, collection, capture, readRecord, updateRecord, insertRecord,
  transcribeAudio, recordAudio, managedReceipts, invokeOutbox, openExternalRecords, invokeActionReservation,
}) {
  exact(input,readOnly?['principal']:['principal','request']);
  const {principal,request}=input;
  exact(principal,['task_id','run_id','machine_id','tenant_id']);
  if (!readOnly) {
    exact(request,['operation','input']);
    await live();
  }
  const deviceCapture=!readOnly && request.operation==='capture_adb_original';
  const managedRecordRead=!readOnly && request.operation==='record_read';
  const managedRecordUpdate=!readOnly && request.operation==='record_update';
  const managedExternalRecordRead=!readOnly && request.operation==='external_record_read';
  const managedRecordInsert=!readOnly && request.operation==='record_insert';
  const managedCompanySnapshot=!readOnly && request.operation==='company_snapshot';
  const managedDescribe=!readOnly && request.operation==='describe';
  const audioCapture=!readOnly && request.operation==='capture_audio_original';
  const managedOutbox=!readOnly && outboxOperations.includes(request.operation);
  const managedActionReservation=!readOnly && actionReservationOperations.includes(request.operation);
  const managedAsr=!readOnly && request.operation==='asr';
  const mode={deviceCapture,...(managedRecordRead?{managedRecordRead}: {}),
    ...(managedRecordUpdate?{managedRecordUpdate}: {}),...(managedRecordInsert?{managedRecordInsert}: {}),
    ...(managedCompanySnapshot?{managedCompanySnapshot}: {}),...(managedDescribe?{managedDescribe}: {}),
    ...(managedExternalRecordRead?{managedExternalRecordRead}: {}),
    ...((managedAsr || audioCapture)?{managedAsr:true}: {}),...(managedOutbox?{managedOutbox}: {}),
    ...(managedActionReservation?{managedActionReservation}: {})};
  const scope=await readScope(principal,mode);
  async function sameScope() {
    need(isDeepStrictEqual(scope,await readScope(principal,mode)),'SCOPE_CHANGED');
  }
  const revalidate=async()=>{await live();await sameScope();};
  if (deviceCapture) {
    return capture(scope.resource.context,principal,request.input,{deadline:scope.deadline,revalidate});
  }
  if (managedRecordUpdate || managedRecordInsert || managedAsr || audioCapture || managedOutbox || managedActionReservation) {
    const authorize=async()=>{
      await sameScope();
      await live();
      need(Number.isSafeInteger(scope.deadline) && scope.deadline>Date.now(),'DEADLINE');
    };
    await authorize();
    const receipts=scope.skillOnly?(managedReceipts??{}):undefined;
    let result;
    if (managedActionReservation) {
      result=await invokeActionReservation(scope,principal,request,{authorize});
      await authorize();
    } else if (managedOutbox) {
      result=await invokeOutbox(scope,principal,request,{authorize});
      await authorize();
    } else if (managedAsr) result=await transcribeAudio(scope,principal,request.input,{authorize});
    else if (audioCapture) result=await recordAudio(scope,principal,request.input,{authorize});
    else if (managedRecordInsert) result=await insertRecord(scope,principal,request.input,{authorizeInsert:authorize, ...(receipts && {managedReceipts:receipts})});
    else result=await updateRecord(scope,principal,request.input,{authorizeUpdate:authorize, ...(receipts && {managedReceipts:receipts})});
    await live();
    return result;
  }
  if (managedRecordRead || managedCompanySnapshot || managedDescribe || managedExternalRecordRead) {
    await revalidate();
    let record;
    if (managedDescribe) record=describeNativeBusiness(scope,request.input);
    else if (managedExternalRecordRead) record=await readExternalRecord(scope,principal,request.input,{connect,revalidate,openExternalRecords});
    else if (managedCompanySnapshot) record=await readNativeCompanySnapshot(scope,principal,request.input,connect);
    else record=await readRecord(scope,principal,request.input);
    await sameScope();
    await live();
    need(Number.isSafeInteger(scope.deadline) && scope.deadline>Date.now(),'DEADLINE');
    return record;
  }
  need(scope.skillOnly !== true,'LEGACY_OPERATION');
  if (scope.workflow==='douyin_video_processing') {
    return readOnly?collection.read(principal):collection.perform(principal,request,live);
  }
  const handler=handlers.get(scope.workflow);
  need(handler,'WORKFLOW');
  const ctx=scope.resource.context;
  const pool=await connect(ctx);
  try {
    if (!readOnly) {
      return await handler.perform(pool,ctx,scope,principal,request,{revalidate});
    }
    const facts=await handler.read(pool,ctx,scope,principal);
    need(facts?.verified===true && facts.task_id===principal.task_id && facts.run_id===principal.run_id,'READBACK_SCOPE');
    await sameScope();
    const hash=createHash('sha256').update(JSON.stringify(facts)).digest('hex');
    return {task_id:principal.task_id,run_id:principal.run_id,verified:true,evidence:[{ref:'business-readback:sha256:'+hash}]};
  } finally {await pool.end();}
}
