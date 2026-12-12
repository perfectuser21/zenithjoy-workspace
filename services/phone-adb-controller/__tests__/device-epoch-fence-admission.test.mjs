import test from 'node:test';import assert from 'node:assert/strict';import {digest} from '../canonical-json.mjs';
const load=()=>import('../device-epoch-fence-admission.mjs'),id=n=>`${n.repeat(8)}-${n.repeat(4)}-4${n.repeat(3)}-8${n.repeat(3)}-${n.repeat(12)}`;
function fixture(serial='47.100.213.173:10001'){const taskId=id('1'),runId=id('2'),bindingId=id('3'),workflow=id('4'),version=id('5'),taskRun=id('6'),epoch=id('7'),source='a'.repeat(40),policyHash='b'.repeat(64),activity={reference_id:id('8'),activity_id:id('9'),activity_definition_version_id:id('a')},run_binding={run_binding_id:bindingId,workflow_id:workflow,workflow_definition_version_id:version,attempt_key:taskId+':1',activities:{preflight:activity}},company={company_id:id('b'),tenant_id:id('c'),version:26,policy_id:'original'},old={pid:91186,uid:501,start_identity:'old-start',endpoint:'tcp:127.0.0.1:5041',executable:'/adb',executable_sha256:'d'.repeat(64),policy_path:'/old.json',policy_sha256:'e'.repeat(64)},fresh={...old,pid:120000,start_identity:'new-start',endpoint:'tcp:127.0.0.1:5042',instance_id:'mmv-cloud-epoch2',policy_path:'/new.json',policy_sha256:policyHash},metadata={machine_id:'us-mac-m4',profile_sha256:'f'.repeat(64)},frozen={execution_mode:'code',deployment:{source_commit:source,observation_id:id('d')},release:{id:id('e')},files:{'runtime/code.mjs':'0'.repeat(64)},public_domain:{protocol:'workflow-domain/v1',...metadata,task_id:taskId,run_id:runId,run_binding,company},run_identity:{tag:'new-run'},discovery_phone_scope:{source_commit:source,serial,profile:'cloud-phone-test',expected_account:'77980009922',policy:{schema_version:2,instance_id:fresh.instance_id,endpoint:fresh.endpoint},policy_binding:{policy_path:fresh.policy_path,policy_sha256:policyHash}}},record={protocol:'device-epoch-fence-record/v1',epoch_id:epoch,status:'fenced',authority_basis:'old-route-fenced-observed-noninterference/v1',original_execution_stopped:false,android_internal:'not_attested',resource:{serial,profile:'cloud-phone-test',expected_account:'77980009922',company},old_route:old,new_route:fresh,runtime_source:{commit:source,files:{code:'0'.repeat(64)}},original_quarantine:{dev:1,ino:2,fields:{owner:'original\n'}}},task={id:taskId,status:'in_progress',claimed_by:'common-runner',result:{common_runner:{...metadata,task_id:taskId,run_id:runId,run_binding}}},binding={id:bindingId,run_id:runId,source_kind:'internal',workflow_id:workflow,workflow_definition_version_id:version,attempt_key:run_binding.attempt_key,task_run_id:taskRun,release_id:frozen.release.id,observation_id:frozen.deployment.observation_id,payload:{runtime_snapshot_sha256:digest({'code.mjs':'0'.repeat(64)})}};
return {record,frozen,task,binding,links:{task_id:taskId,task_run_id:taskRun},taskRun:{id:taskRun,task_id:taskId,run_id:runId,status:'running',ended_at:null},central:{device_name:serial,locked_by:taskId,expires_at:new Date(Date.now()+60000).toISOString(),expired:false,lease_version:'88'},oldDaemon:old,newDaemon:fresh,oldInventory:[],newInventory:[{serial,state:'device'}],policySha256:policyHash,source:record.runtime_source,archive:{dev:1,ino:2,fields:{owner:'original\n'}},activeOwner:'new-run\n',activeQuarantined:false};}
test('业务Task持中央owner，旧maintenance不需持锁；历史unknown不提升',async()=>{const {verifyEpochFacts}=await load(),f=fixture(),r=verifyEpochFacts(f);assert.equal(r.authorized,true);assert.equal(r.task_id,f.task.id);assert.equal(r.original_execution_stopped,false);assert.equal(r.android_internal,'not_attested');});
test('下一frame旧route重现/PID或source漂移/Task伪投影/中央抢占均拒绝',async()=>{const {verifyEpochFacts}=await load();for(const change of [f=>f.oldInventory.push({serial:f.record.resource.serial,state:'device'}),f=>f.oldDaemon={...f.oldDaemon,pid:91187},f=>f.oldDaemon={...f.oldDaemon,start_identity:'reused'},f=>f.newDaemon={...f.newDaemon,pid:120001},f=>f.central.locked_by='other',f=>f.links.task_id=id('d'),f=>f.binding.task_run_id=id('d'),f=>f.taskRun.status='canceled',f=>f.source={...f.source,commit:'c'.repeat(40)},f=>f.policySha256='0'.repeat(64),f=>f.archive.ino++,f=>f.activeOwner='old-run\n',f=>f.activeQuarantined=true,f=>f.frozen.execution_mode='agent',f=>f.record.original_execution_stopped=true]){const f=fixture();change(f);assert.throws(()=>verifyEpochFacts(f));}});
test('定向lsof逐次fresh PID/start/port：PID复用或别PID占port即拒',async()=>{
 const {readBoundAdbDaemon}=await load(),raw=Buffer.from('fixed'),expected={pid:91186,uid:process.getuid(),endpoint:'tcp:127.0.0.1:5041',start_identity:'old-start',command:'adb fixed',executable:'/adb',executable_sha256:digest(raw),policy_path:'/policy',policy_sha256:digest(raw)};let changed=false,other=false,calls=0;
 const options={readBytes:()=>raw,run:(bin,args)=>{calls++;if(bin.endsWith('/lsof')){if(args.includes('-d'))return 'n/adb\n';assert.ok(args.includes('-p'));assert.equal(args[args.indexOf('-p')+1],'91186');return `p${other?91187:91186}\nu${process.getuid()}\nf13\nn127.0.0.1:5041\n`;}return args.includes('lstart=')?(changed?'new-start':'old-start'):'adb fixed';}};
 assert.deepEqual(readBoundAdbDaemon(expected,options),expected);const first=calls;changed=true;assert.throws(()=>readBoundAdbDaemon(expected,options),/EPOCH_DAEMON_IDENTITY/);assert.ok(calls>first);changed=false;other=true;assert.throws(()=>readBoundAdbDaemon(expected,options),/EPOCH_DAEMON_LISTENER/);
});
test('heartbeat/progress/span变化不改变authority；claim/真实run/owner变化必须不同',async()=>{
 const {businessAuthorityProjection}=await load(),f=fixture(),later=structuredClone(f);later.task.updated_at='later';later.task.result.common_runner.progress={done:2};later.taskRun.updated_at='later';later.taskRun.context={span_count:5};later.central.expires_at=new Date(Date.now()+120000).toISOString();later.central.lease_version='89';assert.deepEqual(businessAuthorityProjection(f),businessAuthorityProjection(later));later.links.task_id=id('d');assert.notDeepEqual(businessAuthorityProjection(f),businessAuthorityProjection(later));
});
test('schema2 policy每次保600，不因字节hash相同接受权限漂移',async()=>{const {readPrivatePolicy}=await import('../device-epoch-fence-reference.mjs'),fs=await import('node:fs'),path=await import('node:path'),os=await import('node:os'),d=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'epoch-policy-')),p=path.join(d,'policy.json');try{fs.writeFileSync(p,'{}',{mode:0o600});assert.equal(readPrivatePolicy(p).toString(),'{}');fs.chmodSync(p,0o644);assert.throws(()=>readPrivatePolicy(p),/EPOCH_POLICY_MODE/);}finally{fs.rmSync(d,{recursive:true,force:true});}});

