import {digest} from '../runtime-definition.mjs';
import {test} from 'node:test';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {verifyBusinessAdmission} from '../deployment-business-admission.mjs';
import {WORKFLOWS} from '../deployment-preflight.mjs';
import {fixtureSkill,fixtureSkillTasks} from './fixtures/full-skill-acceptance.mjs';
const sha='a'.repeat(40),repo='perfectuser21/zenithjoy-workspace';
function freezeRow(row){
 const source={repo,path:'contract.json',commit:sha};
 return {...row,source_repo:repo,source_path:source.path,source_commit:sha,payload_sha256:digest({source,payload:row.payload})};
}
function sign(release){
 const {environment,target,payload}=release;
 release.manifest_sha256=digest({environment,target,payload});
}
function fullSkillFixture({target='xian-m4',revision=sha}={}){
 const mmv=target==='mmv',keys=['douyin_video_discovery','douyin_video_processing','douyin_comment_scoring','douyin_lead_outreach'];
 if(mmv)keys.push('workflow_report.internal','workflow_commander.internal','douyin_video_publish.android');
 const component={kind:'code',path:'commander/wf-v2.py',repo,revision,digest:'sha256:'+'e'.repeat(64)};
 const activities=[freezeRow({id:'activity',activity_id:'a',payload:{activity_id:'a',implementation_bindings:[{...component,scope:'activity',status:'verified',purpose:'foundation_host'}]}})];
 const workflows=keys.map((key,i)=>{
  const workflow_id=WORKFLOWS[i]??key;
  return freezeRow({id:'wf-'+i,workflow_id,payload:{workflow_id,key,activities:[{activity_version_id:'activity',activity_id:'a'}]}});
 });
 const components=[component,...[...new Set([sha,revision])].sort().map(revision=>({kind:'repo',repo,revision}))];
 const definitions={workflows,activities};
 const release={id:'candidate-release',environment:'staging:'+sha,target,payload:structuredClone({...definitions,components,verification:{status:'verified'}})};
 sign(release);
 const gate={release_id:release.id,manifest_sha256:release.manifest_sha256,deployed:true,actual_matches:true,current_observation_id:'obs'};
 const responses=new Map([['/api/brain/releases/'+release.id,{release}],['/api/brain/releases/'+release.id+'/gate',gate]]);
 const requests=[],runIds=[],acceptanceTaskIds={},runs=[];
 for(const i of mmv?[4,2,6]:[1,0,3]){
  const workflow=workflows[i],run_id='sample__a'+i,taskId='a1111111-1111-4111-8111-11111111111'+i;
  runIds.push(run_id);
  const binding={id:'binding-'+i,run_id,release_id:release.id,workflow_definition_version_id:workflow.id,workflow_id:workflow.workflow_id,snapshot_sha256:workflow.payload_sha256,observation_id:'obs',runtime_snapshot_sha256:'d'.repeat(64)};
  const reconciliation={run_id,run_binding_id:binding.id,release_id:release.id,business_outcome:'pass',evidence_status:'verified',gaps:[],missing:[],unexpected:[],span_count:8,expected_count:8};
  const proof={binding,release,workflow};
  const prefix='/api/brain/runs/'+run_id;
  responses.set(prefix+'/definition',proof);
  responses.set(prefix+'/reconciliation',reconciliation);
  let task,execution;
  if(i<4){
   acceptanceTaskIds[run_id]=taskId;
   [execution,task]=fixtureSkillTasks({n:101+i,taskId,proof:structuredClone(proof),sha});
   responses.set('/api/brain/tasks/'+execution.id,execution);
  }else{
   reconciliation.links={task_id:taskId};reconciliation.task_run={status:'success'};
   task={id:taskId,status:'completed',result:{workflow_control:{phase:'final',envelope:{definition:binding},verification:{task_id:taskId,run_id,definition_sha256:workflow.payload_sha256,verdict:'PASS',assertions:[{name:'cleanup',pass:true}],evidence:['independent-source']}}}};
   responses.set(prefix+'?include=spans',{spans:[{run_binding_id:binding.id,evidence:{runtime_snapshot_sha256:binding.runtime_snapshot_sha256}}]});
  }
  responses.set('/api/brain/tasks/'+taskId,task);
  runs.push({binding,reconciliation,execution,task,verification:task.result.workflow_control.verification});
 }
 const request=async path=>{
  requests.push(path);
  assert.ok(responses.has(path),'unexpected read '+path);
  return responses.get(path);
 };
 const readFile=path=>Buffer.from(fixtureSkill(path.match(/douyin-leadgen-(10[1-4])\/SKILL.md$/)[1]));
 return {...runs[0],runs,release,gate,requests,args:{sha,targets:{[target]:{definitions}},runIds,acceptanceTaskIds,readFile,request}};
}
test('预发归档与本次冻结目标精确一致时，真实业务验收可准入',async()=>{
 const f=fullSkillFixture({revision:'b'.repeat(40)});
 assert.equal((await verifyBusinessAdmission(f.args)).runs.length,3);
});
test('同机不同运行不能拼接历史发布与观测',async()=>{
 const f=fullSkillFixture(),old={...f.release,id:'old'};
 const b=f.runs[1].binding;
 b.release_id=old.id;b.observation_id='old-obs';
 f.runs[1].reconciliation.release_id=old.id;
 f.runs[1].task.result.workflow_control.envelope.definition={...b};
 const read=f.args.request;
 f.args.request=async path=>{
  if(path==='/api/brain/releases/old')return {release:old};
  if(path==='/api/brain/releases/old/gate')return {...f.gate,release_id:old.id,current_observation_id:b.observation_id};
  return read(path);
 };
 await assert.rejects(verifyBusinessAdmission(f.args),/混用/);
});
test('目标以已部署 payload 提供时，合法历史档案必须与冻结组件一致',async()=>{
 const f=fullSkillFixture({revision:'b'.repeat(40)});
 const target=f.args.targets['xian-m4'];
 target.definitions=structuredClone(f.release.payload);
 assert.equal((await verifyBusinessAdmission(f.args)).runs.length,3);
 target.definitions.components.pop();
 await assert.rejects(verifyBusinessAdmission(f.args),/组件/);
});
test('另一合法归档即使自带完整一致的定义和清单也不能覆盖本次固定目标',async()=>{
 const f=fullSkillFixture({revision:'b'.repeat(40)});
 f.release.payload=fullSkillFixture({revision:'c'.repeat(40)}).release.payload;
 sign(f.release);f.gate.manifest_sha256=f.release.manifest_sha256;
 await assert.rejects(verifyBusinessAdmission(f.args),/组件/);
});
for(const [label,change]of [
 ['额外组件',f=>f.release.payload.components.push({...f.release.payload.components[0],path:'extra'})],
 ['漏组件',f=>f.release.payload.components.shift()],
 ['额外冻结活动',f=>f.release.payload.activities.push({...f.release.payload.activities[0],id:'extra'})],
 ['工作流来源漂移',f=>f.release.payload.workflows[0].source_path='other'],
 ['活动版本漂移',f=>f.release.payload.activities[0].id='old'],
 ['缺验真',f=>delete f.release.payload.verification],
 ['部署摘要错误',f=>f.gate.manifest_sha256='f'.repeat(64)],
 ['缺部署摘要',f=>delete f.gate.manifest_sha256],
 ['缺部署',f=>f.gate.deployed=false],
 ['缺观测',f=>delete f.gate.current_observation_id],
 ['观测未匹配',f=>f.gate.actual_matches=false],
 ['错观测',f=>f.gate.current_observation_id='old'],
 ['目标机器不符',f=>f.release.target='mmv'],
 ['跨运行混用观测',f=>f.runs[1].binding.observation_id='old'],
])test('拒绝与本次冻结目标不符的业务运行 '+label,async()=>{
 const f=fullSkillFixture();
 change(f);
 const previous=f.release.manifest_sha256;
 sign(f.release);
 if(f.gate.manifest_sha256===previous)f.gate.manifest_sha256=f.release.manifest_sha256;
 await assert.rejects(verifyBusinessAdmission(f.args));
});
test('同候选SHA真实完整业务对账准入；全程只读Brain',async()=>{
 const f=fullSkillFixture();const result=await verifyBusinessAdmission(f.args);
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
 const f=fullSkillFixture();change(f);
 await assert.rejects(verifyBusinessAdmission(f.args));
});
test('空清单和任意本地PASS没有生产准入效果',async()=>{
 await assert.rejects(verifyBusinessAdmission({...fullSkillFixture().args,runIds:[],request:async()=>({verdict:'PASS'})}));
});
test('共享Commander由真实业务run覆盖；Activity绿但独立核验未结束不能晋级',async()=>{
 const {args,task,release,gate}=fullSkillFixture({target:'mmv'});
 assert.equal((await verifyBusinessAdmission(args)).runs.length,3,'不要求伪造shared协议独立run');
 task.result.workflow_control.phase='awaiting_verify';await assert.rejects(verifyBusinessAdmission(args),/独立验收/);
 task.result.workflow_control.phase='final';release.payload.components.shift();sign(release);gate.manifest_sha256=release.manifest_sha256;
 await assert.rejects(verifyBusinessAdmission(args),/组件|共享Commander/);
});

