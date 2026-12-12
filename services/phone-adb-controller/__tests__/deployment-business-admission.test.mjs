import {test} from 'node:test';
import assert from 'node:assert/strict';
import {verifyBusinessAdmission} from '../deployment-business-admission.mjs';
const sha='a'.repeat(40), repo='perfectuser21/zenithjoy-workspace';
const definitions={workflows:[{id:'wf-version',workflow_id:'wf',source_repo:repo,source_commit:sha,payload_sha256:'f'.repeat(64),payload:{key:'douyin_video_processing'}}],activities:[]};
function context(){
 const release={id:'candidate-release',environment:'staging:'+('a'.repeat(40)),target:'xian-m4',payload:{...definitions,components:[{kind:'repo',repo,revision:sha}]}};
 const binding={id:'binding',run_id:'sample__a1',release_id:release.id,workflow_definition_version_id:'wf-version',workflow_id:'wf',snapshot_sha256:'f'.repeat(64),observation_id:'obs'};
 const reconciliation={run_id:'sample__a1',run_binding_id:'binding',release_id:release.id,business_outcome:'pass',evidence_status:'verified',gaps:[],missing:[],unexpected:[],span_count:8,expected_count:8};
 const requests=[];const request=async path=>{
  requests.push(path);
  if(path.endsWith('/definition'))return {binding,release,workflow:definitions.workflows[0]};
  if(path.endsWith('/reconciliation'))return reconciliation;
  if(path==='/api/brain/releases/candidate-release')return {release};
  if(path.endsWith('/gate'))return {release_id:release.id,deployed:true,actual_matches:true,current_observation_id:'obs'};
  throw Error('unexpected read '+path);
 };
 return {release,binding,reconciliation,requests,request};
}
test('同候选SHA真实完整业务对账准入；全程只读Brain',async()=>{
 const f=context();const result=await verifyBusinessAdmission({sha,targets:{'xian-m4':{definitions}},runIds:['sample__a1'],request:f.request});
 assert.equal(result.runs[0].run_id,'sample__a1');assert.ok(f.requests.some(p=>p.endsWith('/reconciliation')));
});
for(const change of [
 f=>{f.reconciliation.business_outcome='fail';},
 f=>{f.reconciliation.evidence_status='incomplete';},
 f=>{f.reconciliation.gaps=[{code:'EXPECTED_SPAN_MISSING'}];},
 f=>{f.reconciliation.expected_count=0;},
 f=>{f.reconciliation.run_binding_id='another';},
 f=>{f.binding.workflow_definition_version_id='old';},
 f=>{f.release.environment='production';},
 f=>{f.release.payload.components[0].revision='b'.repeat(40);},
])test('安装成功也不能代替候选真实业务验收 '+change.toString(),async()=>{
 const f=context();change(f);
 await assert.rejects(verifyBusinessAdmission({sha,targets:{'xian-m4':{definitions}},runIds:['sample__a1'],request:f.request}));
});
test('空清单和任意本地PASS没有生产准入效果',async()=>{
 await assert.rejects(verifyBusinessAdmission({sha,targets:{'xian-m4':{definitions}},runIds:[],request:async()=>({verdict:'PASS'})}));
});
for(const kind of ['workflow_report.internal','douyin_video_publish.android'])test('共享Commander由真实业务run覆盖；独立核验未结束不能晋级 '+kind,async()=>{
 const f=context(),defs=structuredClone(definitions),workflow=defs.workflows[0];
 workflow.payload.key=kind;f.release.target='mmv';f.release.payload.workflows=[workflow];
 const sharedBinding={kind:'code',path:'commander/wf-v2.py',repo,revision:sha,digest:'sha256:'+'e'.repeat(64),status:'verified'};
 defs.workflows.push({id:'shared',payload_sha256:'c'.repeat(64),payload:{key:'workflow_commander.internal',activities:[{activity_version_id:'shared-activity'}]}});
 f.release.payload.workflows.push(defs.workflows[1]);
 defs.activities.push({id:'shared-activity',payload:{implementation_bindings:[sharedBinding]}});
 f.release.payload.components.push({...sharedBinding});f.binding.runtime_snapshot_sha256='d'.repeat(64);
 f.reconciliation.links={task_id:'task'};f.reconciliation.task_run={status:'success'};
 const task={id:'task',status:'completed',result:{workflow_control:{phase:'final',envelope:{definition:{release_id:f.release.id,runtime_snapshot_sha256:f.binding.runtime_snapshot_sha256}},verification:{task_id:'task',run_id:'sample__a1',definition_sha256:workflow.payload_sha256,verdict:'PASS',assertions:[{name:'cleanup',pass:true}],evidence:['independent-source']}}}};
 const request=async path=>{
  if(path==='/api/brain/tasks/task')return task;
  if(path.endsWith('?include=spans'))return {spans:[{run_binding_id:'binding',evidence:{runtime_snapshot_sha256:f.binding.runtime_snapshot_sha256}}]};
  return f.request(path);
 };
 const args={sha,targets:{mmv:{definitions:defs}},runIds:['sample__a1'],request};
 assert.equal((await verifyBusinessAdmission(args)).runs.length,1,'不要求伪造shared协议独立run');
 task.result.workflow_control.phase='awaiting_verify';await assert.rejects(verifyBusinessAdmission(args),/独立验收/);
 task.result.workflow_control.phase='final';f.release.payload.components.pop();await assert.rejects(verifyBusinessAdmission(args),/共享Commander/);
});


for(const key of ['douyin_video_discovery','douyin_video_processing','douyin_comment_scoring','douyin_lead_outreach','fixture_arbitrary_workflow'])test('任意 Workflow 在注册过的任意目标可用同一真实对账准入 '+key,async()=>{
 const f=context(),defs=structuredClone(definitions);defs.workflows[0].payload.key=key;f.release.target='mmv';f.release.payload.workflows=defs.workflows;
 const result=await verifyBusinessAdmission({sha,targets:{mmv:{definitions:defs},'xian-m4':{definitions:defs}},runIds:['sample__a1'],request:f.request});
 assert.equal(result.runs.length,1);assert.equal(result.runs[0].target,'mmv');assert.ok(!f.requests.some(p=>p.startsWith('/api/brain/tasks/')));
});
test('同一冻结 Workflow 在两个目标只需一条合格运行，但非法目标不可冒充',async()=>{
 const f=context(),defs=structuredClone(definitions);defs.workflows[0].payload.key='fixture_arbitrary_workflow';f.release.payload.workflows=defs.workflows;
 const args={sha,targets:{mmv:{definitions:defs},'xian-m4':{definitions:defs}},runIds:['sample__a1'],request:f.request};
 const result=await verifyBusinessAdmission(args);assert.equal(result.runs.length,1);
 f.release.target='unregistered';await assert.rejects(verifyBusinessAdmission(args));
});
for(const change of [
 x=>{x.payload_sha256='d'.repeat(64);},
 x=>{x.source_commit='b'.repeat(40);},
 x=>{x.workflow_id='other';},
 x=>{x.payload.key='changed';},
])test('同一个 Workflow 在两个目标的冻结定义冲突必须拒绝 '+change.toString(),async()=>{
 const f=context(),a=structuredClone(definitions),b=structuredClone(definitions);a.workflows[0].payload.key='fixture_arbitrary_workflow';b.workflows[0].payload.key='fixture_arbitrary_workflow';change(b.workflows[0]);f.release.payload.workflows=a.workflows;
 await assert.rejects(verifyBusinessAdmission({sha,targets:{'xian-m4':{definitions:a},mmv:{definitions:b}},runIds:['sample__a1'],request:f.request}));
});
