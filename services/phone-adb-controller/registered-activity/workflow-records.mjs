import {mkdirSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {digest,safeEntry} from './binding.mjs';

export const recordKinds=new Set(['record_read','record_insert','record_update']);

// Reuse the Worker journal and registered record provider. The agent supplies
// the next operation and its business fields, never the connection or scope.
export async function createRecordCaller({profile,run,activityKey,context,kinds,signal}) {
  const source=path.join(profile.runtimeRoot,'scripts/commander-workflow/skill-tools-mcp.mjs');
  const {prepareHostTools,createHostToolCaller}=await import(pathToFileURL(source));
  const runtime=profile.skill_runtime;
  if(!safeEntry(runtime.control_dir)||!kinds.every(kind=>runtime.host_tools.kinds.includes(kind)))
    throw Error('registered_workflow_record_binding');
  const actionId=digest(JSON.stringify([run.run_id,activityKey]));
  const action=path.join(profile.cwd,runtime.control_dir,run.run_id,'actions',actionId);
  const directory=path.join(action,'host-tools');
  mkdirSync(directory,{recursive:true,mode:0o700});
  const inputFile=path.join(action,'activity-input.json');
  const identity={task_id:run.task_id,run_id:run.run_id,activity_key:activityKey,action_id:actionId};
  const write=(file,value)=>writeFileSync(file,JSON.stringify(value),{flag:'wx',mode:0o600,flush:true});
  write(inputFile,{identity,activity_key:activityKey,context:{...context,host_receipt_dir:path.relative(profile.cwd,directory)}});
  const binding=prepareHostTools({config:{...runtime.host_tools,kinds},cwd:profile.cwd,files:profile.files,
    inputFile,directory,identity,activityKey,deadlineMs:run.deadline_ms,registeredOnly:true});
  write(path.join(action,'host-tools-binding.json'),binding);
  return createHostToolCaller(binding,{isStopping:()=>signal?.aborted===true});
}
