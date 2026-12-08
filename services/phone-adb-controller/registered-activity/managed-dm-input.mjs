import {randomUUID} from 'node:crypto';
import {inputCommand,inputResult,planPhoneInput} from '../registered-phone-input.mjs';
import {readPhoneActivityHistory,recordPhoneEvent} from '../registered-phone-evidence.mjs';
import {need} from './managed-send-evidence.mjs';

const orderInputSteps=new Set(['input_focus','input_ime','input_enable','input_switch','input_insert','input_restore']);
export const dmInput=op=>orderInputSteps.has(op);

export async function editOrderDraft({request,op,order,state,controller,save,checkEmpty}){
  const {binding,activityKey,actionName}=request;
  need(state.editor_verified && !state.input_unknown,'EDITOR_OR_RECIPIENT_REQUIRED');
  const kind='phone_'+op,session=state.input_session;
  need(session || op==='input_focus','INPUT_SESSION_REQUIRED');
  const args=session?[session]:[];
  if(op==='input_insert')args.push(order.message);
  const prior=readPhoneActivityHistory({binding,activityKey});
  need(!prior.some(e=>e.action_name===actionName),'ACTION_REUSED');
  const plan=planPhoneInput({kind,args,actionName,binding,activityKey,prior});
  const packageName=binding.resource.context.android_package;
  need(packageName==='com.ss.android.ugc.aweme','ORDER_PACKAGE');
  const command=inputCommand({kind,args,evidenceId:'dm-'+randomUUID(),state:plan.state,packageName,
    approve:([value])=>need(value===order.message,'ORDER_MESSAGE')});
  if(op==='input_insert'||op==='input_focus')await checkEmpty();
  const working={baseline:state.baseline,baseline_picture:state.baseline_picture,editor_verified:true,input_session:plan.session};
  const event={binding,activityKey,actionName,kind,args:plan.eventArgs};
  save(working);
  recordPhoneEvent({...event,stage:'started'});
  const result=inputResult(kind,plan,await controller(command.argv));
  recordPhoneEvent({...event,stage:'completed',artifact:result});
  const alreadySelected=op==='input_ime' && plan.state?.switchIndex===-1 &&
    plan.state.original_ime==='com.android.adbkeyboard/.AdbIME' && result.ime_current===plan.state.original_ime &&
    plan.state.all.some(e=>e.kind==='phone_input_insert'&&e.stage==='started');
  if(result.input_state==='restored'||alreadySelected){
    const wrote=plan.state.completed.some(e=>e.kind==='phone_input_insert');
    const unknown=!wrote&&plan.state.all.some(e=>e.kind==='phone_input_insert'&&e.stage==='started');
    save({baseline:state.baseline,baseline_picture:state.baseline_picture,editor_verified:!wrote&&!unknown,
      input_unknown:unknown,draft:wrote});
    return {executed:op,...result,draft_ready:wrote};
  }
  return {executed:op,...result};
}