for(const [label,change]of [
 ['缺独立报告',f=>delete f.args.acceptanceTaskIds],
 ['错误run',f=>f.verification.run_id='other'],
 ['错误源码SHA',f=>f.verification.source_commit='b'.repeat(40)],
 ['错误Skill摘要',f=>f.verification.skill.sha256='b'.repeat(64)],
 ['错误验收定义摘要',f=>f.verification.acceptance_definition_sha256='b'.repeat(64)],
 ['错误release',f=>f.task.result.workflow_control.envelope.definition.release_id='other'],
 ['错误binding',f=>f.verification.run_binding_id='other'],
 ['空断言',f=>f.verification.assertions=[]],
 ['部分断言',f=>f.verification.assertions.pop()],
 ['重复断言',f=>f.verification.assertions[1]=f.verification.assertions[0]],
 ['无逐项证据',f=>f.verification.assertions[0].evidence=[]],
 ['FAIL',f=>f.verification.verdict='FAIL'],
 ['unknown',f=>f.verification.assertions[0].pass='unknown'],
 ['partial',f=>f.verification.scope='partial'],
 ['未终态',f=>f.task.status='in_progress'],
 ['缺固定Skill源',f=>delete f.args.readFile],
 ['输入筛选改变',f=>f.execution.payload.inputs.location='unlimited'],
 ['原执行任务未关联run',f=>delete f.execution.result.run_id],
 ['验收任务冒充执行任务',f=>f.verification.execution_task_id=f.task.id],
 ['缺任务范围断言',f=>f.verification.assertions.pop()],
 ['未覆盖全部Skill断言',f=>f.verification.assertions.splice(0,1)],
 ['未知Skill结构',f=>f.args.readFile=()=>Buffer.from('# 没有验收定义')],
])test('旧native pass必须拒绝完整Skill验收异常：'+label,async()=>{
 const f=fullSkillFixture();change(f);await assert.rejects(verifyBusinessAdmission(f.args),/独立|Skill/);
});
test('精确同run完整Skill独立终态报告可准入，实际GET而非调用方PASS',async()=>{
 const f=fullSkillFixture();const result=await verifyBusinessAdmission(f.args);
 assert.equal(result.runs[0].acceptance_task_id,f.task.id);
 assert.match(result.runs[0].acceptance_report_sha256,/^[a-f0-9]{64}$/);
});

