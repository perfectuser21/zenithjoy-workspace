import path from 'node:path';
import {loadCapability} from './binding.mjs';
import {digest, need, readLocalFile, runRoot} from '../registered-phone-evidence.mjs';
import {inspectLease} from '../registered-phone-lease.mjs';

export async function bindActivityAdb({cwd, identity, context, access}, deps={
  loadCapability, readLocalFile, runRoot, inspectLease,
}) {
  need(access==='observe','NATIVE_ADB_ACCESS');
  const request={cwd,identity,activityKey:identity.activity_key,context,role:'tools'};
  const [{binding}, {binding:imageBinding}]=await Promise.all(
    ['phone_tree','phone_screenshot'].map(kind=>deps.loadCapability({...request,kind})));
  const c=binding.resource.context;
  need(binding.task_id===imageBinding.task_id&&binding.run_id===imageBinding.run_id
    &&c.serial===imageBinding.resource.context.serial
    &&c.adb_serial===imageBinding.resource.context.adb_serial,'NATIVE_ADB_SCOPE');
  const config=deps.readLocalFile(c.adb_host_config,65536);
  need(digest(config)===c.adb_host_config_sha256,'NATIVE_ADB_HOST_HASH');
  const definition=JSON.parse(config);
  const local=/^tcp:127\.0\.0\.1:([1-9]\d{0,4})$/.exec(definition.endpoint);
  need(c.transport==='local'&&definition.transport==='tcp'&&local&&Number(local[1])<=65535
    &&typeof c.adb_serial==='string'&&c.adb_serial.length>0,'NATIVE_ADB_ENDPOINT');
  const leasePath=path.join(deps.runRoot(binding),'lease.json');
  return {
    serial:c.adb_serial,
    port:Number(local[1]),
    async authorize(){
      const recorded=JSON.parse(deps.readLocalFile(leasePath,4096));
      if(recorded.task_id!==identity.task_id||recorded.run_id!==identity.run_id||recorded.serial!==c.serial
        ||!/^\d+$/.test(String(recorded.lease_version)))return false;
      const current=await deps.inspectLease(binding);
      return current.central_owner===identity.task_id&&String(current.central_version)===String(recorded.lease_version)
        &&Date.parse(current.expires_at)>Date.now()+1000
        &&current.serial===c.serial&&current.expected_local_owner==='registered-'+identity.run_id
        &&current.local_owner===current.expected_local_owner;
    },
  };
}
