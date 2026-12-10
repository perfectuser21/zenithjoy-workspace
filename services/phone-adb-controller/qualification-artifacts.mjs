// Host-only, read-only verification of frozen qualification originals.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawn,spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const digest=b=>crypto.createHash('sha256').update(b).digest('hex');
const fail=code=>{throw Error(code);};
function pinned(file,expected){
 if(typeof file!=='string'||!path.isAbsolute(file)||fs.lstatSync(file).isSymbolicLink()||!fs.statSync(file).isFile()||!/^[a-f0-9]{64}$/.test(expected||''))fail('QUALIFICATION_SOURCE_UNBOUND');
 const bytes=fs.readFileSync(file);if(digest(bytes)!==expected)fail('QUALIFICATION_SOURCE_CHANGED');return bytes;
}
// 只读取已在受管主机策略固定的服务和 locator；getprop 不产生设备写入。
function readPhysicalSerial(context,locator) {
 const policy=JSON.parse(pinned(context.adb_host_config,context.adb_host_config_sha256));
 if(policy.schema_version!==2 || !/^tcp:127\.0\.0\.1:[1-9]\d{0,4}$/.test(policy.endpoint) ||
   !path.isAbsolute(policy.adb_realpath??'') || fs.realpathSync(policy.adb_realpath)!==policy.adb_realpath)fail('QUALIFICATION_ADB_HOST_UNVERIFIED');
 pinned(policy.adb_realpath,policy.adb_sha256);
 const port=policy.endpoint.split(':').at(-1);
 const response=spawnSync(policy.adb_realpath,['-H','127.0.0.1','-P',port,'-s',locator,'shell','getprop','ro.serialno'],
   {encoding:'utf8',timeout:6000,maxBuffer:4096,env:{PATH:'/usr/bin:/bin',HOME:process.env.HOME,ADB_SERVER_SOCKET:policy.endpoint}});
 if(response.status!==0 || response.stderr || !/^[A-Za-z0-9_.-]+\r?\n?$/.test(response.stdout))fail('QUALIFICATION_ADB_PHYSICAL_READBACK');
 return response.stdout.trim();
}
export function verifyQualificationDeviceBinding({context:c,spec,videoId,originRun,platformAccounts},env,readHardware=readPhysicalSerial){
 if(spec.video_id!==videoId||spec.expected_run!==originRun)fail('QUALIFICATION_ARTIFACT_SCOPE_MISMATCH');
 if(!env||env.ZJ_ADB_HOST_CONFIG!==c.adb_host_config||env.DOUYIN_PHONE_REGISTRY!==c.phone_registry)fail('QUALIFICATION_TRANSPORT_ENV_UNBOUND');
 for(const key of ['adb_host_config','phone_registry'])pinned(c[key],c[key+'_sha256']);
 const root=fs.realpathSync(c.runtime_root);
 if(spec.capture_schema!=='native-scrcpy/v1'){
  pinned(c.phone_controller,c.phone_controller_sha256);
  if(!fs.realpathSync(c.phone_controller).startsWith(root+path.sep))fail('QUALIFICATION_CONTROLLER_SCOPE');
 }
 const policy=JSON.parse(fs.readFileSync(c.adb_host_config));if(c.transport!=='local'||c.host!=='mmv'||policy.host_id!==c.host||![1,2].includes(policy.schema_version)||!/^tcp:127\.0\.0\.1:\d{1,5}$/.test(policy.endpoint||''))fail('QUALIFICATION_HOST_POLICY');
 const lines=fs.readFileSync(c.phone_registry,'utf8').split(/\r?\n/).filter(x=>x&&!x.startsWith('#')),header=lines.shift()?.split('\t');
 if(!header||!['profile','serial','enabled'].every(x=>header.includes(x)))fail('QUALIFICATION_REGISTRY_SCHEMA');
 const rows=lines.map(x=>Object.fromEntries(x.split('\t').map((v,i)=>[header[i],v]))).filter(x=>x.profile===c.profile);
 if(rows.length!==1 || rows[0].enabled!=='true' || spec.serial!==c.adb_serial ||
    ![c.serial,c.adb_serial].includes(rows[0].serial))fail('QUALIFICATION_ADB_BINDING_MISMATCH');
 const accounts=platformAccounts?.filter(x=>x.profile===c.profile);
 if(accounts?.length!==1||accounts[0].enabled!==true||accounts[0].verification_status!=='verified'||accounts[0].device_serial!==c.serial||accounts[0].douyin_id!==c.account)fail('QUALIFICATION_PHYSICAL_BINDING_MISMATCH');
 if((spec.capture_schema==='native-scrcpy/v1' || (rows[0].serial===c.serial && c.serial!==c.adb_serial)) && readHardware(c,c.adb_serial)!==c.serial)fail('QUALIFICATION_ADB_PHYSICAL_READBACK');
 const relative='runtime/runtime-policy-sdk33.json',runtime=JSON.parse(pinned(path.join(root,relative),c.verification?.runtime_sha256?.[relative]));
 if(runtime.schema!=='scrcpy-sdk33-pinned-v1'||runtime.version!=='3.3.4'||spec.client_sha256!==runtime.client_sha256||spec.server_sha256!==runtime.server_sha256)fail('QUALIFICATION_RUNTIME_BINDING_MISMATCH');
 return {physical_serial:c.serial,adb_serial:c.adb_serial,profile:c.profile,policy_sha256:c.adb_host_config_sha256,registry_sha256:c.phone_registry_sha256};
}
export async function verifyQualificationArtifacts(input,{env,pythonBin='/usr/bin/python3'}={}){
 const device_binding=verifyQualificationDeviceBinding(input,env),program=fileURLToPath(new URL('./qualification-artifacts.py',import.meta.url));
 pinned(program,input.context.verification.qualification_sha256?.['qualification-artifacts.py']);
 pinned(fileURLToPath(import.meta.url),input.context.verification.qualification_sha256?.['qualification-artifacts.mjs']);
 const checker=input.context.verification.artifact_checker;
 if(!Array.isArray(checker?.command)||checker.command.length!==2||typeof pythonBin!=='string'||!path.isAbsolute(pythonBin)||pythonBin!==checker.command[0])fail('QUALIFICATION_PYTHON_UNBOUND');
 pinned(pythonBin,checker.sha256?.[pythonBin]);
 const result=await new Promise((resolve,reject)=>{
  const child=spawn(pythonBin,[program],{env,stdio:['pipe','pipe','pipe']});let output='',done=false;
  const finish=(error,value)=>{if(done)return;done=true;clearTimeout(timer);error?reject(error):resolve(value);};
  const timer=setTimeout(()=>{child.kill('SIGKILL');finish(Error('QUALIFICATION_CHECK_TIMEOUT'));},20000);
  child.stdout.on('data',b=>{output+=b;if(output.length>1024*1024){child.kill('SIGKILL');finish(Error('QUALIFICATION_CHECK_OUTPUT_LIMIT'));}});
  child.stderr.on('data',()=>{});child.stdin.on('error',()=>{});child.once('error',()=>finish(Error('QUALIFICATION_CHECK_UNAVAILABLE')));
  child.once('close',code=>{if(code!==0)return finish(Error('QUALIFICATION_CHECK_FAILED'));try{finish(null,JSON.parse(output));}catch{finish(Error('QUALIFICATION_CHECK_INVALID'));}});
  child.stdin.end(JSON.stringify({kind:'recording',spec:input.spec}));
 });
 return {...result,device_binding};
}