test('输入摘要排除合法heartbeat/进度，原执行任务不允许换run',async()=>{
 const f=fullSkillFixture();Object.assign(f.execution,{driver_heartbeat_at:'later',status:'completed'});f.execution.payload.progress='later';
 assert.equal((await verifyBusinessAdmission(f.args)).runs[0].execution_task_id,f.execution.id);
 f.execution.result.run_id='another';await assert.rejects(verifyBusinessAdmission(f.args),/真实关联/);
});
test('规范章节必须完整，额外授权和接手要求进入冻结断言，来源链接不充数',async()=>{
 const {skillAcceptanceDefinition}=await import('../deployment-skill-acceptance.mjs');
 const {fixtureSkill}=await import('./fixtures/full-skill-acceptance.mjs');
 const base=fixtureSkill(102),extra='\n## 单Activity受控接手\n\n未触发需证据；已触发须原owner交接。\n\n## 复用已有Skill\n\n旧方法不能冒充本版完整成功。\n';
 const d=skillAcceptanceDefinition('douyin_video_processing',()=>Buffer.from(base+extra));
 assert.ok(d.checks.some(c=>c.section==='冻结来源绑定'));
 assert.ok(d.checks.some(c=>c.text==='未触发需证据；已触发须原owner交接。'));
 assert.ok(d.checks.some(c=>c.text==='旧方法不能冒充本版完整成功。'));
 for(const bad of [base.replace('## 执行','## 未知结构'),base.replace('## 冻结来源绑定\n\n保持原来源。',''),base.replace('2. 真实持久读回。','3. 真实持久读回。')])assert.throws(()=>skillAcceptanceDefinition('douyin_video_processing',()=>Buffer.from(bad)),/Skill/);
});

