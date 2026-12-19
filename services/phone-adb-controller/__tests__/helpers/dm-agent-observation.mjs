import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {capturePhoneArtifact,recordPhoneEvent,runRoot} from '../../registered-phone-evidence.mjs';

export function dmAgentObserver(t,binding,order,cwd,controller,activityKey,format){
  binding.run_id=randomUUID();
  order.run_id=binding.run_id;
  t.after(()=>fs.rmSync(runRoot(binding),{recursive:true,force:true}));
  return async (scope=activityKey)=>{
    const actionName='agent-'+randomUUID(),kind=format==='png'?'phone_screenshot':'phone_tree';
    await controller([format==='png'?'snapshot-evidence':'ui-tree-once',actionName]);
    const event={binding,activityKey:scope,actionName,format,cwd};
    const artifact=capturePhoneArtifact({...event,file:path.join(cwd,actionName+'.'+format)});
    recordPhoneEvent({...event,kind,stage:'completed',args:[],artifact});
    return actionName;
  };
}

export const inputSteps=['input_focus','input_ime','input_enable','input_switch','input_ime','input_focus','input_insert','input_restore','input_ime'];

export function simulateOrderInput(argv,state,order,setDraft){
  const original='org.fixture.ime/.Original',managed='com.android.adbkeyboard/.AdbIME';
  switch(argv[0]){
    case 'input-editor-observe': return 'editor_sha256='+'a'.repeat(64);
    case 'input-ime-observe': return 'ime_current='+(state.ime??original);
    case 'input-ime-enable': return 'ime_enabled=yes';
    case 'input-ime-switch': state.ime=managed;return 'ime_switch=dispatched';
    case 'input-editor-insert':
      if(argv[1]!=='com.ss.android.ugc.aweme'||argv[2]!=='a'.repeat(64)||argv[3]!==order.message||state.ime!==managed)throw Error('unsafe insertion');
      setDraft();if(state.inputLost)throw Error('input acknowledgement lost');
      return 'input_insert=dispatched';
    case 'input-ime-restore':
      if(argv[1]!==original)throw Error('wrong original IME');
      state.ime=argv[1];return 'ime_restore=dispatched';
    default:return null;
  }
}