export function verifiedRecoveryCollectionIndex(c,videoId){
 pinned(fileURLToPath(import.meta.url),c.verification?.qualification_sha256?.['qualification-artifacts.mjs']);
 const r=c.recovery,current=c.tasks?.['102'],producer=r?.producer;
 if(r?.mode!=='qualification-readonly-v1'||c.assigned_workflow!=='102'||!current||!producer)fail('QUALIFICATION_RECOVERY_MODE_REQUIRED');
 const original=JSON.parse(pinned(r.producer_manifest?.path,r.producer_manifest?.sha256)),bound=original.identity;
 if(original.schema!=='activity-evidence/v1'||bound?.workflow!=='102'
    ||producer.run_tag!==current.run_tag
    ||['task_id','run_id','run_tag'].some(k=>typeof producer[k]!=='string'||!producer[k]||bound[k]!==producer[k]||typeof current[k]!=='string'||!current[k])
    ||['task_id','run_id'].some(k=>producer[k]===current[k]))fail('QUALIFICATION_RECOVERY_PRODUCER_MISMATCH');
 const slot=r.collection;
 if(slot?.video_id!==videoId||!c.verification?.['102']?.video_ids?.includes(videoId)
    ||!Number.isSafeInteger(slot?.person_index)||slot.person_index<1)fail('QUALIFICATION_RECOVERY_COLLECTION_SCOPE');
 return slot.person_index;
}
