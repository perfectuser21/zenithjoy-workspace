// 所有证据均来自当前 run 的原生只读文件；不向 Checker 开放文件名、命令或数据库参数。
import fs from 'node:fs';
import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {pathToFileURL} from 'node:url';
import {digest,isRecord,requireBinding,safeEntry} from './binding.mjs';
const pick=(value,keys)=>Object.fromEntries(keys.filter(key=>Object.hasOwn(value,key)).map(key=>[key,value[key]]));
function file(name) {
  requireBinding(fs.realpathSync(name)===name,'fact_path');
  const stat=fs.statSync(name);
  requireBinding(stat.isFile() && stat.uid===process.getuid() && !(stat.mode&0o022) && stat.size<=8*1024*1024,'fact_file');
  return fs.readFileSync(name);
}
function receipts(directory,cwd,activityKey,run) {
  if(!fs.existsSync(directory))return [];
  requireBinding(fs.realpathSync(directory)===directory,'fact_path');
  const result=[];
  for(const item of fs.readdirSync(directory,{withFileTypes:true})){
    if(!item.isDirectory() || !/^[a-f0-9]{64}$/.test(item.name))continue;
    const action=path.join(directory,item.name),configFile=path.join(action,'host-tools-binding.json');
    if(!fs.existsSync(configFile))continue;
    const raw=file(configFile),cfg=JSON.parse(raw);
    if(cfg.activity_key!==activityKey)continue;
    const root=path.join(action,'host-tools'),inputFile=path.join(action,'activity-input.json');
    requireBinding(cfg.identity?.run_id===run.run_id && cfg.identity.task_id===run.task_id && cfg.identity.action_id===item.name &&
      cfg.identity.activity_key===activityKey && cfg.cwd===cwd && cfg.directory===root && cfg.input_file===inputFile &&
      cfg.input_sha256===digest(file(inputFile)) && fs.realpathSync(root)===root,'fact_receipt_identity');
    const bindingHash=digest(JSON.stringify(cfg));
    for(const name of fs.readdirSync(root).sort()){
      if(!/^[a-zA-Z0-9_-]{1,100}\.json$/.test(name))continue;
      const receiptFile=path.join(root,name),bytes=file(receiptFile),receipt=JSON.parse(bytes);
      requireBinding(receipt.binding_sha256===bindingHash,'fact_receipt_binding');
      const row={activity_key:activityKey,action_id:item.name,action_name:name.slice(0,-5),state:receipt.state,
        path:path.relative(cwd,receiptFile),sha256:digest(bytes)};
      if(receipt.state==='terminal'){
        const response=receipt.response,output=file(receiptFile+'.stdout');
        requireBinding(response?.evidence_ref===receiptFile && response.stdout_sha256===digest(output),'fact_receipt_drift');
        const recorded=JSON.parse(output).registered_tool;
        if(recorded){
          requireBinding(recorded.activity_key===activityKey && recorded.action_name===row.action_name &&
            cfg.kinds.includes(recorded.kind),'fact_receipt_kind');
          row.kind=recorded.kind;
        }
        row.exit_code=response.exit_code;
      }
      result.push(row);
    }
  }
  return result;
}
export function readFactManifest({binding,activityKey,cwd}) {
  requireBinding(binding.run_directory===path.dirname(cwd),'fact_scope');
  const manifestFile=path.join(binding.run_directory,'manifest.json');
  const {profile,run}=JSON.parse(file(manifestFile));
  requireBinding(isDeepStrictEqual(run,binding.kernel_run) && run.run_id===binding.run_id && run.task_id===binding.task_id &&
    profile.cwd===cwd && Object.hasOwn(profile.skill_runtime.activities,activityKey),'fact_scope');
  return {run,profile};
}
export async function readFact({kind,args,binding,activityKey,cwd}) {
  requireBinding(isRecord(args) && Object.keys(args).length===0,'fact_scope');
  const {run,profile}=readFactManifest({binding,activityKey,cwd});
  const available=(source,facts)=>({status:'available',source,facts});
  if(kind==='run.identity'){
    return available('manifest.json',{task_id:run.task_id,run_id:run.run_id,workflow:run.contract.workflow,
      binding_key:run.input.binding_key,deadline_ms:run.deadline_ms,...pick(run,['cleanup_deadline_ms']),
      business:pick(run.input.business,profile.skill_runtime.activities[activityKey].context_keys)});
  }
  const control=profile.skill_runtime.control_dir;
  requireBinding(safeEntry(control),'fact_path');
  const root=path.join(cwd,control,run.run_id);
  if(kind==='host.receipts')return available(path.relative(cwd,path.join(root,'actions')),{receipts:receipts(path.join(root,'actions'),cwd,activityKey,run)});
  requireBinding(kind==='run.progress','fact_scope');
  const entry=path.join(profile.runtimeRoot,'src/orchestrator/commander-usage-ledger.js');
  const {readRunLedger}=await import(pathToFileURL(entry));
  const identity={task_id:run.task_id,run_id:run.run_id};
  const snapshot=readRunLedger({directory:path.join(root,'ledger'),identity});
  const keys=['activity_key','action_id','attempt','phase','kind','status','started_at_ms','ended_at_ms'];
  return available(path.relative(cwd,path.join(root,'ledger')),{...identity,as_of_ms:snapshot.as_of_ms,
    attempts:snapshot.attempts.map(row=>pick(row,keys)),observations:snapshot.observations.map(row=>pick(row,keys))});
}
