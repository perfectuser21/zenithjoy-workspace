import test from 'node:test';
import assert from 'node:assert/strict';
const load=()=>import('../device-epoch-fence-review.mjs');
const original='0874e3fc-b7c2-46a6-b97e-cdc1264a693c',maintenance='1b0c2057-e381-4c65-bce5-bc93774fcf04',run='867d15ae-69d7-455b-b8db-4f0299bce291',serial='47.100.213.173:10001';
function facts(){return {maintenance:{id:maintenance,status:'in_progress',claimed_by:'reviewer',claimed_at:'2026-11-08T21:02:15.830Z',payload:{headed_manual:true,serial,source_task_id:original,source_run_id:run}},original:{id:original,status:'blocked'},state:{identity:{task_id:original,run_id:run,profile_sha256:'a'.repeat(64)},status:'unknown'},central:{device_name:serial,locked_by:maintenance,locked_at:'2026-11-08T21:03:32.051Z',expires_at:new Date(Date.now()+60000).toISOString()},execution:{execution_stopped:false,external_effect:'unknown'},quarantine:{verified:true,device:{verified:true}},local:{owner:'old-owner\n',standalone_review_required:'old-owner\n',pid:'5588\n',acquired_at:'1794170620\n'},config:{env:{WFR_TAG:'old-owner',SERIAL:serial,ADB_SERVER_SOCKET:'tcp:127.0.0.1:5041',DOUYIN_ADB_PORT:'5041'},resources:{serial},company:{version:26}}};}
test('中央当前维护owner而非已回收原owner是唯一计划授权',async()=>{const {validateReviewFacts}=await load();const v=facts(),r=validateReviewFacts(v);assert.equal(r.original_execution_stopped,false);assert.equal(r.resource_authority,'not_attested');assert.equal(r.scope.maintenance_task_id,maintenance);assert.equal(r.scope.endpoint,'tcp:127.0.0.1:5041');for(const owner of [null,original,'another']){const x=structuredClone(v);x.central.locked_by=owner;assert.throws(()=>validateReviewFacts(x),/CENTRAL_RESERVATION/);}});
test('隔离原件/claim/租约/真实Task绑定缺一不准入',async()=>{const {validateReviewFacts}=await load();for(const mutate of [x=>x.maintenance.status='completed',x=>x.maintenance.claimed_by='',x=>x.central.expires_at='2000-01-01',x=>x.execution.execution_stopped=true,x=>x.local.standalone_review_required='different\n',x=>x.state.identity.run_id='another',x=>x.config.env.ADB_SERVER_SOCKET='tcp:127.0.0.1:5042']){const x=facts();mutate(x);assert.throws(()=>validateReviewFacts(x));}});
test('startup receipt 仅启空服务，fresh读回不一致/到期一律拒绝',async()=>{
 const {verifyStartupReceipt}=await load(),review={scope:{maintenance_task_id:maintenance,serial,endpoint:'tcp:127.0.0.1:5041',old_daemon:{pid:91186,start_identity:'fixed-start',policy_sha256:'e'.repeat(64)}},central_readback:{locked_by:maintenance},original_execution_stopped:false},daemon={pid:91186,start_identity:'fixed-start',uid:501,endpoint:'tcp:127.0.0.1:5041',executable:'/adb',policy_path:'/legacy.json',executable_sha256:'e'.repeat(64)},source={commit:'a'.repeat(40),files:{review:'b'.repeat(64)}};
 const approvedScope={serial,old_endpoint:'tcp:127.0.0.1:5041',old_daemon_pid:91186,old_daemon_start_identity:'fixed-start',old_policy_sha256:'e'.repeat(64),new_instance_id:'mmv-cloud-epoch2',new_endpoint:'tcp:127.0.0.1:5042',new_policy_path:'/private/new-policy.json',new_policy_sha256:'d'.repeat(64),source_commit:source.commit};const {FENCE_ACTIONS}=await import('../device-epoch-fence-controller.mjs');review.network_approval={protocol:'device-epoch-fence-approval/v1',plan_sha256:'f'.repeat(64),approved_scope:approvedScope,actions:FENCE_ACTIONS,approved_by:'operator',approval_ref:'explicit',approved_at:new Date().toISOString()};
 const legacyPolicy={endpoint:'tcp:127.0.0.1:5041',adb_realpath:'/adb',adb_sha256:'e'.repeat(64)};
 const receipt={operation_plan_sha256:'f'.repeat(64),protocol:'device-epoch-fence-startup/v1',action:'start_private_server',issued_at:new Date().toISOString(),expires_at:new Date(Date.now()+60000).toISOString(),task_id:maintenance,state_file:'/private/state.json',instance_id:'mmv-cloud-epoch2',endpoint:'tcp:127.0.0.1:5042',registry_sha256:'c'.repeat(64),policy_sha256:'d'.repeat(64),source_authority:source,review,old_daemon:daemon};let inspected=0;
 const o={receiptPath:'/private/receipt.json',instanceId:'mmv-cloud-epoch2',registrySha256:receipt.registry_sha256,sourceCommit:source.commit,policySha256:receipt.policy_sha256,load:()=>structuredClone(receipt),inspect:async()=>{inspected++;return structuredClone(review);},daemon:()=>structuredClone(daemon),source:()=>structuredClone(source),instance:()=>({instance_id:'mmv-cloud-epoch2',policy_path:'/private/new-policy.json',endpoint:'tcp:127.0.0.1:5042',registry_sha256:receipt.registry_sha256,policy_sha256:receipt.policy_sha256,partner:{policy_path:'/legacy.json',policy:legacyPolicy,actual_policy:structuredClone(legacyPolicy)}})};
 const missing=structuredClone(receipt);delete missing.review.network_approval;await assert.rejects(verifyStartupReceipt({...o,load:()=>missing,inspect:async()=>missing.review}),/STARTUP_EXPLICIT_APPROVAL/);
 const r=await verifyStartupReceipt(o);assert.equal(r.authorized,true);assert.equal(r.action,'start_private_server');assert.equal(inspected,1);
 for(const change of [x=>x.action='connect',x=>x.expires_at='2000-01-01',x=>x.review.original_execution_stopped=true,x=>x.old_daemon.pid++,x=>x.review.central_readback.locked_by=original,x=>x.policy_sha256='0'.repeat(64)]){const b=structuredClone(receipt);change(b);await assert.rejects(verifyStartupReceipt({...o,load:()=>b}));}
 await assert.rejects(verifyStartupReceipt({...o,inspect:async()=>({...review,central_readback:{locked_by:null}})}),/STARTUP_REVIEW_DRIFT/);
 for(const mutate of [x=>x.partner.policy.endpoint='tcp:127.0.0.1:5037',x=>x.partner.policy.adb_sha256='f'.repeat(64),x=>x.partner.policy_path='/different',x=>x.partner.actual_policy.transport='usb']){const fixed=o.instance();mutate(fixed);await assert.rejects(verifyStartupReceipt({...o,instance:()=>fixed}),/STARTUP_COEXISTENCE/);}
});
test('正式run snapshot允许原生身份/文件投影但不允许修改合同或源',async()=>{
 const {validateFrozenProjection}=await load();const h='a'.repeat(64),id={mode:'formal',run_id:run,task_id:original,machine_id:'us-mac-m4',profile_sha256:'',run_binding:{run_binding_id:'b9c2b3c3-cad2-4af6-b84a-0a5536ff40b1',workflow_id:'b1000000-0000-4000-8000-000000000101',workflow_definition_version_id:'cd2882a0-ed88-44ba-9913-ba30a9be10df',attempt_key:original+':1',activities:{preflight:{reference_id:original,activity_id:maintenance,activity_definition_version_id:run}}},input:{sources:['AI办公'],run_tag:'tag',limit:1}};
 const template={release:{id:run},workflow_version:{id:id.run_binding.workflow_definition_version_id},activities:[],deployment:{source_commit:'a'.repeat(40)},files:{old:h},snapshot_sha256:h,discovery_phone_scope:{serial,profile:'cloud-phone-test'}},profile={files:{'step.json':h,'code.mjs':h},domain_adapter:{budget:{max_duration_s:2700,cleanup_grace_s:120},config:{workflow_key:'douyin_video_discovery',env:{P:'cloud-phone-test',SERIAL:serial,WFR_TAG:'tag'},step_spec:'step.json',snapshot:template,company:{version:26}}}};
 const {digest}=await import('../runtime-definition.mjs');id.profile_sha256=digest(profile);const state={identity:id,machine_id:id.machine_id,profile,domain_started_at_ms:100000},f=structuredClone(template);delete f.snapshot_sha256;f.files={'runtime/step.json':h,'runtime/code.mjs':h,'step-dod.json':h,'sources.txt':digest('AI办公\n')};f.execution_mode='code';f.public_domain={protocol:'workflow-domain/v1',run_id:run,task_id:original,machine_id:id.machine_id,profile_sha256:id.profile_sha256,run_binding:id.run_binding,deadline_ms:2800000,cleanup_deadline_ms:2920000,company:{version:26}};f.run_identity={capability:'douyin_video_discovery',tag:'tag',profile:'cloud-phone-test',serial,run_id:run};Object.assign(f.discovery_phone_scope,{task_id:original,run_id:run,attempt:'a1',source_commit:'a'.repeat(40)});f.snapshot_sha256=digest(f);
 assert.doesNotThrow(()=>validateFrozenProjection({state,frozen:f}));for(const mutate of [x=>x.release.id=original,x=>x.files['code.mjs']=h,x=>x.public_domain.task_id=maintenance,x=>x.discovery_phone_scope.serial='other',x=>x.public_domain.deadline_ms++]){const b=structuredClone(f);mutate(b);assert.throws(()=>validateFrozenProjection({state,frozen:b}));}
});