for(const [field,value]of [['send_authorized',true],['publication_authorized',true],['video_limit',3],['device_serial','other-device'],['line','other-company'],['candidate_sha','b'.repeat(40)],['workflow_key','douyin_lead_outreach']])test('真实b8请求字段变化令旧报告失效：'+field,async()=>{
 const f=fullSkillFixture();f.execution.payload={line:'jinuo',device_serial:'real-device',video_limit:2,send_authorized:false,publication_authorized:false,candidate_sha:sha,workflow_key:'douyin_video_processing'};
 // 此处只先取得旧实现会使用的摘要，证明改真实字段后仍放行的漏洞；修复后改用全部请求值。
 const {executionTaskScope}=await import('../deployment-skill-acceptance.mjs');
 const hash=x=>createHash('sha256').update(JSON.stringify(x,(_,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a.localeCompare(b))):v)).digest('hex');
 f.verification.task_scope_sha256=hash(executionTaskScope(f.execution));
 f.execution.payload[field]=value;
 await assert.rejects(verifyBusinessAdmission(f.args),/输入\/授权已变化/);
});

for(const status of ['in_progress','blocked','failed'])test('原执行任务'+status+'不能凭独立报告先行放行',async()=>{
 const f=fullSkillFixture();f.execution.status=status;await assert.rejects(verifyBusinessAdmission(f.args),/原执行任务/);
});

for(const [label,change]of [
 ['missing',f=>f.verification.missing=['缺同城证据']],
 ['overreach',f=>f.verification.overreach='存在未授权发送'],
 ['unknown',f=>f.verification.assertions[0].result='unknown'],
 ['partial',f=>f.verification.assertions[0].status='partial'],
 ['缺missing',f=>delete f.verification.missing],
 ['缺overreach',f=>delete f.verification.overreach],
])test('完整Skill PASS不允许矛盾报告：'+label,async()=>{const f=fullSkillFixture();change(f);await assert.rejects(verifyBusinessAdmission(f.args),/独立验收/);});

test('两个runtime摘要同时缺失不能以undefined相等通过完整Skill验收',async()=>{
 const f=fullSkillFixture();delete f.binding.runtime_snapshot_sha256;delete f.task.result.workflow_control.envelope.definition.runtime_snapshot_sha256;
 await assert.rejects(verifyBusinessAdmission(f.args),/运行字节身份/);
});