test('official child retains every fresh epoch fact while declaring its exact agent host',async()=>{
 const {verifyEpochFacts}=await load(),{agentInput}=await import('../runtime-definition.mjs'),f=fixture();
 f.frozen.execution_mode='agent';f.frozen.primary_host='official-child-v1';f.frozen.workflow_version={payload:{key:'douyin_video_discovery'}};
 f.frozen.agent_input=agentInput({LEADGEN_EXECUTION_MODE:'agent',WF_BRAIN_WORKFLOW:'douyin_video_discovery',WF_BRAIN_TASK_ID:f.task.id,WFR_TAG:'new-run',P:'cloud-phone-test',SERIAL:f.record.resource.serial,LEADGEN_LINE:'yuesheng',LEADGEN_LIMIT:'1',WF_RUN_START_TS:String(Math.floor(Date.now()/1000)),WF_RUN_MAX_SECONDS:'90'});
 assert.equal(verifyEpochFacts(f).authorized,true);
 for(const change of [v=>v.frozen.primary_host='other',v=>v.frozen.execution_transport='raw-model-v1',v=>v.frozen.agent_input.task_id=id('a'),v=>v.central.locked_by=id('a'),v=>v.oldInventory.push({serial:v.record.resource.serial,state:'device'}),v=>v.activeOwner='other\n']){const bad=structuredClone(f);change(bad);assert.throws(()=>verifyEpochFacts(bad));}
});

async function standaloneFixture(f=fixture()){
 const {agentInput}=await import('../runtime-definition.mjs'),p=f.frozen.public_domain;
 f.frozen.execution_mode='agent';f.frozen.primary_host='codex-exec-v1';f.frozen.workflow_version={payload:{key:'douyin_video_discovery'}};
 f.frozen.agent_input=agentInput({LEADGEN_EXECUTION_MODE:'agent',WF_BRAIN_WORKFLOW:'douyin_video_discovery',WF_BRAIN_TASK_ID:f.task.id,WFR_TAG:'new-run',P:f.record.resource.profile,SERIAL:f.record.resource.serial,LEADGEN_LINE:'yuesheng',LEADGEN_LIMIT:'1',WF_RUN_START_TS:String(Math.floor(Date.now()/1000)),WF_RUN_MAX_SECONDS:'90'});
 const approved_keywords=['AI办公'];
 const scope={...f.frozen.agent_input,approved_keywords,source_commit:f.frozen.deployment.source_commit,expected_account:f.record.resource.expected_account,company:p.company,machine_id:p.machine_id};
 const skill={name:'douyin-leadgen-direct',version:'0.1.0',source_commit:'f'.repeat(40),path:'skill/SKILL.md',sha256:'1'.repeat(64)};
 const identity={...p,approved_keywords,protocol:'codex-exec-v1',claimer:'codex-skill-direct',claimed_at:new Date().toISOString(),task_run_id:f.taskRun.id,skill,scope_sha256:digest(scope)};
 delete f.frozen.public_domain;f.frozen.standalone_skill=identity;f.frozen.files[skill.path]=skill.sha256;
 f.task.claimed_by=identity.claimer;f.task.claimed_at=identity.claimed_at;f.task.payload={execution_mode:'standalone-skill',scope,skill};f.task.result={codex_skill_direct:structuredClone(identity)};
 f.taskRun.context={source:'standalone-skill',executor_kind:'codex-exec-v1',executor:identity.claimer,claimed_at:identity.claimed_at,skill:structuredClone(skill),scope:structuredClone(scope)};
 return f;
}
test('standalone Codex uses its true owner and pinned Skill without common-runner projection',async()=>{
 const {verifyEpochFacts}=await load(),f=await standaloneFixture(),r=verifyEpochFacts(f);
 assert.equal(r.authorized,true);assert.equal(r.task_id,f.task.id);assert.equal(f.task.result.common_runner,undefined);assert.equal(f.frozen.public_domain,undefined);
});
test('standalone rejects claim, Skill, input, binding and all resource authority drift',async()=>{
 const {verifyEpochFacts}=await load();
 for(const change of [f=>f.task.claimed_by='common-runner',f=>f.task.claimed_at='other',f=>f.task.payload.execution_mode='agent',f=>f.task.payload.scope.limit=2,f=>f.task.payload.skill.sha256='2'.repeat(64),f=>f.task.result.codex_skill_direct.run_id=id('f'),f=>f.task.result.codex_skill_direct.run_binding.activities.preflight.activity_id=id('f'),f=>f.frozen.files['skill/SKILL.md']='2'.repeat(64),f=>f.frozen.standalone_skill.skill.path='../skill/SKILL.md',f=>f.frozen.standalone_skill.task_run_id=id('f'),f=>f.frozen.agent_input.limit=2,f=>f.frozen.public_domain={...f.frozen.standalone_skill,protocol:'workflow-domain/v1'},f=>f.frozen.execution_mode='code',f=>f.frozen.execution_transport='raw-model-v1',f=>f.binding.source_kind='external',f=>f.links.task_id=id('f'),f=>f.taskRun.status='failed',f=>f.central.locked_by=id('f'),f=>f.activeOwner='other\n',f=>f.activeQuarantined=true,f=>f.oldInventory.push({serial:f.record.resource.serial,state:'device'}),f=>f.policySha256='2'.repeat(64),f=>f.source.commit='2'.repeat(40)]){
  const f=await standaloneFixture();change(f);assert.throws(()=>verifyEpochFacts(f));
 }
});
test('standalone fresh projections notice payload, Skill and identity drift while ignoring progress',async()=>{
 const {businessAuthorityProjection}=await load(),f=await standaloneFixture();
 for(const change of [v=>v.task.payload.scope.limit=2,v=>v.task.payload.skill.sha256='2'.repeat(64),v=>v.task.result.codex_skill_direct.scope_sha256='2'.repeat(64)]){
  const later=structuredClone(f);change(later);assert.notDeepEqual(businessAuthorityProjection(f),businessAuthorityProjection(later));
 }
 const later=structuredClone(f);later.task.result.codex_skill_direct.progress={calls:3};later.task.updated_at='later';assert.deepEqual(businessAuthorityProjection(f),businessAuthorityProjection(later));
});
test('standalone identity rejects malformed references and expired execution budget',async()=>{
 const {verifyEpochFacts}=await load();
 for(const change of [f=>f.frozen.standalone_skill.skill.sha256='not-a-hash',f=>f.frozen.standalone_skill.skill.source_commit='draft',f=>f.frozen.standalone_skill.run_binding.activities.preflight.reference_id='not-a-uuid',f=>f.frozen.standalone_skill.claimed_at='yesterday',f=>f.frozen.agent_input.run_start_ts=Math.floor(Date.now()/1000)-100]){
  const f=await standaloneFixture();change(f);assert.throws(()=>verifyEpochFacts(f),/EPOCH_STANDALONE_IDENTITY/);
 }
});

