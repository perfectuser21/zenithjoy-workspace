import {name,need,readPhoneActivityHistory} from './registered-phone-evidence.mjs';

const steps={
  phone_input_focus:{argv:'input-editor-observe',field:'editor_sha256',pattern:/^[a-f0-9]{64}$/},
  phone_input_ime:{argv:'input-ime-observe',field:'ime_current',pattern:/^[A-Za-z0-9_.]+\/[A-Za-z0-9_.$]+$/},
  phone_input_enable:{argv:'input-ime-enable',field:'ime_enabled',pattern:/^yes$/},
  phone_input_switch:{argv:'input-ime-switch',field:'ime_switch',pattern:/^dispatched$/},
  phone_input_insert:{argv:'input-editor-insert',field:'input_insert',pattern:/^dispatched$/},
  phone_input_restore:{argv:'input-ime-restore',field:'ime_restore',pattern:/^dispatched$/},
};
const keyboard='com.android.adbkeyboard/.AdbIME';
const focus='phone_input_focus', ime='phone_input_ime', enable='phone_input_enable',
  change='phone_input_switch', insert='phone_input_insert', restore='phone_input_restore';

export const isPhoneInput=kind=>Object.hasOwn(steps,kind);

export function inputCommand({kind,args,evidenceId,state,packageName,approve}){
  const {argv}=steps[kind];
  if(kind===focus){
    need(args.length<=1,'INPUT_ARGS');
    if(args.length)name(args[0]);
    return {argv:[argv,packageName,name(evidenceId)]};
  }
  need(args.length===(kind===insert?2:1)&&name(args[0]),'INPUT_ARGS');
  if(kind===insert){
    approve([args[1]]);
    need(steps[focus].pattern.test(state?.editor_sha256??''),'INPUT_FOCUS_UNCONFIRMED');
    return {argv:[argv,packageName,state.editor_sha256,args[1],name(evidenceId)]};
  }
  if(kind===restore){
    need(steps[ime].pattern.test(state?.original_ime??''),'INPUT_ORIGINAL_IME_UNCONFIRMED');
    return {argv:[argv,state.original_ime]};
  }
  return {argv:[argv]};
}

function sessions(binding,activityKey,history){
  const order=[...new Set([...(binding.kernel_run?.contract?.activities??[]).map(a=>a.key),activityKey])];
  const events=order.flatMap(key=>key===activityKey?history:readPhoneActivityHistory({binding,activityKey:key}));
  return events.filter(e=>e.kind===focus&&e.stage==='started'&&e.args[1]==='session_start').map(opener=>{
    const id=opener.action_name, source=opener.activity_key;
    const all=events.filter(e=>isPhoneInput(e.kind)&&e.args[0]===id);
    const completed=all.filter(e=>e.stage==='completed');
    const origin=completed.find(e=>e.kind===focus&&e.args[1]==='session_start'&&e.activity_key===source);
    const original=completed.find(e=>e.kind===ime&&e.activity_key===source);
    const switchIndex=all.findIndex(e=>e.kind===change&&e.stage==='started');
    const restoreIndex=all.findIndex(e=>e.kind===restore&&e.stage==='started');
    const observedRestored=restoreIndex>=0&&all.slice(restoreIndex+1).some(e=>e.kind===ime&&e.stage==='completed'
      &&e.artifact?.ime_current===original?.artifact?.ime_current);
    return {id,source,all,completed,editor_sha256:origin?.artifact?.editor_sha256,
      original_ime:original?.artifact?.ime_current,originalIndex:all.indexOf(original),switchIndex,restoreIndex,observedRestored};
  });
}
const unresolved=state=>state.switchIndex>=0&&!state.observedRestored;
const uncertainInsert=state=>state.all.some(event=>event.kind===insert&&event.stage==='started')
  &&!state.completed.some(event=>event.kind===insert);

export function openPhoneInputs({binding,activityKey,prior}){
  return sessions(binding,activityKey,prior).filter(unresolved);
}

export function planPhoneInput({kind,args,actionName,binding,activityKey,prior}){
  const all=sessions(binding,activityKey,prior);
  const finalize=binding.kernel_run?.contract?.activities.find(a=>a.key===activityKey)?.runtime?.phase==='finalize';
  if(kind===ime&&args.length===0){
    const active=all.filter(unresolved);
    need(finalize&&active.length<=1,'INPUT_CLEANUP_SCOPE');
    if(!active.length)return {query:{input_state:'none'}};
    const [state]=active;
    return {query:{input_session:state.id,input_state:state.restoreIndex>=0?'restore_attempted':'restore_required'}};
  }
  if(kind===focus&&args.length===0){
    need(!all.some(row=>row.source===activityKey&&uncertainInsert(row)),'INPUT_WRITE_ALREADY_ATTEMPTED');
    need(!finalize&&!all.some(row=>row.id===actionName||unresolved(row)),'INPUT_SESSION_ACTIVE');
    return {session:actionName,eventArgs:[actionName,'session_start']};
  }
  const session=name(args[0]),matching=all.filter(row=>row.id===session);
  need(matching.length===1,'INPUT_SESSION_SCOPE');
  const state=matching[0];
  const isCleanup=finalize&&state.source!==activityKey&&(kind===ime||kind===restore);
  need((!finalize&&state.source===activityKey)||(isCleanup&&unresolved(state)),'INPUT_SESSION_SCOPE');
  need(state.editor_sha256&&(!state.observedRestored||kind===ime),'INPUT_SESSION_CLOSED');
  const began=key=>state.all.some(e=>e.kind===key&&e.stage==='started');
  const finished=key=>state.completed.some(e=>e.kind===key);
  if(kind===enable)need(state.original_ime&&!began(enable)&&!began(change),'INPUT_ENABLE_ORDER');
  if(kind===change)need(state.original_ime&&finished(enable)&&!began(change)&&!all.some(row=>row!==state&&unresolved(row)),'INPUT_SWITCH_ORDER');
  if(kind===insert){
    const alreadySelected=state.switchIndex<0&&state.original_ime===keyboard;
    const observationStart=alreadySelected?state.originalIndex:state.switchIndex;
    const post=state.all.slice(observationStart+1).filter(e=>e.stage==='completed');
    const readyFocus=post.findLast(e=>e.kind===focus);
    const readyIme=post.findLast(e=>e.kind===ime);
    need((alreadySelected||finished(change))&&readyFocus?.artifact?.editor_sha256===state.editor_sha256&&readyIme?.artifact?.ime_current===keyboard,
      'INPUT_EDITOR_NOT_READY');
    need(!began(insert)&&!began(restore)&&!all.some(row=>row.source===activityKey&&uncertainInsert(row)),
      'INPUT_WRITE_ALREADY_ATTEMPTED');
  }
  if(kind===restore)need(unresolved(state)&&state.original_ime&&!began(restore),'INPUT_RESTORE_ORDER');
  return {session,state,isCleanup,eventArgs:[session]};
}

export function inputResult(kind,plan,output){
  const {field,pattern}=steps[kind], prefix=field+'=';
  need(output.startsWith(prefix)&&pattern.test(output.slice(prefix.length)),'INPUT_RECEIPT');
  const value=output.slice(prefix.length),result={input_session:plan.session,[field]:value};
  if(kind===ime&&plan.state?.restoreIndex>=0)
    result.input_state=value===plan.state.original_ime?'restored':'restore_attempted';
  return result;
}
