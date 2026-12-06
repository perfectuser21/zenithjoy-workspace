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
function readActionBinding(action, cwd, activityKey, run, cfg) {
  const root=path.join(action,'host-tools'),inputFile=path.join(action,'activity-input.json');
  requireBinding(cfg.identity?.run_id===run.run_id && cfg.identity.task_id===run.task_id &&
    cfg.identity.action_id===path.basename(action) && cfg.identity.activity_key===activityKey &&
    cfg.activity_key===activityKey && cfg.cwd===cwd && cfg.directory===root && cfg.input_file===inputFile &&
    cfg.input_sha256===digest(file(inputFile)) && fs.realpathSync(root)===root,'fact_receipt_identity');
  return root;
}
function readActionOutput(receiptFile, receipt, cfg, activityKey, actionName) {
  const response=receipt.response,raw=file(receiptFile+'.stdout');
  requireBinding(response?.evidence_ref===receiptFile && response.stdout_sha256===digest(raw),'fact_receipt_drift');
  const output=JSON.parse(raw),recorded=output.registered_tool;
  if(recorded){
    requireBinding(recorded.activity_key===activityKey && recorded.action_name===actionName &&
      cfg.kinds.includes(recorded.kind),'fact_receipt_kind');
  }
  return output;
}
function receipts(directory,cwd,activityKey,run) {
  if(!fs.existsSync(directory))return [];
  requireBinding(fs.realpathSync(directory)===directory,'fact_path');
  const result=[];
  for(const item of fs.readdirSync(directory,{withFileTypes:true})){
    if(!item.isDirectory() || !/^[a-f0-9]{64}$/.test(item.name))continue;
    const action=path.join(directory,item.name),configFile=path.join(action,'host-tools-binding.json');
    if(!fs.existsSync(configFile))continue;
    const cfg=JSON.parse(file(configFile));
    if(cfg.activity_key!==activityKey)continue;
    const root=readActionBinding(action,cwd,activityKey,run,cfg);
    const bindingHash=digest(JSON.stringify(cfg));
    for(const name of fs.readdirSync(root).sort()){
      if(!/^[a-zA-Z0-9_-]{1,100}\.json$/.test(name))continue;
      const receiptFile=path.join(root,name),bytes=file(receiptFile),receipt=JSON.parse(bytes);
      requireBinding(receipt.binding_sha256===bindingHash,'fact_receipt_binding');
      const row={activity_key:activityKey,action_id:item.name,action_name:name.slice(0,-5),state:receipt.state,
        path:path.relative(cwd,receiptFile),sha256:digest(bytes)};
      if(receipt.state==='terminal'){
        const output=readActionOutput(receiptFile,receipt,cfg,activityKey,row.action_name);
        if(output.registered_tool)row.kind=output.registered_tool.kind;
        row.exit_code=receipt.response.exit_code;
      }
      result.push(row);
    }
  }
  return result;
}
export function readOwnedToolOutput({binding,activityKey,cwd,identity,actionName,kind}) {
  const {profile,run}=readFactManifest({binding,activityKey,cwd});
  const control=profile.skill_runtime.control_dir;
  requireBinding(safeEntry(control) && /^[a-f0-9]{64}$/.test(identity?.action_id??'') &&
    identity.task_id===run.task_id && identity.run_id===run.run_id && identity.activity_key===activityKey &&
    /^[a-zA-Z0-9_-]{1,100}$/.test(actionName),'fact_receipt_scope');
  const action=path.join(cwd,control,run.run_id,'actions',identity.action_id);
  const cfg=JSON.parse(file(path.join(action,'host-tools-binding.json')));
  const root=readActionBinding(action,cwd,activityKey,run,cfg);
  const receiptFile=path.join(root,actionName+'.json'),raw=file(receiptFile),receipt=JSON.parse(raw);
  requireBinding(receipt.binding_sha256===digest(JSON.stringify(cfg)),'fact_receipt_binding');
  requireBinding(receipt.state==='terminal' && receipt.response?.exit_code===0,'fact_receipt_terminal');
  const output=readActionOutput(receiptFile,receipt,cfg,activityKey,actionName);
  requireBinding(output.registered_tool?.kind===kind && Object.hasOwn(output,'result'),'fact_receipt_kind');
  return {result:output.result,sha256:digest(raw)};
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

// The Actor may request only these parameterless facts. The dispatcher has
// already checked the Actor tool grant. The fact gateway checks the same
// activity's separate fact grant and frozen provider source.
const actorOperations=new Set(['run.identity','brain.task','run.progress','phone_lease','brain.device_lock']);

function centralOwnership(owner,taskId) {
  if(owner===null)return 'free';
  if(owner===taskId)return 'own';
  return typeof owner==='string'&&owner.length>0?'foreign':'unknown';
}

function ownLeaseFacts(facts,taskId) {
  const central=facts.central_owner;
  const local=facts.local_owner;
  const localRead=typeof facts.local==='string'?facts.local:'';
  const centralStatus=centralOwnership(central,taskId);
  const localOwnership=localRead==='lock=free'&&local===null?'free':
    typeof local==='string'&&local.length>0&&localRead.startsWith('lock=held owner='+local+' ')?
      local===facts.expected_local_owner?'own':'foreign':'unknown';
  const stale=/(?:^| )stale=(true|false)(?: |$)/.exec(localRead)?.[1];
  return {...pick(facts,['profile','serial','expected_local_owner','central_version','expires_at']),
    central_ownership:centralStatus,local_ownership:localOwnership,
    ...(centralStatus==='own'?{central_owner:central}:{}),
    ...(localOwnership==='own'?{local_owner:local}:{}),
    ...(stale===undefined?{}:{local_stale:stale==='true'})};
}

export async function invokeCapability({kind,args,binding,activityKey,identity,cwd}) {
  requireBinding(kind==='run_read_fact'&&Array.isArray(args)&&args.length===1&&actorOperations.has(args[0]),'actor_fact_args');
  const [operation]=args;
  // Keep the Checker CLI dependency graph acyclic while it loads this fact provider.
  const {readFact:readRegisteredFact}=await import('./facts.mjs');
  const result=await readRegisteredFact({cwd,request:{
    identity:{task_id:identity.task_id,run_id:identity.run_id,activity:activityKey},
    context:{registered_binding_sha256:binding.registered_binding_sha256},
    operation,args:{}
  }});
  if(result.status!=='available')return result;
  if(operation==='brain.device_lock'){
    const {locked_by,...lease}=result.facts;
    const ownership=centralOwnership(locked_by,binding.task_id);
    return {...result,facts:{...lease,central_ownership:ownership,
      ...(ownership==='own'||ownership==='free'?{locked_by}:{})}};
  }
  if(operation==='phone_lease')return {...result,facts:ownLeaseFacts(result.facts,binding.task_id)};
  if(operation==='run.identity')return {...result,facts:pick(result.facts,[
    'task_id','run_id','workflow','binding_key','deadline_ms','cleanup_deadline_ms'
  ])};
  return result;
}