test('standalone CLI rejection preserves its own task/run diagnostic without old public-domain identity',async()=>{
 const fs=await import('node:fs'),os=await import('node:os'),path=await import('node:path'),{main}=await load(),f=await standaloneFixture();
 const dir=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'standalone-diagnostic-'));
 try{
  fs.mkdirSync(path.join(dir,'runtime'),{mode:0o700});fs.mkdirSync(path.join(dir,'skill'),{mode:0o700});
  const code='fixture code',skill='fixture Skill';fs.writeFileSync(path.join(dir,'runtime/code.mjs'),code,{mode:0o600});fs.writeFileSync(path.join(dir,'skill/SKILL.md'),skill,{mode:0o600});
  f.frozen.files={'runtime/code.mjs':digest(code),'skill/SKILL.md':digest(skill)};f.frozen.standalone_skill.skill.sha256=digest(skill);
  const now=Date.now();f.frozen.standalone_skill.deadline_ms=now+30000;f.frozen.standalone_skill.cleanup_deadline_ms=now+60000;
  const snapshot={...f.frozen,snapshot_sha256:digest(f.frozen)};fs.writeFileSync(path.join(dir,'run-definition.json'),JSON.stringify(snapshot),{mode:0o600});
  await assert.rejects(()=>main(['verify-epoch','--run-dir',dir]),/EPOCH_FROZEN_REFERENCE/);
  const diagnostic=JSON.parse(fs.readFileSync(path.join(dir,'epoch-fence-admission/diagnostics/00.json'),'utf8'));
  assert.equal(diagnostic.task_id,f.task.id);assert.equal(diagnostic.run_id,f.taskRun.run_id);assert.equal(diagnostic.finite_error_code,'EPOCH_FROZEN_REFERENCE');
  const cleanupOnly=String(snapshot.standalone_skill.deadline_ms+1), command=['verify-epoch','--run-dir',dir,'--read-deadline-ms',cleanupOnly];
  await assert.rejects(()=>main(command),/EPOCH_ADMISSION_DEADLINE/);
  const marker=path.join(dir,'standalone-cleanup-started');
  fs.writeFileSync(marker,'0'.repeat(64)+'\n',{mode:0o600});
  await assert.rejects(()=>main(command),/EPOCH_ADMISSION_DEADLINE/);
  fs.writeFileSync(marker,snapshot.snapshot_sha256+'\n');
  await assert.rejects(()=>main(command),/EPOCH_ADMISSION_DEADLINE/);
  await assert.rejects(()=>main([...command.slice(0,-1),String(snapshot.standalone_skill.deadline_ms)]),/EPOCH_FROZEN_REFERENCE/);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('Foundation CLI preserves its own safe diagnostic and rejects unsafe evidence destinations',async()=>{
 const fs=await import('node:fs'),os=await import('node:os'),path=await import('node:path'),{main}=await load();
 const parent=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'foundation-epoch-diagnostic-'));
 const run=id('2'),task=id('3'),source='a'.repeat(40);
 const dir=path.join(parent,run),evidence=path.join(dir,'epoch-fence-admission'),diagnostics=path.join(evidence,'diagnostics');
 const body={files:{},deployment:{source_commit:source},foundation_worker:{protocol:'commander-foundation-v1',task_id:task,run_id:run},
  phone_scope:{source_commit:source,policy:{schema_version:2}}};
 const snapshot={...body,snapshot_sha256:digest(body)};
 const invoke=()=>assert.rejects(()=>main(['verify-epoch','--run-dir',dir]),/EPOCH_FROZEN_REFERENCE/);
 try{
  fs.mkdirSync(dir,{mode:0o700});
  const definition=path.join(dir,'run-definition.json');
  fs.writeFileSync(definition,JSON.stringify(snapshot),{mode:0o600});
  await invoke();
  const first=path.join(diagnostics,'00.json');
  assert.equal(fs.statSync(first).mode&0o777,0o600);
  assert.equal(fs.statSync(diagnostics).mode&0o777,0o700);
  const raw=fs.readFileSync(first,'utf8'),result=JSON.parse(raw);
  assert.deepEqual([result.producer,result.task_id,result.run_id,result.source_commit,result.finite_error_code,result.epoch_diagnostic.stage],
   ['node',task,run,source,'EPOCH_FROZEN_REFERENCE','record']);
  await invoke();
  assert.equal(fs.readFileSync(first,'utf8'),raw);
  assert.deepEqual(fs.readdirSync(diagnostics).sort(),['00.json','01.json']);
  fs.chmodSync(definition,0o644);
  await invoke();
  assert.deepEqual(fs.readdirSync(diagnostics).sort(),['00.json','01.json']);
  fs.chmodSync(definition,0o600);
  fs.chmodSync(diagnostics,0o755);
  await invoke();
  assert.deepEqual(fs.readdirSync(diagnostics).sort(),['00.json','01.json']);
  fs.renameSync(diagnostics,path.join(parent,'outside'));
  fs.symlinkSync(path.join(parent,'outside'),diagnostics);
  await invoke();
  assert.deepEqual(fs.readdirSync(path.join(parent,'outside')).sort(),['00.json','01.json']);
 }finally{fs.rmSync(parent,{recursive:true,force:true});}
});
test('standalone scoring has no phone scope and never borrows a device account',async()=>{
 const {standaloneScope}=await import('../standalone-skill-authority.mjs'),{agentInput}=await import('../runtime-definition.mjs'),f=await standaloneFixture();
 delete f.frozen.discovery_phone_scope;f.frozen.workflow_version.payload.key='douyin_comment_scoring';
 f.frozen.agent_input=agentInput({LEADGEN_EXECUTION_MODE:'agent',WF_BRAIN_WORKFLOW:'douyin_comment_scoring',WF_BRAIN_TASK_ID:f.task.id,WFR_TAG:'new-run',P:'mmv-scoring',SERIAL:'none',LEADGEN_LINE:'yuesheng',LEADGEN_LIMIT:'1',WF_RUN_START_TS:String(Math.floor(Date.now()/1000)),WF_RUN_MAX_SECONDS:'90'});
 f.frozen.standalone_skill.approved_keywords=[];
 const scope=standaloneScope(f.frozen);assert.deepEqual(scope.approved_keywords,[]);assert.equal(scope.profile,'mmv-scoring');assert.equal(scope.serial,'none');assert.equal(scope.expected_account,'none');
 for(const change of [v=>v.agent_input.profile='cloud-phone-test',v=>v.discovery_phone_scope=fixture().frozen.discovery_phone_scope]){const bad=structuredClone(f.frozen);change(bad);assert.throws(()=>standaloneScope(bad),/EPOCH_STANDALONE_IDENTITY/);}
 const phone=await standaloneFixture();delete phone.frozen.discovery_phone_scope;assert.throws(()=>standaloneScope(phone.frozen),/EPOCH_STANDALONE_IDENTITY/);
});
test('standalone identity requires company and tenant UUIDs, positive version and nonempty original policy',async()=>{
 const {validateStandaloneIdentity}=await import('../standalone-skill-authority.mjs'),f=await standaloneFixture();
 for(const change of [p=>delete p.company,p=>p.company.company_id='wrong',p=>p.company.tenant_id='wrong',p=>p.company.version=0,p=>p.company.version='26',p=>p.company.policy_id='',p=>p.company.policy_id='  ']){
  const p=structuredClone(f.frozen.standalone_skill);change(p);assert.throws(()=>validateStandaloneIdentity(p),/EPOCH_STANDALONE_IDENTITY/);
 }
});
test('standalone task creation scope derives only its generated Task ID and retains every other scope field',async()=>{
 const {verifyEpochFacts}=await load(),f=await standaloneFixture();
 delete f.task.payload.scope.task_id;assert.equal(verifyEpochFacts(f).authorized,true);
 for(const change of [v=>v.task.payload.scope.task_id=id('f'),v=>v.task.payload.scope.limit=2,v=>delete v.task.payload.scope.serial,v=>v.task.payload.scope.extra='not-authorized']){
  const bad=structuredClone(f);change(bad);assert.throws(()=>verifyEpochFacts(bad),/EPOCH_BUSINESS_TASK/);
 }
 const old=await standaloneFixture();assert.equal(verifyEpochFacts(old).authorized,true);
});

test('standalone discovery scope pins its approved keywords and rejects widening or malformed terms',async()=>{
 const {verifyEpochFacts}=await load(),{standaloneScope}=await import('../standalone-skill-authority.mjs'),f=await standaloneFixture();
 assert.deepEqual(standaloneScope(f.frozen).approved_keywords,['AI办公']);assert.equal(verifyEpochFacts(f).authorized,true);
 for(const change of [v=>v.task.payload.scope.approved_keywords=['另一个词'],v=>v.task.result.codex_skill_direct.approved_keywords=['另一个词'],v=>v.frozen.standalone_skill.approved_keywords=[],v=>v.frozen.standalone_skill.approved_keywords=['AI办公','AI办公'],v=>v.frozen.standalone_skill.approved_keywords=['  '],v=>v.frozen.standalone_skill.approved_keywords=['x'.repeat(81)],v=>v.frozen.standalone_skill.approved_keywords=['one\ntwo'],v=>delete v.frozen.standalone_skill.approved_keywords]){
  const bad=structuredClone(f);change(bad);assert.throws(()=>verifyEpochFacts(bad));
 }
});
async function compatibilityFixture(input){
 const f=input ?? await standaloneFixture(),original=structuredClone(f.record.runtime_source),next='b'.repeat(40),newFile='2'.repeat(64);
 f.source={commit:next,files:{...original.files,'standalone-skill-authority.mjs':newFile}};f.frozen.deployment.source_commit=next;f.frozen.discovery_phone_scope.source_commit=next;
 f.frozen.files['runtime/standalone-skill-authority.mjs']=newFile;f.binding.payload.runtime_snapshot_sha256=digest({'code.mjs':'0'.repeat(64),'standalone-skill-authority.mjs':newFile});
 f.task.payload.scope.source_commit=next;f.frozen.standalone_skill.scope_sha256=digest(f.task.payload.scope);f.task.result.codex_skill_direct=structuredClone(f.frozen.standalone_skill);f.taskRun.context.scope=structuredClone(f.task.payload.scope);
 const recordSha256=digest(JSON.stringify(f.record));f.recordSha256=recordSha256;f.frozen.discovery_phone_scope.policy_binding.epoch_fence={sha256:recordSha256};
 const receipt={protocol:'epoch-source-compatibility/v1',original_record_sha256:recordSha256,original_runtime_source:original,candidate_runtime_source:f.source,candidate_manifest_sha256:f.binding.payload.runtime_snapshot_sha256,release_id:f.frozen.release.id,observation_id:f.frozen.deployment.observation_id,serial:f.record.resource.serial,instance_id:f.record.new_route.instance_id,policy_sha256:f.policySha256,changes:[{path:'standalone-skill-authority.mjs',before_sha256:null,after_sha256:newFile}],evidence_refs:['artifact://review/source-diff'],actor:'codex-independent-source-review'};
 f.frozen.epoch_source_compatibility={review_task_id:id('f'),receipt,receipt_sha256:digest(receipt)};f.compatibilityReview={id:id('f'),status:'completed',task_type:'research',parent_task_id:id('d'),payload:{work_kind:'epoch_source_compatibility_review',reviewer:receipt.actor,business_task_id:f.task.id,candidate_source_commit:next,original_record_sha256:recordSha256,development_task_id:id('d')},result:{actor:receipt.actor,audit_evidence:{path:receipt.evidence_refs[0],sha256:'8'.repeat(64),verdict:'pass'},epoch_source_compatibility:structuredClone(receipt)}};f.compatibilityDevelopment={id:id('d'),task_type:'dev'};
 return f;
}
test('standalone candidate uses a completed Brain compatibility review while original epoch stays unchanged',async()=>{
 const {verifyEpochFacts}=await load(),f=await compatibilityFixture(),original=structuredClone(f.record),r=verifyEpochFacts(f);
 assert.equal(r.authorized,true);assert.equal(r.source_commit,f.source.commit);assert.deepEqual(f.record,original);
});
test('source compatibility never accepts local-only, stale or mismatched review evidence',async()=>{
 const {verifyEpochFacts}=await load();
 for(const change of [f=>delete f.compatibilityReview,f=>f.compatibilityReview.status='in_progress',f=>f.compatibilityReview.id=id('e'),f=>f.compatibilityReview.result.epoch_source_compatibility.actor='another',f=>f.recordSha256='3'.repeat(64),f=>f.source.files.extra='4'.repeat(64),f=>f.oldInventory.push({serial:f.record.resource.serial,state:'device'}),f=>f.central.locked_by=id('f')]){
  const f=await compatibilityFixture();change(f);assert.throws(()=>verifyEpochFacts(f));
 }
});

