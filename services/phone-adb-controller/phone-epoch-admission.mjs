import {epochErrorCode,epochDiagnosticFields} from './epoch-admission-diagnostic.mjs';
// A lost external epoch is independent of this parent's own child close facts.
// Only the single maintenance validator decides route/Task/noninterference facts.
export function createPhoneEpochGuard({root,env,frozen,state,deadlineMs,includeCurrentAuthority=false}){
 const spec=frozen?.phone_scope;
 if(['discovery_phone_scope','collection_phone_scope','outreach_phone_scope'].some(key=>Object.hasOwn(frozen??{},key)))return async()=>{
  state.epochFenceLost=true;state.executionUnknown=true;
  throw Object.assign(Error('EPOCH_LEGACY_RETIRED'),{code:'EPOCH_LEGACY_RETIRED',epochFenceLost:true,resourceUnknown:true,externalEffect:'unknown'});
 };
 if(spec?.policy?.schema_version!==2)return undefined;
 const readBudget=deadlineMs===undefined?undefined:Object.freeze({deadlineMs,maxAttempts:2});
 return async()=>{
  try{
   if(state.epochFenceLost)throw Object.assign(Error('EPOCH_ADMISSION_LOST'),{code:'EPOCH_ADMISSION_LOST'});
   const {canAuthorizeNativeFrame}=await import('./device-epoch-fence-admission.mjs');
   const proof=await canAuthorizeNativeFrame({root,env,frozen,readBudget,includeCurrentAuthority});
   if(proof?.authorized!==true)throw Object.assign(Error('EPOCH_ADMISSION_REQUIRED'),{code:'EPOCH_ADMISSION_REQUIRED'});
   return proof;
  }catch(error){
   state.epochFenceLost=true;state.executionUnknown=true;
   const originalCode=epochErrorCode(error),code=/^EPOCH_[A-Z0-9_]+$/.test(originalCode??'')?originalCode:'EPOCH_ADMISSION_FAILED';
   throw Object.assign(Error(code),{code,epochFenceLost:true,resourceUnknown:true,externalEffect:'unknown',...epochDiagnosticFields(error)});
  }
 };
}
