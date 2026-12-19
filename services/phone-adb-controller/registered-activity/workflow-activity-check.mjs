import {renameSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {durableFile,privateDirectory} from '../registered-phone-evidence.mjs';
import {digest,isRecord,requireBinding} from './binding.mjs';

export function createActivityChecks({profile,run,context,ledger,verify,signal,directory,loadChecker}){
  const started=new Set(), accepted=new Map();
  let runtime;
  async function checker(){
    if(runtime)return runtime;
    if(loadChecker)return runtime=await loadChecker();
    const kernel=path.join(profile.runtimeRoot,'scripts/commander-workflow');
    const {loadCommanderManifest}=await import(pathToFileURL(path.join(kernel,'host.mjs')));
    const loaded=loadCommanderManifest(path.join(path.dirname(profile.cwd),'manifest.json'));
    requireBinding(loaded.profile.cwd===profile.cwd && isDeepStrictEqual(loaded.run,run),'checker_run_identity');
    const {createRuntime}=await import(pathToFileURL(path.join(kernel,'skill-adapter.mjs')));
    runtime=await createRuntime({profile:loaded.profile,run,ledger,verifySource:verify});
    return runtime;
  }
  async function check(phase,input){
    const key=input.activity_key,activity=run.contract.activities.find(row=>row.key===key);
    const end=phase==='end';
    requireBinding(activity && (end?isRecord(input.outputs)&&isRecord(input.handoff)&&Object.keys(input).length===3:
      phase==='start'&&Object.keys(input).length===1),'checker_activity_request');
    const prior=accepted.get(key);
    if(prior){
      requireBinding(end && isDeepStrictEqual(input.outputs,prior.outputs)&&isDeepStrictEqual(input.handoff,prior.handoff),'checker_conflicting_delivery');
      return {verdict:'pass'};
    }
    if(!end && started.has(key))return {verdict:'pass'};
    requireBinding(!end || started.has(key),'checker_activity_not_started');
    const actionId=digest(JSON.stringify([run.run_id,key]));
    const scoped={...context,action_id:actionId,host_receipt_dir:path.join(profile.skill_runtime.control_dir,run.run_id,'actions',actionId,'host-tools')};
    const engine=await checker();
    const proposal=end?{outputs:input.outputs,handoff:input.handoff}:null;
    const checked=await engine.checkActivity(activity,proposal,{phase,input:scoped,signal});
    await verify();
    if(checked.verdict==='pass'){
      if(end){
        const dir=privateDirectory(path.join(directory,'checks'),true);
        durableFile(path.join(dir,key+'.json'),JSON.stringify({task_id:run.task_id,run_id:run.run_id,
          definition_sha256:run.definition_sha256,activity_key:key,outputs:input.outputs,verdict:'pass',evidence:checked.evidence}));
        accepted.set(key,proposal);
      }else started.add(key);
    }
    return {verdict:checked.verdict,reason:checked.reason??null};
  }
  function invalidate(key){
    if(!accepted.has(key))return;
    const file=path.join(directory,'checks',key+'.json');
    renameSync(file,file+'.invalidated-'+randomUUID());
    accepted.delete(key);
  }
  return {check,invalidate};
}