test('compatibility fresh projection includes the real development Task type and exact review scope',async()=>{
 const {businessAuthorityProjection}=await load(),f=await compatibilityFixture();
 for(const change of [v=>v.compatibilityDevelopment.task_type='research',v=>v.compatibilityDevelopment.id=id('c'),v=>v.compatibilityReview.payload.business_task_id=id('c'),v=>v.compatibilityReview.result.audit_evidence.sha256='0'.repeat(64)]){
  const later=structuredClone(f);change(later);assert.notDeepEqual(businessAuthorityProjection(f),businessAuthorityProjection(later));
 }
});

test('same run and binding do not admit altered or missing standalone execution context',async()=>{
 const {verifyEpochFacts}=await load();
 for(const change of [f=>delete f.taskRun.context,f=>f.taskRun.context.source='generic',f=>f.taskRun.context.executor_kind='common-runner',f=>f.taskRun.context.executor='other',f=>f.taskRun.context.claimed_at='other',f=>f.taskRun.context.skill.sha256='0'.repeat(64),f=>f.taskRun.context.scope.limit=2,f=>f.taskRun.context.scope.task_id=id('f'),f=>delete f.taskRun.context.scope.serial,f=>f.taskRun.context.scope.extra='not-approved']){
  const f=await standaloneFixture();change(f);assert.throws(()=>verifyEpochFacts(f),/EPOCH_BUSINESS_TASK_RUN/);
 }
 const withoutId=await standaloneFixture();delete withoutId.taskRun.context.scope.task_id;assert.equal(verifyEpochFacts(withoutId).authorized,true);
});
test('fresh standalone task_run projection includes authorization context but excludes heartbeat metadata',async()=>{
 const {businessAuthorityProjection}=await load(),f=await standaloneFixture();
 for(const change of [v=>v.taskRun.context.source='generic',v=>v.taskRun.context.executor_kind='generic',v=>v.taskRun.context.executor='other',v=>v.taskRun.context.claimed_at='other',v=>v.taskRun.context.skill.sha256='0'.repeat(64),v=>v.taskRun.context.scope.limit=2]){
  const later=structuredClone(f);change(later);assert.notDeepEqual(businessAuthorityProjection(f),businessAuthorityProjection(later));
 }
 const later=structuredClone(f);later.taskRun.context.heartbeat_at='later';later.taskRun.context.span_count=99;assert.deepEqual(businessAuthorityProjection(f),businessAuthorityProjection(later));
});

test('用网络地址核对 ADB 清单，用硬件编号核对同一设备与业务租约',async()=>{
 const {verifyEpochFacts}=await load();
 const f=foundationFixture().f,physical=f.record.resource.serial,locator='127.0.0.1:15555';
 f.record.resource.adb_serial=locator;
 f.newInventory=[{serial:locator,state:'device'}];
 f.newHardwareSerial=physical;
 assert.equal(verifyEpochFacts(f).serial,physical);
 for(const change of [
   data=>delete data.newHardwareSerial,
   data=>data.newHardwareSerial='WRONG-PHONE',
   data=>data.record.resource.adb_serial='127.0.0.1:00000',
   data=>data.oldInventory.push({serial:locator,state:'device'}),
   data=>data.oldInventory.push({serial:physical,state:'offline'}),
   data=>data.newInventory=[{serial:'127.0.0.1:15556',state:'device'}],
   data=>data.central.device_name=locator
 ]){
   const bad=structuredClone(f);
   change(bad);
   assert.throws(()=>verifyEpochFacts(bad));
 }
});

function cleanMigrationFixture(home = process.env.HOME) {
 const serial='B114E2190975',adbSerial='127.0.0.1:15555',epoch='8f5f6442-540f-48b6-9577-c21cd848aa02';
 const f=fixture(serial),r=f.record,s=f.frozen.discovery_phone_scope;
 const old='tcp:127.0.0.1:5044',next='tcp:127.0.0.1:5045',instance='mmv-yuesheng-direct';
 const lock={device_name:serial,locked_by:epoch,locked_at:'2026-11-26T13:00:00Z',expires_at:'2026-11-26T13:15:00Z',lease_version:'41'};
 const claim={claimed_by:'maintenance',claimed_at:'2026-11-26T12:55:00Z'};
 const plan={protocol:'yuesheng-adb-migration-plan/v1',task_id:epoch,pending_action_id:id('a'),claim,lease:{...lock,expired:false},source_commit:f.source.commit,
  release_id:f.frozen.release.id,observation_id:f.frozen.deployment.observation_id,physical_serial:serial,transport_serial:adbSerial,
  old_endpoint:old,new_endpoint:next,new_instance_id:instance};
 const planSha=digest(plan),approvalSha='e'.repeat(64);
 const completion={protocol:'yuesheng-adb-migration-transaction/v1',status:'observed',plan_sha256:planSha,
  observation:{protocol:'yuesheng-adb-migration-observation/v1',authorization:'none',task_id:epoch,lease_version:lock.lease_version,source_commit:plan.source_commit,
   release_id:plan.release_id,observation_id:plan.observation_id,physical_serial:serial,transport_serial:adbSerial,old_endpoint:old,new_endpoint:next,
   before_at:'2026-11-26T13:01:00Z',after_at:'2026-11-26T13:02:00Z',readback_sha256:'d'.repeat(64)}};
 const completionRaw=JSON.stringify(completion)+'\n';
 Object.assign(r,{epoch_id:epoch,authority_basis:'approved-clean-route-migration/v1',
  resource:{...r.resource,profile:'wuying_android14',adb_serial:adbSerial,line:'yuesheng'},
  old_route:{endpoint:old,daemon_binding:{kind:'external_existing',endpoint:old,child:{pid:7582}}},
  new_route:{endpoint:next,instance_id:instance,policy_path:`${home}/.config/zenithjoy/adb-instances/${instance}.json`,policy_sha256:f.policySha256,
   daemon_binding:{kind:'managed',endpoint:next,child:{pid:76407},startup:{source_commit:plan.source_commit}}},
  migration:{journal_path:`${home}/.local/share/zenithjoy/device-epoch-migrations/${serial}/yuesheng-5044-to-5045`,plan_sha256:planSha,
   approval_sha256:approvalSha,completion_sha256:digest(completionRaw),release_id:plan.release_id,observation_id:plan.observation_id,
   binding_sha256:{'device-epoch-fence-yuesheng-host-reads.mjs':'b'.repeat(64),'yuesheng-adb-daemon-binding.py':'c'.repeat(64)},
   central_release:{scope:{maintenance_task_id:epoch,serial,claim},expected:lock,current:{device_name:serial,locked_by:null,locked_at:null,expires_at:null,lease_version:'42'}}}});
 delete r.original_quarantine;
 Object.assign(s,{profile:r.resource.profile});Object.assign(s.policy,{instance_id:instance,endpoint:next});s.policy_binding.policy_path=r.new_route.policy_path;
 Object.assign(f,{oldDaemon:r.old_route,newDaemon:r.new_route,newInventory:[{serial:adbSerial,state:'device'}],newHardwareSerial:serial,cleanCompletionSha256:r.migration.completion_sha256});
 delete f.archive;
 return {f,completionRaw,storedPlan:{plan,plan_sha256:planSha,approval_sha256:approvalSha}};
}