test('已完成独立清场的设备可单独启空服务，仍要求本次审批与维护锁',async t=>{
 const {verifyStartupReceipt,planCleanStartupReceipt}=await load();
 const source={commit:'a'.repeat(40),files:{review:'b'.repeat(64)}};
 const instanceId='mmv-yuesheng-direct',endpoint='tcp:127.0.0.1:5045';
 const registrySha256='c'.repeat(64),policySha256='d'.repeat(64),leaseVersion='21';
 const approvalRef='f80bca77-53f6-4bd6-88ec-4675eaf0255d';
 const reviewedAction='76bdc92e-46a2-4ac1-b6f7-b6a000c93f8e';
 const hardware='fixture-phone-serial';
 const scope={task_id:maintenance,original_task_id:original,original_run_id:run,serial:hardware,adb_serial:serial,
  instance_id:instanceId,endpoint,source_commit:source.commit,registry_sha256:registrySha256,policy_sha256:policySha256,
  review_event_id:'62162',decision_id:approvalRef,pending_action_id:reviewedAction};
 const now=Date.now();
 const receipt={protocol:'device-epoch-clean-startup/v1',action:'start_private_server',scope,source_authority:source,
  issued_at:new Date(now).toISOString(),expires_at:new Date(now+60000).toISOString(),lease_version:leaseVersion};
 const cleanup={protocol:'native-agent-resource-settlement/v1',basis:'operator-cleanup-review',task_id:original,run_id:run,
  review_event_id:'62162',pending_action_id:reviewedAction,devices:[{device_name:hardware,acquisition_version:'20'}],
  host:{machine_id:'us-mac-m4'},review:{actor:'authenticated-operator',cleanup_confirmed:true,effects_reviewed:true}};
 const readings={
  ['/api/brain/tasks/'+maintenance]:{id:maintenance,status:'in_progress',claimed_by:'approved-operator',claimed_at:receipt.issued_at,
   payload:{decision_id:approvalRef},result:{clean_adb_startup_approval:{protocol:'device-epoch-clean-startup-approval/v1',scope}}},
  ['/api/brain/tasks/'+original]:{id:original,status:'completed_no_pr',result:{native_agent_resource_review:cleanup}},
  ['/api/brain/pending-actions/'+reviewedAction]:{id:reviewedAction,status:'approved',action_type:'owner_decision',params:{task_id:original},execution_result:cleanup},
  '/api/brain/device-locks':{success:true,locks:[{device_name:hardware,locked_by:maintenance,lease_version:leaseVersion,expired:false,
   expires_at:new Date(now+90000).toISOString()}]},
 };
 const fixed={instance_id:instanceId,endpoint,registry_sha256:registrySha256,policy_sha256:policySha256};
 const options={receiptPath:'/private/clean-startup.json',instanceId,sourceCommit:source.commit,registrySha256,policySha256,
  load:()=>structuredClone(receipt),source:()=>structuredClone(source),instance:()=>structuredClone(fixed),
  read:async path=>structuredClone(readings[path])};
 const result=await verifyStartupReceipt(options);
 assert.deepEqual(result,{protocol:'device-epoch-fence-startup-verification/v1',authorized:true,action:'start_private_server',...fixed,source_commit:source.commit});
 const existing_adb_auth={key_path:'/fixture/.credentials/aliyun-adb-reverse-20261113/adbkey',key_sha256:'f'.repeat(64)};
 const authenticated={...scope,existing_adb_auth};
 const authorizedOptions={...options,load:()=>({...receipt,scope:authenticated}),
  read:async key=>{const value=await options.read(key);if(key==='/api/brain/tasks/'+maintenance)value.result.clean_adb_startup_approval.scope=authenticated;return value;},
  readExistingKey:key=>{assert.equal(key,existing_adb_auth.key_path);return existing_adb_auth.key_sha256;}};
 assert.deepEqual(await verifyStartupReceipt(authorizedOptions),{...result,existing_adb_auth});
 await assert.rejects(verifyStartupReceipt({...authorizedOptions,readExistingKey:()=> '1'.repeat(64)}),/CLEAN_STARTUP_KEY/);

 await assert.rejects(verifyStartupReceipt({...options,load:()=>({...receipt,scope:{...scope,adb_serial:hardware}})}),/CLEAN_STARTUP_RECEIPT/);
 await assert.rejects(verifyStartupReceipt({...options,load:()=>({...receipt,scope:{...scope,adb_serial:'192.0.2.15:5555'}})}),/CLEAN_STARTUP_APPROVAL/);
 const fs=await import('node:fs'),os=await import('node:os'),path=await import('node:path');
 const directory=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'clean-adb-startup-'));
 t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
 const output=path.join(directory,'receipt.json');
 const issuance={taskId:maintenance,receiptPath:output,read:options.read,instance:options.instance,source:options.source};
 await assert.rejects(planCleanStartupReceipt({...issuance,read:async key=>{
  const value=await options.read(key);if(key==='/api/brain/device-locks')value.locks[0].locked_by=null;return value;
 }}),/CLEAN_STARTUP_LEASE/);
 assert.equal(fs.existsSync(output),false);
 const issued=await planCleanStartupReceipt(issuance);
 assert.equal(fs.statSync(output).mode&0o777,0o600);
 assert.deepEqual(JSON.parse(fs.readFileSync(output,'utf8')),issued);
 const {load:_load,...savedOptions}=options;
 assert.deepEqual(await verifyStartupReceipt({...savedOptions,receiptPath:output}),result);
 await assert.rejects(planCleanStartupReceipt(issuance),{code:'EEXIST'});
 for(const [path,mutate] of [
  ['/api/brain/tasks/'+maintenance,v=>delete v.result.clean_adb_startup_approval],
  ['/api/brain/tasks/'+original,v=>v.result.native_agent_resource_review.review.effects_reviewed=false],
  ['/api/brain/pending-actions/'+reviewedAction,v=>v.status='pending_approval'],
  ['/api/brain/device-locks',v=>v.locks[0].lease_version='22'],
 ]){
  await assert.rejects(verifyStartupReceipt({...options,read:async key=>{
   const value=await options.read(key);if(key===path)mutate(value);return value;
  }}),/CLEAN_STARTUP_/);
 }
});
test('正式flat部署manifest完整闭包可校验；缺依赖/脏字节/错误来源不回退git',async()=>{
 const {reviewSource}=await load(),fs=await import('node:fs'),os=await import('node:os'),path=await import('node:path'),crypto=await import('node:crypto');const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'epoch-flat-')),hash=x=>crypto.createHash('sha256').update(x).digest('hex'),a='import "./dep.mjs";\n',b='export const fixed=1;\n';
 try{fs.writeFileSync(path.join(root,'device-epoch-fence-review.mjs'),a);fs.writeFileSync(path.join(root,'dep.mjs'),b);const manifest={source_repo:'perfectuser21/zenithjoy-workspace',source_commit:'a'.repeat(40),target:'mmv',files:[['device-epoch-fence-review.mjs',a],['dep.mjs',b]].map(([n,bytes])=>({path:'services/phone-adb-controller/'+n,deployed_path:n,content_sha256:hash(bytes)}))};const write=()=>fs.writeFileSync(path.join(root,'deployment-manifest.json'),JSON.stringify(manifest));write();const options={runtimeRoot:root,repositoryRoot:'/no-git'};assert.equal(Object.keys(reviewSource(options).files).length,2);
 const dep=manifest.files.at(-1);
 const archived={...dep,deployed_path:'_foundation_sources/'+manifest.source_commit+'/'+dep.path};
 manifest.files.push(archived);
 write();
 assert.equal(reviewSource(options).files[dep.path],dep.content_sha256);
 manifest.files.push({...dep});
 write();
 assert.throws(()=>reviewSource(options),/REVIEW_SOURCE_BYTES/);
 manifest.files.pop();
 manifest.files.pop();
 write();
 fs.writeFileSync(path.join(root,'dep.mjs'),b+'//drift');assert.throws(()=>reviewSource(options),/REVIEW_SOURCE_BYTES/);fs.writeFileSync(path.join(root,'dep.mjs'),b);manifest.files.pop();write();assert.throws(()=>reviewSource(options),/REVIEW_SOURCE_BYTES/);manifest.source_repo='wrong';write();assert.throws(()=>reviewSource(options),/REVIEW_DEPLOYMENT_SOURCE/);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('post-CAS仅接受真正本进程release cap的精确free版本，不伪原owner',async()=>{
 const {validateReviewFacts}=await load(),{releaseCentralLease}=await import('../device-epoch-fence-central.mjs'),f=facts();f.central.lease_version='77';const scope={maintenance_task_id:maintenance,serial,claim:{claimed_by:f.maintenance.claimed_by,claimed_at:f.maintenance.claimed_at}},free={device_name:serial,locked_by:null,locked_at:null,expires_at:null,expired:false,lease_version:'78'};let sent=false;
 const r=await releaseCentralLease({scope,lease:f.central,read:async path=>path.includes('/tasks/')?{task:f.maintenance}:{success:true,locks:[sent?free:f.central]},post:async()=>{sent=true;return {status:200,body:{success:true,released:free}};}});f.central=free;assert.doesNotThrow(()=>validateReviewFacts(f,r.receipt));assert.throws(()=>validateReviewFacts(f,JSON.parse(JSON.stringify(r.receipt))),/CENTRAL_RECEIPT/);f.central={...free,lease_version:'79'};assert.throws(()=>validateReviewFacts(f,r.receipt),/CENTRAL_POST_RELEASE/);
});

test('startup-plan发行入口真实写盘完整600凭据，既有输出不覆盖',async()=>{
 const {planStartupReceipt}=await load(),fs=await import('node:fs'),path=await import('node:path'),os=await import('node:os'),{digest,FENCE_ACTIONS,approvalScopeFor}=await import('../device-epoch-fence-reference.mjs'),d=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'startup-issuance-'));
 try{const policyPath=path.join(d,'policy.json'),registryPath=path.join(d,'registry.json'),receiptPath=path.join(d,'receipt.json'),policy={schema_version:2,endpoint:'tcp:127.0.0.1:5042'},instanceId='mmv-cloud-epoch2';fs.writeFileSync(policyPath,JSON.stringify(policy),{mode:0o600});fs.writeFileSync(registryPath,JSON.stringify({instances:[{instance_id:instanceId,kind:'managed',policy_path:policyPath}]}),{mode:0o600});const fixed={instance_id:instanceId,policy_path:policyPath,endpoint:policy.endpoint,policy_sha256:digest(fs.readFileSync(policyPath))},review={scope:{serial,endpoint:'tcp:127.0.0.1:5041',old_daemon:{pid:91186,start_identity:'fixture-start',policy_sha256:'e'.repeat(64)},review_source:{commit:'a'.repeat(40)}},central_readback:{expires_at:new Date(Date.now()+90000).toISOString()},original_execution_stopped:false};review.network_approval={protocol:'device-epoch-fence-approval/v1',plan_sha256:'f'.repeat(64),approved_by:'fixture-reviewer',approval_ref:'private-fixture',approved_at:new Date().toISOString(),actions:FENCE_ACTIONS,approved_scope:approvalScopeFor({scope:review.scope,instance:fixed,sourceCommit:review.scope.review_source.commit})};const options={taskId:maintenance,stateFile:path.join(d,'state.json'),instanceId,directory:receiptPath,registryPath,inspect:async()=>structuredClone(review),instance:()=>structuredClone(fixed)};
 const issued=await planStartupReceipt(options);assert.deepEqual(JSON.parse(fs.readFileSync(receiptPath,'utf8')),issued);assert.equal(fs.statSync(receiptPath).mode&0o777,0o600);assert.equal(issued.original_execution_stopped,undefined);assert.equal(issued.review.original_execution_stopped,false);assert.equal(issued.protocol,'device-epoch-fence-startup/v1');const before=fs.readFileSync(receiptPath);await assert.rejects(planStartupReceipt(options));assert.deepEqual(fs.readFileSync(receiptPath),before);
 }finally{fs.rmSync(d,{recursive:true,force:true});}
});
test('startup receipt部分或失败写入不发布任何可授权目标',async()=>{const {persistStartupReceipt}=await load(),fs=await import('node:fs'),path=await import('node:path'),os=await import('node:os'),d=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'startup-partial-')),target=path.join(d,'receipt.json');try{assert.throws(()=>persistStartupReceipt(target,{protocol:'device-epoch-fence-startup/v1'},{write:(fd,raw)=>{fs.writeSync(fd,raw.subarray(0,9));throw Error('FIXTURE_DISK_WRITE_FAILED');}}),/FIXTURE_DISK_WRITE_FAILED/);assert.equal(fs.existsSync(target),false);assert.deepEqual(fs.readdirSync(d),[]);}finally{fs.rmSync(d,{recursive:true,force:true});}});

