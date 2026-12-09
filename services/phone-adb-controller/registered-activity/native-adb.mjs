import path from 'node:path';
import {loadCapability} from './binding.mjs';
import {capturePhoneArtifact, digest, durableFile, name, need, privateDirectory, readLocalFile, recordPhoneEvent, runRoot, serializePhone} from '../registered-phone-evidence.mjs';
import {inspectLease, phoneHost, requirePhoneLease} from '../registered-phone-lease.mjs';
export const nativeAdbEntry='services/phone-adb-controller/registered-activity/native-adb.mjs';
export const nativeObservationKinds=['phone_tree','phone_screenshot'];
export const nativeControlKinds=[...nativeObservationKinds,'phone_tap','phone_swipe','phone_back'];


export async function bindActivityAdb({cwd, identity, context, access}, deps={
  loadCapability, readLocalFile, runRoot, inspectLease, renewLocalLease: binding => requirePhoneLease(binding,phoneHost(binding)), capturePhoneArtifact, durableFile, privateDirectory, recordPhoneEvent, serializePhone,
}) {
  need(['observe','control'].includes(access),'NATIVE_ADB_ACCESS');
  const request={cwd,identity,activityKey:identity.activity_key,context,role:'tools'};
  const kinds=access==='control'?nativeControlKinds:nativeObservationKinds;
  const resolved=await Promise.all(kinds.map(kind=>deps.loadCapability({...request,kind})));
  const paste=access==='control'?await deps.loadCapability({...request,kind:'phone_paste'}).catch(error=>{
    if(error.message==='registered_activity_capability_grant')return null;
    throw error;
  }):null;
  const {binding}=resolved[0];
  const c=binding.resource.context;
  need([...resolved,...(paste?[paste]:[])].every(({binding:other})=>binding.task_id===other.task_id&&binding.run_id===other.run_id
    &&c.serial===other.resource.context.serial&&c.adb_serial===other.resource.context.adb_serial),'NATIVE_ADB_SCOPE');
  const config=deps.readLocalFile(c.adb_host_config,65536);
  need(digest(config)===c.adb_host_config_sha256,'NATIVE_ADB_HOST_HASH');
  const definition=JSON.parse(config);
  const local=/^tcp:127\.0\.0\.1:([1-9]\d{0,4})$/.exec(definition.endpoint);
  need(c.transport==='local'&&definition.transport==='tcp'&&local&&Number(local[1])<=65535
    &&typeof c.adb_serial==='string'&&c.adb_serial.length>0,'NATIVE_ADB_ENDPOINT');
  const leasePath=path.join(deps.runRoot(binding),'lease.json');
  let nextRenewal=0;
  return {
    serial:c.adb_serial,
    port:Number(local[1]),
    withOperation:callback=>deps.serializePhone(binding,callback),
    ...(access==='control'?{allowPaste:Boolean(paste),recordControl(event){
      const [,operation,...args]=event.operation.split(' ');
      const isPaste=operation==='keyevent'&&['279','KEYCODE_PASTE'].includes(args[0]);
      const kind=isPaste?(paste&&'phone_paste'):{tap:'phone_tap',swipe:'phone_swipe',keyevent:'phone_back'}[operation];
      need(kind,'NATIVE_ADB_ACTION');
      const stage=event.state==='attempted'?'started':event.exit_code===0?'completed':'failed';
      deps.recordPhoneEvent({binding,activityKey:identity.activity_key,actionName:event.actionName,kind,args:operation==='keyevent'?[]:args,stage});
    }}:{}),
    async captureObservation({format,bytes,actionName}){
      need(format==='xml'||format==='png','NATIVE_ADB_CAPTURE');
      const root=deps.privateDirectory(path.join(deps.runRoot(binding),'native-observations'),true);
      const file=path.join(root,name(actionName)+'.'+format);
      deps.durableFile(file,bytes);
      const event={binding,activityKey:identity.activity_key,actionName,kind:format==='xml'?'phone_tree':'phone_screenshot',args:[]};
      deps.recordPhoneEvent({...event,stage:'started'});
      const artifact=deps.capturePhoneArtifact({...event,format,file,cwd});
      deps.recordPhoneEvent({...event,stage:'completed',artifact});
      return artifact;
    },
    async authorize(){
      const recorded=JSON.parse(deps.readLocalFile(leasePath,4096));
      if(recorded.task_id!==identity.task_id||recorded.run_id!==identity.run_id||recorded.serial!==c.serial
        ||!/^\d+$/.test(String(recorded.lease_version)))return false;
      const current=await deps.inspectLease(binding);
      if(current.central_owner!==identity.task_id||String(current.central_version)!==String(recorded.lease_version)
        ||!(Date.parse(current.expires_at)>Date.now()+1000)
        ||current.serial!==c.serial||current.expected_local_owner!=='registered-'+identity.run_id
        ||!current.local?.startsWith('lock=held owner='+current.expected_local_owner+' '))return false;
      if(Date.now()>=nextRenewal){
        await deps.renewLocalLease(binding);
        nextRenewal=Date.now()+300000;
      }
      return true;
    },
  };
}