test('悦升干净切换对同一清场记录和当前业务租约准入，无需伪造历史隔离归档',async()=>{
 const {verifyEpochFacts}=await load(),{f}=cleanMigrationFixture();
 const proof=verifyEpochFacts(f);
 assert.equal(proof.serial,'B114E2190975');assert.equal(proof.adb_serial,'127.0.0.1:15555');assert.equal(proof.original_execution_stopped,false);
 for(const change of [
   v=>delete v.cleanCompletionSha256,
   v=>v.record.original_quarantine={archive_path:'/fake'},
   v=>v.record.old_route.endpoint='tcp:127.0.0.1:5041',
   v=>v.record.migration.release_id=id('2'),
   v=>v.record.migration.central_release.current.locked_by=v.task.id,
   v=>v.record.migration.central_release.current.lease_version=v.record.migration.central_release.expected.lease_version,
   v=>v.oldInventory=[{serial:'127.0.0.1:15555',state:'device'}],
   v=>v.newHardwareSerial='other',
   v=>v.activeQuarantined=true,
 ]){const p=cleanMigrationFixture().f;change(p);assert.throws(()=>verifyEpochFacts(p));}
});

async function reviewedCleanFixture() {
 const {f}=cleanMigrationFixture();
 f.frozen.release.id=f.binding.release_id=id('9');
 f.frozen.deployment.observation_id=f.binding.observation_id=id('8');
 return compatibilityFixture(await standaloneFixture(f));
}

test('同一悦升 clean epoch 接受独立审过的新轻盈底座候选', async () => {
 const {verifyEpochFacts}=await load();
 const f=await reviewedCleanFixture(), original=structuredClone(f.record);
 assert.notEqual(f.frozen.release.id,original.migration.release_id);
 assert.notEqual(f.frozen.deployment.observation_id,original.migration.observation_id);
 const proof=verifyEpochFacts(f);
 assert.equal(proof.authorized,true);
 assert.equal(proof.source_commit,f.source.commit);
 assert.equal(proof.endpoint,'tcp:127.0.0.1:5045');
 assert.equal(proof.original_execution_stopped,false);
 assert.deepEqual(f.record,original);
});

test('同一悦升 clean epoch 的新候选仍要求精确审查与旧迁移证明', async () => {
 const {verifyEpochFacts}=await load();
 for (const change of [
  f=>delete f.frozen.epoch_source_compatibility,
  f=>delete f.compatibilityReview,
  f=>f.compatibilityReview.status='in_progress',
  f=>f.compatibilityReview.payload.reviewer=f.task.claimed_by,
  f=>f.source.files.unreviewed='9'.repeat(64),
  f=>f.frozen.release.id=f.binding.release_id=id('7'),
  f=>f.frozen.deployment.observation_id=f.binding.observation_id=id('7'),
  f=>f.policySha256='3'.repeat(64),
  f=>f.cleanCompletionSha256='3'.repeat(64),
  f=>f.newHardwareSerial='other-device',
  f=>f.activeQuarantined=true,
 ]) {
  const f=await reviewedCleanFixture();
  change(f);
  assert.throws(()=>verifyEpochFacts(f));
 }
});

test('清场 epoch 冻结核对固定 journal 原始摘要、同一计划和候选，并拒绝未知终态',async()=>{
 const fs=await import('node:fs'),path=await import('node:path'),os=await import('node:os');
 const {freezeFenceReference}=await import('../device-epoch-fence-reference.mjs');
 const home=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'clean-epoch-ref-'));
 try{
  const {f,completionRaw,storedPlan}=cleanMigrationFixture(home),r=f.record,s=f.frozen.discovery_phone_scope;
  const journal=r.migration.journal_path,recordDir=path.join(home,'.local/share/zenithjoy/device-epoch-fences',r.resource.serial);
  fs.mkdirSync(journal,{recursive:true,mode:0o700});fs.mkdirSync(recordDir,{recursive:true,mode:0o700});
  const policy=r.new_route.policy_path,raw=JSON.stringify(s.policy);
  fs.mkdirSync(path.dirname(policy),{recursive:true,mode:0o700});
  r.new_route.policy_sha256=digest(raw);fs.writeFileSync(policy,raw,{mode:0o600});
  fs.writeFileSync(path.join(recordDir,r.epoch_id+'.json'),JSON.stringify(r),{mode:0o600});
  fs.writeFileSync(path.join(journal,'plan.json'),JSON.stringify(storedPlan),{mode:0o600});
  const released=path.join(journal,'central-release-result.json');
  fs.writeFileSync(released,JSON.stringify(r.migration.central_release),{mode:0o600});
  const completed=path.join(journal,'complete.json');fs.writeFileSync(completed,completionRaw,{mode:0o600});
  const freeze=()=>freezeFenceReference({scope:s,epochId:r.epoch_id,home});
  assert.equal(freeze().epoch_id,r.epoch_id);
  const mismatched=structuredClone(r.migration.central_release);mismatched.current.lease_version='43';
  fs.writeFileSync(released,JSON.stringify(mismatched));assert.throws(freeze,/EPOCH_CLEAN_RELEASE/);
  fs.writeFileSync(released,JSON.stringify(r.migration.central_release));
  fs.writeFileSync(completed,completionRaw+' ');assert.throws(freeze,/EPOCH_CLEAN_JOURNAL/);
  fs.writeFileSync(completed,completionRaw);
  const planPath=path.join(journal,'plan.json');
  fs.writeFileSync(planPath,JSON.stringify({...storedPlan,approval_sha256:'0'.repeat(64)}));assert.throws(freeze,/EPOCH_CLEAN_JOURNAL/);
  fs.writeFileSync(planPath,JSON.stringify(storedPlan));fs.writeFileSync(path.join(journal,'unknown.json'),'{}',{mode:0o600});
  assert.throws(freeze,/EPOCH_CLEAN_JOURNAL/);
 }finally{fs.rmSync(home,{recursive:true,force:true});}
});

test('并行只读复核在任一分支失败后仍等两条路由收尾', async () => {
  const { readPairedEpochFacts } = await load();
  let release, complete = false;
  const peer = new Promise(resolve => { release = resolve; });
  const expected = Error('旧路由发生变化');
  const read = readPairedEpochFacts(
    () => { throw expected; },
    async () => { await peer; return '新路由真值'; },
  ).finally(() => { complete = true; });
  const rejected = assert.rejects(read, error => error === expected);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(complete, false);
  release();
  await rejected;
});

test('两条路由同时发起并保留参数顺序，全部返回后才交付', async () => {
  const { readPairedEpochFacts } = await load();
  let release;
  const order = [];
  const pending = new Promise(resolve => { release = resolve; });
  const read = readPairedEpochFacts(
    async () => { order.push('旧路由开始'); await pending; return '旧'; },
    () => { order.push('新路由开始'); return '新'; },
  );
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(order, ['旧路由开始', '新路由开始']);
  release();
  assert.deepEqual(await read, ['旧', '新']);
});