test('startup receipt静默短写拒绝；完整短写循环成功；已有0字节事故原件不覆盖',async()=>{const {persistStartupReceipt}=await load(),fs=await import('node:fs'),path=await import('node:path'),os=await import('node:os'),{writeAll}=await import('../device-epoch-fence-reference.mjs'),d=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'startup-short-write-')),target=path.join(d,'receipt.json'),receipt={protocol:'device-epoch-fence-startup/v1',private_fixture:true};try{assert.throws(()=>persistStartupReceipt(target,receipt,{write:(fd,raw)=>fs.writeSync(fd,raw.subarray(0,9))}),/STARTUP_RECEIPT_WRITE/);assert.equal(fs.existsSync(target),false);assert.deepEqual(fs.readdirSync(d),[]);let calls=0;persistStartupReceipt(target,receipt,{write:(fd,raw)=>writeAll(fd,raw,(handle,buffer,offset,length)=>{calls++;return fs.writeSync(handle,buffer,offset,Math.min(3,length));})});assert.ok(calls>1);assert.deepEqual(JSON.parse(fs.readFileSync(target,'utf8')),receipt);const empty=path.join(d,'original-empty.json');fs.writeFileSync(empty,'',{mode:0o600});assert.throws(()=>persistStartupReceipt(empty,receipt),/EEXIST/);assert.equal(fs.statSync(empty).size,0);assert.equal(fs.readdirSync(d).filter(n=>n.startsWith('.startup-receipt-')).length,0);}finally{fs.rmSync(d,{recursive:true,force:true});}});