// 使用已由固定中央源安装器核验的真实四份原文，禁止只测自造的合规文本。
test('固定Workflow索引验收逐Activity正文及支持文件，不把目录冒充完整方法',async()=>{
 const {readFileSync}=await import('node:fs');const {skillAcceptanceDefinition}=await import('../deployment-skill-acceptance.mjs');
 const read=path=>readFileSync(new URL('../../../'+path,import.meta.url));
 for(const [key,n]of Object.entries({douyin_video_discovery:101,douyin_video_processing:102,douyin_comment_scoring:103,douyin_lead_outreach:104})){
  const d=skillAcceptanceDefinition(key,read);assert.equal(d.workflow_key,key);assert.ok(d.checks.length>0);
  assert.equal(d.skill.activities.length,n===101?3:n===102?5:n===103?2:4);assert.ok(d.skill.activities.every(a=>a.sha256.length===64&&d.checks.some(c=>c.section===a.activity_ref+'/现场执行')));assert.ok(d.checks.some(c=>c.section.endsWith('/成功条件')));
  const foundation=read(d.skill.path).toString().match(/^## 通用底座 1\.0\n([\s\S]*?)(?=^## )/m)[1];
  assert.deepEqual(d.checks.filter(c=>c.section==='Workflow/通用底座 1.0').map(c=>c.text),foundation.trim().split(/\n\s*\n/).map(s=>s.trim()));
  for(const activity of d.skill.activities){
   const direct=read(activity.path).toString().match(/^## 通用底座 1\.0 直连设备\n([\s\S]*?)(?=^## )/m);
   if(direct)assert.deepEqual(d.checks.filter(c=>c.section===activity.activity_ref+'/通用底座 1.0 直连设备').map(c=>c.text),direct[1].trim().split(/\n\s*\n/).map(s=>s.trim()));
  }
  if(n!==104){const raw=read(`services/phone-adb-controller/skills/douyin-leadgen-${n}/SKILL.md`).toString().match(/^## 工作流之间的异步交接\n([\s\S]*?)(?=^## )/m)[1];assert.deepEqual(d.checks.filter(c=>c.section==='Workflow/工作流之间的异步交接').map(c=>c.text),raw.trim().split(/\n\s*\n/).map(s=>s.trim()),'异步放行原文逐段完整保留');}
 }
});
test('公开原生方法按本单现场预检、收尾并独立读回',async()=>{
 const {readFileSync}=await import('node:fs');
 const {skillAcceptanceDefinition}=await import('../deployment-skill-acceptance.mjs');
 const key='douyin_video_processing';
 const read=path=>readFileSync(new URL('../../../'+path,import.meta.url));
 const d=skillAcceptanceDefinition(key,read);
 const checks=(activity,heading)=>d.checks.filter(c=>c.section===key+'.'+activity+'/'+heading).map(c=>c.text);
 const preflight=d.skill.activities.find(a=>a.activity_ref===key+'.preflight').path;
 const cleanup=d.skill.activities.find(a=>a.activity_ref===key+'.cleanup').path;
 assert.ok(checks('preflight','操作').some(text=>text.includes('取得共享设备使用权')));
 assert.ok(checks('preflight','现场执行').some(text=>text.includes('uiautomator')&&text.includes('screencap')));
 assert.ok(checks('cleanup','操作').some(text=>text.includes('中央 CAS')&&text.includes('分别独立读回')));
 assert.deepEqual(checks('cleanup','已注册旧版'),[]);
 for(const [path,from,to] of [
   [preflight,'<!-- agent-recovery-policy -->','<!-- unknown-recovery-policy -->'],
   [preflight,'"max_additional_turns":1','"max_additional_turns":99'],
   [preflight,'### 取得共享设备使用权','#### 结构未知'],
   [cleanup,'## 操作','## 成功条件'],
   [cleanup,'## 操作','## 未知收尾'],
 ])assert.throws(()=>skillAcceptanceDefinition(key,p=>p===path?Buffer.from(read(p).toString().replace(from,to)):read(p)),/未知|规范段落/);
});

test('纯音频原件与百炼回执进入验收，拒绝重复、空子节或错误层级',async()=>{
 const {readFileSync}=await import('node:fs');const {skillAcceptanceDefinition}=await import('../deployment-skill-acceptance.mjs');
 const key='douyin_video_processing',path='services/phone-adb-controller/skills/douyin-leadgen-activity-102-qualification/SKILL.md';
 const read=name=>readFileSync(new URL('../../../'+name,import.meta.url));
 const skill=read(path).toString();
 const controls=definition=>definition.checks.filter(c=>c.section===key+'.qualification/通用底座 1.0 直连设备');
 const captured=controls(skillAcceptanceDefinition(key,read));
 const body=captured.map(c=>c.text).join('\n');
 assert.doesNotMatch(body,/"operation"\s*:\s*"(?:capture_audio_original|asr)"/);
 const evidence=captured.find(c=>['recording_path','audio_path','duration_seconds'].every(field=>c.text.includes(field)));
 assert.ok(evidence,'原音频、WAV 与时长须进入同一证据清单');
 assert.match(evidence.text,/audio_sha256/);
 assert.match(evidence.text,/绑定 Task\/run、VID、租约/);
 assert.match(evidence.text,/无视频流/);
 assert.ok(captured.some(c=>['百炼','request_id','原始回执','Task/run、VID 与原动作','已核 WAV 摘要','关联音频与动作身份'].every(field=>c.text.includes(field))),'百炼原回执须能通过 WAV 摘要关联本单和本轮音频');
 assert.match(body,/\btranscript\b/);
 const heading='### 影音证据';
 const nested=skill.replace(evidence.text,heading+'\n\n'+evidence.text);
 assert.notEqual(nested,skill);
 const check=body=>skillAcceptanceDefinition(key,name=>name===path?Buffer.from(body):read(name));
 assert.ok(controls(check(nested)).some(c=>c.text===heading));
 for(const malformed of [
  nested.replace(heading,'#### 影音证据'),
  nested.replace(heading,heading+'\n\n'+heading),
  nested.replace(heading,heading+'\n\n### 新子节'),
  nested.replace(heading,'### '),
 ])assert.throws(()=>check(malformed),/规范段落为空或结构未知/);
});

test('Workflow索引和Activity未知标题、错版本或缺文件均拒绝，真实方法变更改变验收摘要',async()=>{
 const {readFileSync}=await import('node:fs');const {skillAcceptanceDefinition}=await import('../deployment-skill-acceptance.mjs');
 const key='douyin_comment_scoring',base='services/phone-adb-controller/skills/',method=base+'douyin-leadgen-activity-103-scoring/SKILL.md';
 const read=path=>readFileSync(new URL('../../../'+path,import.meta.url));const original=skillAcceptanceDefinition(key,read);
 assert.throws(()=>skillAcceptanceDefinition(key,path=>path===method?Buffer.from(read(path).toString().replace('## 成功条件\n','## 未声明验收\n')):read(path)),/未知或重复/);
 assert.throws(()=>skillAcceptanceDefinition(key,path=>path===method?Buffer.from(read(path).toString().replace(/^  version: \S+$/m,'  version: 9.9.9')):read(path)),/版本不符/);
 assert.throws(()=>skillAcceptanceDefinition(key,path=>{if(path===method)throw Error('fixed source missing');return read(path);}),/fixed source missing/);
 const manifest='services/phone-adb-controller/skills/douyin-leadgen-103/references/activity-methods.json';
 assert.throws(()=>skillAcceptanceDefinition(key,path=>{if(path!==manifest)return read(path);const m=JSON.parse(read(path));m.activities.pop();return Buffer.from(JSON.stringify(m));}),/范围不一致/);
 assert.throws(()=>skillAcceptanceDefinition(key,path=>{if(path!==manifest)return read(path);const m=JSON.parse(read(path));m.activities[0].activity_ref='douyin_video_processing.scoring';return Buffer.from(JSON.stringify(m));}),/所属Workflow不符/);
 const changed=skillAcceptanceDefinition(key,path=>path===method?Buffer.from(read(path).toString().replace('## 成功条件\n','## 成功条件\n\n新增可观察要求。\n')):read(path));
 assert.notEqual(digest(changed),digest(original));assert.notEqual(changed.skill.activities[0].sha256,original.skill.activities[0].sha256);
});

// 历史方法原件版本与现版目录不同。只在该输入夹具中将索引与清单绑定回同一旧版本。
async function historicalAcceptanceCase(number, key, name) {
 const {readFileSync}=await import('node:fs');
 const {historicalLeadgenText}=await import('./fixtures/historical-leadgen-contract.mjs');
 const {skillAcceptanceDefinition}=await import('../deployment-skill-acceptance.mjs');
 const prefix='services/phone-adb-controller/skills/',method=prefix+name+'/SKILL.md';
 const index=prefix+'douyin-leadgen-'+number+'/SKILL.md',manifest=index.replace('SKILL.md','references/activity-methods.json');
 const raw=historicalLeadgenText(method), oldVersion=raw.match(/^  version: (\S+)$/m)[1];
 const read=path=>readFileSync(new URL('../../../'+path,import.meta.url));
 const check=body=>skillAcceptanceDefinition(key,path=>{
  if(path===method)return Buffer.from(body);
  if(path===index)return Buffer.from(read(path).toString().split('\n').map(line=>
   line.includes('](../'+name+'/SKILL.md)')?line.replace(/`[0-9]+\.[0-9]+\.[0-9]+` \|$/,'`'+oldVersion+'` |'):line).join('\n'));
  if(path===manifest){const obj=JSON.parse(read(path));obj.activities.find(a=>a.skill_name===name).skill_version=oldVersion;return Buffer.from(JSON.stringify(obj));}
  return read(path);
 });
 return {raw,check};
}

test('101逐VID证据段完整纳入验收，并保留历史版本及未知标题校验',async()=>{
 const {raw,check}=await historicalAcceptanceCase('101','douyin_video_discovery','douyin-leadgen-activity-101-collect-videos');
 const section='逐VID交付与证据索引', body=['逐视频留取本轮的原件。','按原件独立核对视频身份。'];
 assert.ok(!check(raw).checks.some(c=>c.section.endsWith('/'+section)));
 const extended=raw.replace('## 成功条件','## '+section+'\n\n'+body.join('\n\n')+'\n\n## 成功条件');
 assert.deepEqual(check(extended).checks.filter(c=>c.section==='douyin_video_discovery.collect_videos/'+section).map(c=>c.text),body);
 assert.throws(()=>check(extended.replace('## '+section,'## 未声明证据段')),/未知或重复/);
});

test('判重来源分支标题新旧恰一且正文完整进入验收，双标题或缺标题仍拒绝',async()=>{
 const {raw,check}=await historicalAcceptanceCase('102','douyin_video_processing','douyin-leadgen-activity-102-dedup');
 const legacy='明示producer交接',source=raw.match(/^## 明示producer交接\n([\s\S]*?)(?=^## )/m)[1];
 for(const heading of ['来源证明与认领分支',legacy]){
  const result=check(raw.replace('## '+legacy,'## '+heading));
  assert.deepEqual(result.checks.filter(c=>c.section==='douyin_video_processing.dedup/'+heading).map(c=>c.text),source.trim().split(/\n\s*\n/).map(s=>s.trim()));
 }
 for(const replacement of ['## 未声明来源分支\n','## 来源证明与认领分支\n\n额外段落。\n\n## '+legacy+'\n','## '+legacy+'\n\n重复段落。\n\n## '+legacy+'\n','']){
  assert.throws(()=>check(raw.replace('## '+legacy+'\n',replacement)),/未知或重复/);
 }
 assert.throws(()=>check(raw.replace(source,'\n')),/规范段落为空/);
});

test('有宿主声明的方法逐段提取合同；未知、重复、空段拒绝，旧结构仍可读',async()=>{
 const {readFileSync}=await import('node:fs');const {skillAcceptanceDefinition}=await import('../deployment-skill-acceptance.mjs');
 const read=path=>readFileSync(new URL('../../../'+path,import.meta.url));
 for(const [key,n]of Object.entries({douyin_video_discovery:101,douyin_video_processing:102,douyin_comment_scoring:103,douyin_lead_outreach:104})){
  const result=skillAcceptanceDefinition(key,read),index=`services/phone-adb-controller/skills/douyin-leadgen-${n}/SKILL.md`;
  for(const path of [index,...result.skill.activities.map(a=>a.path)]){
   const original=read(path).toString(),section='合同、执行提案与独立验收';
   if(!original.includes('## '+section+'\n')){
    assert.ok(original.includes('<!-- agent-recovery-policy -->'));
    assert.ok(!original.includes('## 宿主恢复能力声明'));
    continue;
   }
   const prefix=path===index?'Workflow':result.skill.activities.find(a=>a.path===path).activity_ref;
   assert.ok(result.checks.some(c=>c.section===prefix+'/'+section&&c.text.includes('Contract')));
   assert.ok(result.checks.some(c=>c.section===prefix+'/宿主恢复能力声明'));
   for(const replacement of ['## 未知合同声明\n','## '+section+'\n\n重复。\n\n## '+section+'\n']){
    assert.throws(()=>skillAcceptanceDefinition(key,p=>p===path?Buffer.from(original.replace('## '+section+'\n',replacement)):read(p)),/未知或重复/);
   }
   assert.throws(()=>skillAcceptanceDefinition(key,p=>p===path?Buffer.from(original.replace(/(^## 合同、执行提案与独立验收\n)[\s\S]*?(?=^## )/m,'$1\n')):read(p)),/规范段落为空/);
  }
  const legacy=skillAcceptanceDefinition(key,p=>{
   const raw=read(p);if(!p.endsWith('/SKILL.md'))return raw;
   return Buffer.from(raw.toString().replace(/^## 合同、执行提案与独立验收\n[\s\S]*?(?=^## )/m,'').replace('## 宿主恢复能力声明\n',p===index?'## 历史宿主兼容声明\n':'## 宿主恢复声明\n'));
  });assert.ok(legacy.checks.length>0);
 }
});

test('历史合同归档在未安装第三方依赖的发布预检中仍可独立读取',async t=>{
 const {mkdtempSync,copyFileSync,rmSync}=await import('node:fs');
 const {tmpdir}=await import('node:os');
 const {join}=await import('node:path');
 const {pathToFileURL}=await import('node:url');
 const dir=mkdtempSync(join(tmpdir(),'leadgen-fixtures-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const names=['contract.mjs',...['c3de','8a111'].flatMap(id=>[id+'.json.gz',id+'.provenance.json'])];
 for(const name of names)copyFileSync(new URL('./fixtures/historical-leadgen-'+name,import.meta.url),join(dir,'historical-leadgen-'+name));
 const fixture=await import(pathToFileURL(join(dir,'historical-leadgen-contract.mjs')).href);
 assert.match(fixture.historicalContract('douyin_video_processing'),/douyin_video_processing/);
 assert.match(fixture.archivedRecordContract('douyin_comment_scoring'),/record_stores:/);
});

test('Python 围栏内的注释原样进入验收，围栏外标题和未闭合围栏仍拒绝',async()=>{
 const {readFileSync}=await import('node:fs');
 const {skillAcceptanceDefinition}=await import('../deployment-skill-acceptance.mjs');
 const read=path=>readFileSync(new URL('../../../'+path,import.meta.url));
 const check=snippet=>skillAcceptanceDefinition('douyin_video_processing',path=>{
  const data=read(path);
  return path.endsWith('/douyin-leadgen-activity-102-collection/SKILL.md')
   ?Buffer.from(data.toString().replace('## 现场执行\n','## 现场执行\n'+snippet+'\n')):data;
 });
 const code='```python\n# sample comment\nprint(1)\n```';
 assert.ok(check(code).checks.some(c=>c.text.includes(code)));
 for(const bad of [code+'\n# 非法标题','# 非法标题\n'+code,code.slice(0,-3),code+'\n## 现场执行\n重复'])
  assert.throws(()=>check(bad),/规范段落|围栏/);
});
