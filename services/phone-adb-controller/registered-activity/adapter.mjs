import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {freezeBinding,isRecord,requireBinding,safeEntry} from './binding.mjs';
import {readActivityOutput,requireActivityOutputUnchanged,verifiedDelivery} from './activity-output.mjs';

const controlKeys=['run_tag','line_key','action_id','execution_attempt','checker_feedback','recovery_mode'];
const keyPattern=/^[a-zA-Z0-9_-]{1,100}$/;
function list(value,pattern=keyPattern) {
  return Array.isArray(value) && value.every(key=>typeof key==='string' && pattern.test(key) &&
    !['constructor','prototype','__proto__'].includes(key)) && new Set(value).size===value.length;
}
function pick(source,keys) {
  return Object.fromEntries(keys.filter(key=>Object.hasOwn(source,key)).map(key=>[key,structuredClone(source[key])]));
}
function verifyRegistration(profile,run) {
  const registration=profile.registered_activity,config=profile.skill_runtime;
  requireBinding(isRecord(registration?.capabilities) && isRecord(config?.activities) &&
    Array.isArray(run.contract?.activities) && run.contract.activities.length>0,'registration');
  const bound=file=>safeEntry(file) && Object.hasOwn(profile.files,file) && /^[a-f0-9]{64}$/.test(profile.files[file]);
  requireBinding(bound(profile.adapter) && bound(config.tools) && bound(config.host_tools?.entry) &&
    list(config.host_tools.kinds),'tool_registration');
  for(const [kind,entry] of Object.entries(registration.capabilities)){
    requireBinding(list([kind],/^[a-zA-Z0-9_.-]{1,100}$/) && bound(entry) && entry.endsWith('.mjs'),'capability_source');
  }
  const specs=new Map(),groups=new Map();
  for(const activity of run.contract.activities) {
    const key=activity.key,spec=config.activities[key];
    requireBinding(list([key]) && !specs.has(key) && isRecord(spec) && activity.runtime?.executor_kind==='agent' &&
      activity.runtime.entry===profile.adapter,'agent_required');
    requireBinding(bound(spec.skill) && spec.skill.endsWith('/SKILL.md') && spec.checker?.mode==='agent' &&
      Array.isArray(spec.checker.evidence?.roots) && spec.checker.evidence.roots.length===1 &&
      spec.checker.evidence.roots[0]==='registered-evidence','skill_evidence');
    const provider=spec.checker.evidence.provider;
    requireBinding(!provider || bound(provider.entry),'fact_provider');
    const tools=spec.capability_kinds,facts=spec.evidence_kinds,context=spec.context_keys,handoffs=spec.handoff_keys??[];
    const required=activity.acceptance?.document?.required_host_tools??tools;
    requireBinding(list(tools) && list(required) && tools.length===required.length && required.every(kind=>tools.includes(kind)) &&
      tools.every(kind=>config.host_tools.kinds.includes(kind) && Object.hasOwn(registration.capabilities,kind)) &&
      list(facts,/^[a-zA-Z0-9_.-]{1,100}$/) && facts.every(kind=>Object.hasOwn(registration.capabilities,kind)),'capability_grant');
    requireBinding(list(context) && list(handoffs) && handoffs.every(name=>![...controlKeys,'business','binding_key','registered_binding_sha256'].includes(name)),
      'context_fields');
    const group=spec.session_group??key;
    requireBinding(typeof group==='string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(group),'session_group');
    const permissions=[tools,facts,context,handoffs].map(names=>[...names].sort());
    requireBinding(!groups.has(group) || isDeepStrictEqual(groups.get(group),permissions),'session_scope');
    groups.set(group,permissions);
    specs.set(key,{spec,group,activity});
  }
  requireBinding(specs.size===Object.keys(config.activities).length,'activity_set');
  return specs;
}
function evidenceRoot(cwd) {
  const root=path.join(cwd,'registered-evidence');
  try {fs.mkdirSync(root,{mode:0o700});} catch(error) {if(error.code!=='EEXIST')throw error;}
  const stat=fs.lstatSync(root);
  requireBinding(stat.isDirectory() && fs.realpathSync(root)===root && stat.uid===process.getuid() && !(stat.mode&0o077),'evidence_directory');
}

export async function createRuntime(options) {
  const {profile,run,verifySource,ledger}=options;
  requireBinding(typeof verifySource==='function','kernel_verifier');
  await verifySource();
  const specs=verifyRegistration(profile,run);
  const kernelPath=path.join(profile.runtimeRoot,'scripts/commander-workflow/skill-adapter.mjs');
  const kernel=await import(pathToFileURL(kernelPath));
  requireBinding(kernel.registeredActivityProtocol===1,'kernel_protocol_required');
  evidenceRoot(profile.cwd);
  const proof=freezeBinding({profile,run,environment:options.environment??process.env});
  const activities=new Map(), handoffs=new WeakMap();
  for(const [key,{activity,spec,group}] of specs) {
    const business=pick(run.input.business,spec.context_keys);
    const base={run_tag:run.run_id,binding_key:run.input.binding_key,business,...proof};
    const scopedInput=input=>({...pick(input,[...controlKeys,...(spec.handoff_keys??[])]),...base,
      ...(typeof input.action_id==='string' && keyPattern.test(input.action_id) && safeEntry(profile.skill_runtime.control_dir)?
        {host_receipt_dir:path.posix.join(profile.skill_runtime.control_dir,run.run_id,'actions',input.action_id,'host-tools')}:{})});
    const scopedConfig={...profile.skill_runtime,tool_isolation:'registered_only',
      activities:{[key]:{...spec,session_group:group}},host_tools:{...profile.skill_runtime.host_tools,kinds:[...spec.capability_kinds]}};
    const runtime=await kernel.createRuntime({profile:{...profile,skill_runtime:scopedConfig},
      run:{...run,input:base},verifySource,ledger});
    activities.set(key,{activity,scopedInput,runtime});
  }
  function forActivity(activity) {
    const target=activities.get(activity?.key);
    requireBinding(target,'unregistered');
    return target;
  }
  const delegate=method=>(activity,input,settings)=>{
    const target=forActivity(activity);
    return target.runtime[method](target.activity,target.scopedInput(input),settings);
  };
  async function projectOutput(target,input,settings,raw) {
    if(!verifiedDelivery(target.activity,raw))return raw;
    try {
      const {digest:canonicalDigest}=await import(pathToFileURL(path.join(profile.runtimeRoot,'src/orchestrator/commander-decision.js')));
      const {outputs,source}=readActivityOutput({profile,run,activity:target.activity,identity:settings.identity,
        input,result:raw,canonicalDigest});
      const result={...raw,outputs};
      handoffs.set(result,{raw,source,canonicalDigest,resultHash:canonicalDigest(result),
        activity:target.activity.key,action:settings.identity.action_id});
      return result;
    }catch(error) {
      error.executionStopped=raw.execution_stopped===true;
      if(raw.external_effect!==undefined)error.externalEffect=raw.external_effect;
      throw error;
    }
  }
  return {
    async executeActivity(activity,input,settings){
      const target=forActivity(activity), scoped=target.scopedInput(input);
      return await projectOutput(target,scoped,settings,await target.runtime.executeActivity(target.activity,scoped,settings));
    },
    async inspectActivity(activity,input,settings){
      const target=forActivity(activity), scoped=target.scopedInput(input);
      const observed=await target.runtime.inspectActivity(target.activity,scoped,settings);
      if(observed?.state!=='completed'||observed.execution_stopped!==true)return observed;
      return {...observed,result:await projectOutput(target,scoped,settings,observed.result)};
    },
    inspectActivityStop:delegate('inspectActivityStop'),
    async checkActivity(activity,result,settings){
      const target=forActivity(activity), input=target.scopedInput(settings.input);
      if(settings.phase!=='end')return await target.runtime.checkActivity(target.activity,result,{...settings,input});
      const handoff=handoffs.get(result);
      if(!handoff){
        requireBinding(!verifiedDelivery(target.activity,result),'handoff_result_unbound');
        return await target.runtime.checkActivity(target.activity,result,{...settings,input});
      }
      requireBinding(handoff.activity===target.activity.key&&handoff.action===input.action_id,'handoff_result_unbound');
      requireBinding(handoff.canonicalDigest(result)===handoff.resultHash,'handoff_result_drift');
      requireActivityOutputUnchanged(handoff.source);
      // The kernel admission requires the exact original result object and checks its digest.
      const checked=await target.runtime.checkActivity(target.activity,handoff.raw,{...settings,input});
      requireActivityOutputUnchanged(handoff.source);
      return checked;
    },
  };
}