function foundationFixture(){
 const {f}=cleanMigrationFixture();
 const {public_domain:previous}=f.frozen;
 const run={task_id:previous.task_id,run_id:previous.run_id,input:{run_tag:previous.run_id},
  definition_sha256:'a'.repeat(64),runtime_revision:'b'.repeat(64),deadline_ms:Date.now()+60000};
 // Brain records the workflow's release separately from the device migration's release.
 f.binding.release_id=id('f');
 f.binding.observation_id=id('c');
 f.frozen.release.id=f.binding.release_id;
 f.frozen.deployment.observation_id=f.binding.observation_id;
 f.workflowReleaseGate={release_id:f.binding.release_id,deployed:true,current_observation_id:f.binding.observation_id};
 f.routeReleaseGate={release_id:f.record.migration.release_id,deployed:true,current_observation_id:f.record.migration.observation_id};
 const definition={workflow_id:f.binding.workflow_id,workflow_definition_version_id:f.binding.workflow_definition_version_id,
  attempt_key:f.binding.attempt_key,release_id:f.binding.release_id,observation_id:f.binding.observation_id,
  runtime_snapshot_sha256:f.binding.payload.runtime_snapshot_sha256};
 const machine='mac-mini-m4-us';
 f.frozen.foundation_worker={...previous,protocol:'commander-foundation-v1',machine_id:machine,
  definition_sha256:run.definition_sha256,runtime_revision:run.runtime_revision,definition};
 delete f.frozen.public_domain;
 f.frozen.phone_scope=f.frozen.discovery_phone_scope;delete f.frozen.discovery_phone_scope;
 f.frozen.run_identity.tag=previous.run_id;
 f.foundationHost={task_id:previous.task_id,run_id:previous.run_id,local_owner:'wf101-'+previous.run_id};
 f.activeOwner=f.foundationHost.local_owner+'\n';
 const key='unrelated_research_workflow';
 f.task.tenant_id=previous.company.tenant_id;
 f.task.claimed_by='foundation:'+machine;
 f.task.payload={commander_protocol:'commander-foundation-v1',workflow_key:key,foundation_request:{machine_id:machine}};
 f.task.result={foundation_runner:{task_id:run.task_id,run_id:run.run_id,machine_id:machine,definition,run,
  release:{id:definition.release_id,target:machine+'/'+key,environment:'production'}}};
 return {f,previous,run,machine};
}

test('通用 Worker 的设备准入必须校验真实认领、冻结 Run 与设备租约', async () => {
 const {verifyEpochFacts}=await load(),{f,previous,run,machine}=foundationFixture();
 assert.equal(verifyEpochFacts(f).authorized,true);
 const upgraded=structuredClone(f);
 const releasedSource='c'.repeat(40);
 upgraded.source={...f.source,commit:releasedSource};
 upgraded.frozen.phone_scope.policy.host_id='mmv';
 upgraded.frozen.foundation_worker.verifier_release={release_id:id('8'),observation_id:id('9'),source_commit:releasedSource};
 upgraded.verifierRelease={id:id('8'),target:'mmv',environment:'staging:'+releasedSource,
  payload:{components:[{kind:'repo',repo:'perfectuser21/zenithjoy-workspace',revision:releasedSource}]}};
 upgraded.verifierReleaseGate={release_id:id('8'),deployed:true,current_observation_id:id('9')};
 assert.equal(verifyEpochFacts(upgraded).source_commit,releasedSource);
 upgraded.verifierReleaseGate.deployed=false;
 assert.throws(()=>verifyEpochFacts(upgraded),/EPOCH_SOURCE_POLICY/);
 for(const mutate of [
  v=>v.task.claimed_by='foundation:other-host',
  v=>v.task.tenant_id=id('f'),
  v=>v.task.result.foundation_runner.run.runtime_revision='0'.repeat(64),
  v=>v.task.result.foundation_runner.release.target=machine+'/other-workflow',
  v=>v.task.result.foundation_runner.definition.observation_id=id('a'),
  v=>v.routeReleaseGate.deployed=false,
  v=>v.routeReleaseGate.current_observation_id=id('c'),
  v=>v.workflowReleaseGate.current_observation_id=id('d'),
  v=>v.workflowReleaseGate.release_id=v.routeReleaseGate.release_id,
  v=>v.links.task_id=id('b'),
  v=>v.central.locked_by=id('c'),
  v=>v.activeQuarantined=true,
  v=>v.task.status='blocked',
  v=>v.task.result.foundation_runner.run.deadline_ms=Date.now()-1,
  v=>v.frozen.public_domain=previous,
 ]) {
  const rejected=structuredClone(f);
  mutate(rejected);
  assert.throws(()=>verifyEpochFacts(rejected));
 }
});

test('已退役的旧端口以无监听实测证明替代旧进程，同时保留新设备身份校验', async () => {
 const {readRetiredYueshengListener,verifyEpochFacts}=await load(),{f}=foundationFixture();
 const read=options=>readRetiredYueshengListener(f.record.old_route,options);
 f.oldDaemon=read({probe:()=>({status:1,stdout:'',stderr:''})});
 assert.equal(verifyEpochFacts(f).authorized,true);
 assert.equal(read({probe:()=>({status:0,stdout:'p123\nn127.0.0.1:5044\n',stderr:''})}),null);
 for(const observation of [
  {status:1,stdout:'',stderr:'permission denied'},
  {status:1,stdout:'p123\n',stderr:''},
  {status:0,stdout:'',stderr:''},
  {status:null,stdout:'',stderr:''},
 ]){
  assert.throws(()=>read({probe:()=>observation}),/EPOCH_DAEMON_LISTENER/);
 }
 for(const mutate of [
  v=>v.oldDaemon.endpoint='tcp:127.0.0.1:5042',
  v=>v.oldInventory.push({serial:v.record.resource.serial,state:'offline'}),
  v=>{v.newDaemon=structuredClone(v.newDaemon);v.newDaemon.daemon_binding.child.pid=42;},
  v=>v.newHardwareSerial='other',
 ]){
  const rejected=structuredClone(f);
  mutate(rejected);
  assert.throws(()=>verifyEpochFacts(rejected));
 }
 const other=foundationFixture().f;
 other.oldDaemon={...f.oldDaemon,endpoint:'tcp:127.0.0.1:5042'};
 assert.throws(()=>verifyEpochFacts(other),/EPOCH_LIVE_ROUTES/);
});

