import {mkdirSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {nativeControlKinds} from './native-adb.mjs';
import {digest,safeEntry} from './binding.mjs';

export const recordKinds=new Set(['record_read','record_insert','record_update']);
export const phoneKinds=new Set([
  'phone_close_app','phone_return_safe_desktop','phone_open_url','phone_open_pasted_profile','phone_open_self',
  'phone_foreground','phone_open_app','phone_paste','phone_input_focus','phone_input_ime',
  'phone_input_enable','phone_input_switch','phone_input_insert','phone_input_restore',
  'phone_record_status','phone_record_start','phone_record_stop','phone_record_audio','phone_record_frame',
]);
export const capabilityKinds=new Set([...recordKinds,...phoneKinds,...nativeControlKinds,'phone_preflight','phone_release','outbox_fields','outbox_deliver','company_snapshot','link_resolve',
  'order_read','order_claim','order_prepare','order_writeback','order_release','outreach_preflight_read','dm_commit_once',
  'run_read_fact','visual_observe','asr_transcribe']);

// Reuse the Worker journal and registered providers. The agent supplies
// the next operation and its business fields, never the connection or scope.
export async function createCapabilityCaller({profile,run,activityKey,context,kinds,signal}) {
  const source=path.join(profile.runtimeRoot,'scripts/commander-workflow/skill-tools-mcp.mjs');
  const {prepareHostTools,createHostToolCaller}=await import(pathToFileURL(source));
  const runtime=profile.skill_runtime;
  if(!safeEntry(runtime.control_dir)||!kinds.every(kind=>runtime.host_tools.kinds.includes(kind)))
    throw Error('registered_workflow_capability_binding');
  const actionId=digest(JSON.stringify([run.run_id,activityKey]));
  const action=path.join(profile.cwd,runtime.control_dir,run.run_id,'actions',actionId);
  const directory=path.join(action,'host-tools');
  mkdirSync(directory,{recursive:true,mode:0o700});
  const inputFile=path.join(action,'activity-input.json');
  const identity={task_id:run.task_id,run_id:run.run_id,activity_key:activityKey,action_id:actionId};
  const write=(file,value)=>writeFileSync(file,JSON.stringify(value),{flag:'wx',mode:0o600,flush:true});
  write(inputFile,{identity,activity_key:activityKey,context:{...context,host_receipt_dir:path.relative(profile.cwd,directory)}});
  const cleanup=run.contract.activities.some(activity=>activity.key===activityKey&&activity.runtime.phase==='finalize');
  const deadlineMs=cleanup?(run.cleanup_deadline_ms??run.deadline_ms):run.deadline_ms;
  const binding=prepareHostTools({config:{...runtime.host_tools,kinds},cwd:profile.cwd,files:profile.files,
    inputFile,directory,identity,activityKey,deadlineMs,registeredOnly:true});
  write(path.join(action,'host-tools-binding.json'),binding);
  return createHostToolCaller(binding,{isStopping:()=>signal?.aborted===true});
}