test('epoch review keeps four required fields while accepting an optional exact-owner standalone quarantine flag',async()=>{
 const {validateReviewFacts}=await load(),f=facts();f.local.standalone_quarantined=f.local.owner;assert.doesNotThrow(()=>validateReviewFacts(f));
 for(const change of [v=>v.local.standalone_quarantined='other\n',v=>delete v.local.pid,v=>v.local.unrecognized_flag='anything']){const bad=structuredClone(f);change(bad);assert.throws(()=>validateReviewFacts(bad),/LOCAL_QUARANTINE/);}
});

test('设备身份读取接受已登记 USB 主机的固定前台 ADB 启动方式',async t=>{
 const {mkdtempSync,realpathSync,mkdirSync,writeFileSync,rmSync}=await import('node:fs');
 const {join}=await import('node:path');
 const {tmpdir}=await import('node:os');
 const {createHash}=await import('node:crypto');
 const {readOldDaemon}=await load();
 const home=mkdtempSync(join(realpathSync(tmpdir()),'usb-daemon-review-'));
 t.after(()=>rmSync(home,{recursive:true,force:true}));
 const adb=join(home,'adb'),config=join(home,'.config','zenithjoy','adb-service.json');
 writeFileSync(adb,'exact executable bytes',{mode:0o700});
 mkdirSync(join(home,'.config','zenithjoy'),{recursive:true});
 const policy={schema_version:1,host_id:'xian-m4',transport:'usb',endpoint:'tcp:127.0.0.1:5037',
  adb_bin:adb,adb_realpath:adb,adb_sha256:createHash('sha256').update('exact executable bytes').digest('hex'),forbidden_ports:[5041,5042]};
 writeFileSync(config,JSON.stringify(policy),{mode:0o600});
 let command=adb+' -L tcp:5037 server nodaemon';
 const run=(_bin,args)=>{
  if(args.includes('-Fpun'))return 'p101\nu'+process.getuid()+'\nn127.0.0.1:5037\n';
  if(args.includes('lstart='))return 'Sat Nov 28 21:00:00 2026';
  if(args.includes('command='))return command;
  return 'n'+adb+'\n';
 };
 const input={home,endpoint:policy.endpoint,policy};
 assert.equal(readOldDaemon(input,{run}).command,command);
 assert.throws(()=>readOldDaemon({...input,policy:{...policy,host_id:'mmv',transport:'tcp'}},{run}),/OLD_DAEMON_IDENTITY/);
 command=adb+' -L tcp:5038 server nodaemon';
 assert.throws(()=>readOldDaemon(input,{run}),/OLD_DAEMON_IDENTITY/);
});