test('通用 Worker 不再接受旧获客宿主凭证', async () => {
 const {readFoundationHostProof}=await load(),{f}=cleanMigrationFixture();
 const fs=await import('node:fs'),{tmpdir}=await import('node:os'),{join}=await import('node:path');
 const root=fs.mkdtempSync(join(fs.realpathSync(tmpdir()),'foundation-admission-'));
 const p={...f.frozen.public_domain,definition_sha256:'a'.repeat(64),runtime_revision:'b'.repeat(64)};
 const spec=f.frozen.discovery_phone_scope;
 const runDir=join(root,p.run_id),bundle=join(runDir,'bundle'),workspace=join(bundle,'.leadgen-run','host');
 fs.mkdirSync(workspace,{recursive:true,mode:0o700});
 const manifest={run:{task_id:p.task_id,run_id:p.run_id,definition_sha256:p.definition_sha256,runtime_revision:p.runtime_revision,input:{run_tag:p.run_id}},
  profile:{cwd:bundle,leadgen:{workflow:'101'}}};
 const context={company_id:p.company.company_id,tenant_id:p.company.tenant_id,profile:spec.profile,serial:spec.serial,
  adb_host_config:spec.policy_binding.policy_path,adb_host_config_sha256:spec.policy_binding.policy_sha256,
  run_tag:p.run_id,root_task_id:p.task_id,assigned_workflow:'101',local_owner:'wf101-'+p.run_id,transport:'local',
  tasks:{'101':{task_id:p.task_id,run_id:p.run_id,run_tag:p.run_id}}};
 const hostReceipt={schema:'leadgen-run-host/v1',status:'assembled_not_started',identity:{task_id:p.task_id,run_id:p.run_id,workflow:'101'},
  files:{'context.json':digest(JSON.stringify(context))}};
 const write=(file,body)=>fs.writeFileSync(file,JSON.stringify(body),{mode:0o600});
 try{
  write(join(runDir,'manifest.json'),manifest);
  write(join(workspace,'context.json'),context);
  write(join(workspace,'leadgen-host-receipt.json'),hostReceipt);
  const read=()=>readFoundationHostProof({runDirectory:runDir,identity:p,spec});
  assert.throws(read,/EPOCH_FOUNDATION_HOST/);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('登记 Activity 以冻结资源绑定和本轮本地租约通过设备核验', async t => {
 const {readFoundationHostProof,readEpochLocalHandoff}=await load(),{f}=cleanMigrationFixture();
 const fs=await import('node:fs'),{tmpdir}=await import('node:os'),{join,dirname}=await import('node:path');
 const root=fs.mkdtempSync(join(fs.realpathSync(tmpdir()),'registered-epoch-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const identity={...f.frozen.public_domain,protocol:'commander-foundation-v1',machine_id:'worker-one',
  definition_sha256:'a'.repeat(64),runtime_revision:'b'.repeat(64)};
 const {task_id,run_id,company}=identity;
 const spec=f.frozen.discovery_phone_scope;
 spec.policy_binding.epoch_fence={epoch_id:f.record.epoch_id,sha256:digest(JSON.stringify(f.record))};
 const runDirectory=join(root,run_id),bundle=join(runDirectory,'bundle');
 const run={task_id,run_id,definition_sha256:identity.definition_sha256,runtime_revision:identity.runtime_revision,
  input:{run_tag:run_id,binding_key:'phone-a',business:{}},contract:{workflow:'new_registered_workflow'}};
 const manifest={run,profile:{cwd:bundle,registered_activity:{resource_scope:'registered-phone'}}};
 const configPath=join(root,'machine.json');
 const verifierCredential=join(root,'.credentials','host.env');
 const context={transport:'local',credentials:{brain:verifierCredential},...company,serial:spec.serial,profile:spec.profile,account:spec.expected_account,
  adb_host_config:spec.policy_binding.policy_path,adb_host_config_sha256:spec.policy_binding.policy_sha256,
  adb_epoch:{epoch_id:spec.policy_binding.epoch_fence.epoch_id,record_sha256:spec.policy_binding.epoch_fence.sha256}};
 const config={machine_id:identity.machine_id,bindings:{'phone-a':{allowed_workflows:['registered-phone'],context}}};
 const binding={authority:{file:configPath,sha256:digest(JSON.stringify(config)),machine_id:identity.machine_id,
  binding_key:'phone-a',resource_scope:'registered-phone'},
  binding:{task_id,run_id,run_directory:runDirectory,workflow:run.contract.workflow,kernel_run:run,business:{}}};
 const write=(file,body)=>{
  fs.mkdirSync(dirname(file),{recursive:true,mode:0o700});
  fs.writeFileSync(file,typeof body==='string'?body:JSON.stringify(body),{mode:0o600});
 };
 fs.mkdirSync(bundle,{recursive:true,mode:0o700});
 write(configPath,config);
 write(join(runDirectory,'manifest.json'),manifest);
 const bindingPath=join(runDirectory,'registered-activity-binding.json');
 write(bindingPath,binding);
 const files={'manifest.json':digest(JSON.stringify(manifest)),
  'registered-activity-binding.json':digest(JSON.stringify(binding))};
 const read=()=>readFoundationHostProof({runDirectory,identity,spec,files});
 const host=read();
 const filesRead=[];
 readFoundationHostProof({runDirectory,identity,spec,files,onRegisteredBrainFile:file=>filesRead.push(file)});
 assert.deepEqual(filesRead,[verifierCredential]);
 assert.throws(()=>readFoundationHostProof({runDirectory,identity:{...identity,task_id:run_id},spec,files,onRegisteredBrainFile:file=>filesRead.push(file)}));
 assert.deepEqual(filesRead,[verifierCredential]);
 assert.ok(!JSON.stringify(host).includes(verifierCredential));
 const owner='registered-'+run_id;
 assert.equal(host.local_owner,owner);
 assert.equal(host.task_id,task_id);
 fs.chmodSync(configPath,0o400);
 assert.deepEqual(read(),host);
 fs.chmodSync(configPath,0o640);
 assert.throws(read,/EPOCH_FOUNDATION_HOST/);
 fs.chmodSync(configPath,0o600);
 const lock=join(root,'locks',spec.serial+'.lock');
 const claim=join(dirname(lock),'standalone-claims',spec.serial,owner);
 write(join(lock,'owner'),owner+'\n');
 write(join(lock,'standalone_review_required'),owner+'\n');
 write(claim,owner+'\n');
 const frozen={...f.frozen,foundation_worker:identity,files,phone_scope:spec};delete frozen.discovery_phone_scope;
 const handoff=()=>readEpochLocalHandoff({runDirectory,lockPath:lock,frozen,record:f.record,foundationHost:read()});
 assert.deepEqual(handoff(),{activeOwner:owner+'\n',activeQuarantined:false});
 fs.unlinkSync(claim);
 assert.equal(handoff().activeQuarantined,true);
 write(claim,owner+'\n');
 write(configPath,{...config,bindings:{'phone-a':{...config.bindings['phone-a'],context:{...context,serial:'other'}}}});
 assert.throws(read,/EPOCH_FOUNDATION_HOST/);
 write(configPath,config);
 write(bindingPath,{...binding,binding:{...binding.binding,workflow:'other'}});
 assert.throws(read,/EPOCH_FOUNDATION_HOST/);
 write(bindingPath,binding);
 write(join(runDirectory,'manifest.json'),{...manifest,profile:{cwd:bundle,leadgen:{workflow:'101'}}});
 assert.throws(read,/EPOCH_FOUNDATION_HOST/);
});

test('通用 Worker 两次授权读回允许进度更新，拒绝任务和发布授权漂移', async () => {
 const {businessAuthorityProjection}=await load();
 const f=fixture();
 const expected={task_id:f.task.id,run_id:f.taskRun.run_id,machine_id:'worker-one',
  definition:{release_id:f.binding.release_id,observation_id:f.binding.observation_id},
  run:{definition_sha256:'a'.repeat(64),runtime_revision:'b'.repeat(64),deadline_ms:100}};
 f.task.result={foundation_runner:expected};
 f.task.payload={workflow_key:'registered_demo',commander_protocol:'commander-foundation-v1',foundation_request:{machine_id:'worker-one'}};
 f.workflowReleaseGate={release_id:f.binding.release_id,deployed:true,current_observation_id:f.binding.observation_id};
 const before=businessAuthorityProjection(f);
 const progress=structuredClone(f);
 progress.task.result.foundation_runner.progress={completed:2};
 progress.workflowReleaseGate.last_verified_observation_id=id('e');
 assert.deepEqual(businessAuthorityProjection(progress),before);
 for(const mutate of [
  v=>v.task.result.foundation_runner.run.runtime_revision='c'.repeat(64),
  v=>v.task.result.foundation_runner.definition.release_id=id('a'),
  v=>v.task.payload.foundation_request.machine_id='different-host',
  v=>v.workflowReleaseGate.deployed=false,
 ]){
  const rejected=structuredClone(f);
  mutate(rejected);
  assert.notDeepEqual(businessAuthorityProjection(rejected),before);
 }
});

test('Worker 从 Brain 的已认领运行冻结设备授权，拒绝错租户和换发布', async () => {
 const {buildFoundationEpochSnapshot}=await import('../foundation-epoch-run.mjs');
 const {f}=cleanMigrationFixture(),previous=f.frozen.public_domain;
 const {task_id,run_id,company}=previous;
 const machine_id='mac-mini-m4-us',key='douyin_video_discovery';
 const run={task_id,run_id,definition_sha256:'a'.repeat(64),runtime_revision:'b'.repeat(64),deadline_ms:Date.now()+30000,
  input:{run_tag:run_id},contract:{workflow:key}};
 const {binding}=f;
 const definition={...binding,runtime_snapshot_sha256:binding.payload.runtime_snapshot_sha256};
 const job={task_id,run_id,machine_id,run,definition,release:{id:binding.release_id,environment:'production',target:machine_id+'/'+key}};
 const task={id:task_id,status:'in_progress',claimed_by:'foundation:'+machine_id,tenant_id:company.tenant_id,
  payload:{commander_protocol:'commander-foundation-v1',workflow_key:key,foundation_request:{machine_id}},result:{foundation_runner:job}};
 const spec=f.frozen.discovery_phone_scope;
 const context={serial:spec.serial,profile:spec.profile,company_id:company.company_id,tenant_id:company.tenant_id};
 const inputs={run,task,binding,context,record:f.record,spec,files:{'manifest.json':'a'.repeat(64)}};
 const proof=buildFoundationEpochSnapshot(inputs);
 assert.equal(proof.foundation_worker.run_id,run_id);
 assert.deepEqual(proof.phone_scope,spec);
 assert.equal(Object.hasOwn(proof,'discovery_phone_scope'),false);
 assert.equal(proof.release.id,binding.release_id);
 assert.equal(proof.snapshot_sha256,digest(Object.fromEntries(Object.entries(proof).filter(([k])=>k!=='snapshot_sha256'))));
 for(const mutate of [
  v=>v.task.tenant_id=id('f'),
  v=>v.record.resource.serial='other',
  v=>v.binding.observation_id=id('a'),
  v=>v.task.result.foundation_runner.release.target='other/'+key,
  v=>v.task.result.foundation_runner.run.runtime_revision='c'.repeat(64),
 ]){
  const rejected=structuredClone(inputs);
  rejected.task.result.foundation_runner.run=structuredClone(run);
  mutate(rejected);
  assert.throws(()=>buildFoundationEpochSnapshot(rejected));
 }
});

for(const registered of [false,true])test(`受保护的运行授权落盘一次，恢复和撤权边界一致（${registered?'登记 Activity':'旧宿主'}）`, async () => {
 const {freezeFoundationEpochRun}=await import('../foundation-epoch-run.mjs');
 const fs=await import('node:fs'),{tmpdir}=await import('node:os'),{join,dirname}=await import('node:path');
 const home=fs.mkdtempSync(join(fs.realpathSync(tmpdir()),'foundation-authority-'));
 const put=(path,body)=>{
  fs.mkdirSync(dirname(path),{recursive:true,mode:0o700});
  fs.writeFileSync(path,typeof body==='string'?body:JSON.stringify(body),{mode:0o600});
 };
 try {
  const {f,completionRaw,storedPlan}=cleanMigrationFixture(home),r=f.record,spec=f.frozen.discovery_phone_scope;
  const source=f.frozen.public_domain,{task_id,run_id,company}=source;
  const policy=JSON.stringify(spec.policy);
  r.new_route.policy_sha256=digest(policy);
  put(r.new_route.policy_path,policy);
  const record=JSON.stringify(r);
  put(join(home,'.local/share/zenithjoy/device-epoch-fences',r.resource.serial,r.epoch_id+'.json'),record);
  for(const [name,body] of Object.entries({'plan.json':storedPlan,'central-release-result.json':r.migration.central_release,'complete.json':completionRaw}))
   put(join(r.migration.journal_path,name),body);
  const machine_id='mac-mini-m4-us',key=registered?'new_registered_workflow':'douyin_video_discovery';
  const input=registered?{run_tag:run_id,binding_key:'phone-a',business:{}}:{run_tag:run_id};
  const run={task_id,run_id,definition_sha256:'a'.repeat(64),runtime_revision:'b'.repeat(64),deadline_ms:Date.now()+30000,
   input,contract:{workflow:key}};
  const {binding}=f;
  const definition={...binding,runtime_snapshot_sha256:binding.payload.runtime_snapshot_sha256};
  const task={id:task_id,status:'in_progress',claimed_by:'foundation:'+machine_id,tenant_id:company.tenant_id,
   payload:{commander_protocol:'commander-foundation-v1',workflow_key:key,foundation_request:{machine_id}},
   result:{foundation_runner:{task_id,run_id,machine_id,run,definition,release:{id:binding.release_id,target:machine_id+'/'+key,environment:'production'}}}};
  const runDirectory=join(home,run_id),bundle=join(runDirectory,'bundle'),host=join(bundle,'.leadgen-run','host');
  const c={root_task_id:task_id,run_tag:run_id,local_owner:'wf101-'+run_id,transport:'local',assigned_workflow:'101',
   tasks:{101:{task_id,run_id,run_tag:run_id}},company_id:company.company_id,tenant_id:company.tenant_id,
   account:r.resource.expected_account,serial:r.resource.serial,adb_serial:r.resource.adb_serial,profile:r.resource.profile,line:r.resource.line,
   adb_host_config:r.new_route.policy_path,adb_host_config_sha256:r.new_route.policy_sha256,
   adb_epoch:{epoch_id:r.epoch_id,record_sha256:digest(record)}};
  if(registered){
   const config={machine_id,bindings:{'phone-a':{allowed_workflows:[key],context:c}}};
   const file=join(home,'machine.json'),resourceBytes=JSON.stringify(config);
   put(file,resourceBytes);
   fs.mkdirSync(bundle,{recursive:true,mode:0o700});
   put(join(runDirectory,'manifest.json'),{run,profile:{cwd:bundle,registered_activity:{resource_scope:key}}});
   put(join(runDirectory,'registered-activity-binding.json'),{
    authority:{file,sha256:digest(resourceBytes),machine_id,binding_key:input.binding_key,resource_scope:key},
    binding:{task_id,run_id,run_directory:runDirectory,workflow:key,kernel_run:run,business:input.business},
   });
  }else{
   put(join(runDirectory,'manifest.json'),{run,profile:{cwd:bundle,leadgen:{workflow:'101'}}});
   put(join(host,'context.json'),c);
   put(join(host,'leadgen-host-receipt.json'),{schema:'leadgen-run-host/v1',status:'assembled_not_started',
    identity:{task_id,run_id,workflow:'101'},files:{'context.json':digest(JSON.stringify(c))}});
  }
  const read=async endpoint=>endpoint==='/tasks/'+task_id?task:endpoint==='/runs/'+run_id+'/definition'?{binding}:assert.fail(endpoint);
  const opts={home,runDirectory,run,context:c,read};
  if(!registered){await assert.rejects(()=>freezeFoundationEpochRun(opts),/FOUNDATION_EPOCH_RUN_AUTHORITY/);return;}
  const [first,replay]=await Promise.all([freezeFoundationEpochRun(opts),freezeFoundationEpochRun(opts)]);
  const path=join(runDirectory,'run-definition.json'),original=fs.readFileSync(path);
  assert.deepEqual(first,replay);
  assert.equal(fs.lstatSync(path).mode&0o777,0o600);
  if(registered){
   assert.deepEqual(Object.keys(first.files).sort(),['manifest.json','registered-activity-binding.json']);
   const configPath=join(home,'machine.json'),resource=JSON.parse(fs.readFileSync(configPath));
   resource.bindings['phone-a'].allowed_workflows=[];
   put(configPath,resource);
   await assert.rejects(()=>freezeFoundationEpochRun(opts),/EPOCH_FOUNDATION_HOST/);
   assert.deepEqual(fs.readFileSync(path),original);
  }
  task.status='blocked';
  await assert.rejects(()=>freezeFoundationEpochRun(opts),/FOUNDATION_EPOCH_RUN_AUTHORITY/);
  assert.deepEqual(fs.readFileSync(path),original);
 }finally{fs.rmSync(home,{recursive:true,force:true});}
});

test('只有固定 verifier 在受保护绑定内取回只读凭据，缺件、替换路径和文件权限漂移保留拒绝',async t=>{
 const {registeredEpochBrainReader}=await import('../device-epoch-fence-review.mjs');
 const fs=await import('node:fs'),{tmpdir}=await import('node:os'),{join}=await import('node:path');
 const home=fs.mkdtempSync(join(fs.realpathSync(tmpdir()),'epoch-verifier-credential-'));
 t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
 const vault=join(home,'.credentials');fs.mkdirSync(vault,{mode:0o700});
 const file=join(vault,'fixture.env');fs.writeFileSync(file,'CECELIA_INTERNAL_TOKEN=verified-fixture\n',{mode:0o600});
 const previous=process.env.BRAIN_INTERNAL_TOKEN;
 let calls=0;
 t.mock.method(globalThis,'fetch',async(url,options)=>{
   calls++;assert.equal(new URL(url).origin,'http://127.0.0.1:5221');
   assert.equal(options.method,'GET');assert.equal(options.headers['X-Internal-Token'],'verified-fixture');
   return new Response('{"success":true}',{headers:{'content-type':'application/json'}});
 });
 const read=registeredEpochBrainReader(file,home);
 assert.deepEqual(await read('/api/brain/tasks/'+id('1')),{success:true});
 await assert.rejects(read('/out-of-scope'),/BRAIN_READ_PATH/);
 assert.equal(calls,1);assert.equal(process.env.BRAIN_INTERNAL_TOKEN,previous);
 assert.throws(()=>registeredEpochBrainReader(join(home,'outside'),home));
 fs.chmodSync(file,0o640);assert.throws(()=>registeredEpochBrainReader(file,home));
 fs.chmodSync(file,0o600);fs.writeFileSync(file,'BRAIN_INTERNAL_TOKEN=one\nCECELIA_INTERNAL_TOKEN=two\n');assert.throws(()=>registeredEpochBrainReader(file,home));
});

test('通用设备核验拒绝旧 public-domain 业务运行，不能回退到预写执行层',async()=>{
 const {verifyEpochFacts}=await load();
 assert.throws(()=>verifyEpochFacts(fixture()),/EPOCH_/);
});
