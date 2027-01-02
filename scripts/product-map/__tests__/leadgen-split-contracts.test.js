import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {parse} from 'yaml';
import {historicalContract} from '../../../services/phone-adb-controller/__tests__/fixtures/historical-leadgen-contract.mjs';
import {loadContractsFromDisk,validateContracts,assemble} from '../contracts-lib.mjs';
import {workflowSources} from '../foundation-host-bindings.mjs';
import {planFor} from '../wf-plan.mjs';
const keys=['douyin_video_discovery','douyin_video_processing','douyin_comment_scoring','douyin_lead_outreach'];
const {revision:rollbackRevision}=JSON.parse(readFileSync('product-map/contracts/variants/douyin_lead_outreach.rollback.json'));
const rollback=workflowSources(process.cwd(),path=>execFileSync('git',['--no-replace-objects','show',rollbackRevision+':'+path]),rollbackRevision);
const current=workflowSources(process.cwd(),readFileSync);
const rollbackRoot=mkdtempSync(join(tmpdir(),'outreach-rollback-'));
test.after(()=>rmSync(rollbackRoot,{recursive:true,force:true}));
const tree=execFileSync('git',['--no-replace-objects','archive',rollbackRevision,'product-map/contracts',
 'services/phone-adb-controller/checks','services/phone-adb-controller/workflow-result.sh'],
 {maxBuffer:16*1024*1024});
execFileSync('tar',['-xf','-','-C',rollbackRoot],{input:tree});
function withFourStepOutreach(){
 const ctx=loadContractsFromDisk(rollbackRoot);
 assert.deepEqual(ctx.contracts.douyin_lead_outreach.activities.map(a=>a.key),['preflight','send_dm','write_back','cleanup']);
 return ctx;
}
function deliverySources(){
 const {contracts}=loadContractsFromDisk();
 const original=withFourStepOutreach();
 return key=>key===keys[3]
  ?{doc:original.contracts[key],read:rollback.read}
  :{doc:contracts[key],read:current.read};
}
const historical=key=>parse(historicalContract(key));
const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');
const registeredAdapter='services/phone-adb-controller/registered-activity/adapter.mjs';
const previousRelease='b2bcc5971100644a1524a5c909453097fbf280cc';
const archivedFile=path=>execFileSync('git',['show',previousRelease+':'+path]);
function frozenWorkflow(doc,read=readFileSync) {
 const ref=doc.runtime.profile_ref;
 const bytes=read(ref.path);
 assert.equal(ref.digest,'sha256:'+sha256(bytes),ref.path);
 return JSON.parse(bytes);
}
function declares(text,requirements) {
 for(const requirement of requirements)assert.match(text,requirement);
}
const discoveryRefs=['activity-methods.json','authorization.md','exceptions.md','cleanup.md','verification.md'];
function checkDiscoveryDelivery(profile,read,checkOmissions=false) {
 const {workflow_skill,support_files}=profile.workflow_agent;
 const files=discoveryRefs.map(name=>workflow_skill.replace('SKILL.md','references/'+name));
 assert.deepEqual(support_files,files);
 const text=read(workflow_skill).toString();
 assert.deepEqual(parse(text.split('---\n')[1]).metadata.support_files,files);
 for(const file of files){
  assert.ok(text.includes(']('+file.slice(workflow_skill.lastIndexOf('/')+1)+')'),file);
  assert.equal(profile.files[file],sha256(read(file)),file);
 }
 const reference=name=>read(files[discoveryRefs.indexOf(name)]).toString();
 const verification=reference('verification.md');
 const exceptions=reference('exceptions.md');
 const mainClauses=[
  '从 `workflow-run-input.json` 核 Task、run、业务输入、`deadline_ms`、`cleanup_deadline_ms`',
  '`fork_turns=none` 逐项启动子 Agent，传该活动的 Skill 绝对路径、冻结输入路径、两条截止、权限、前序真实交件与原件引用',
  '等交件事件或异常，在最早租约到期或截止前介入','每步按原件核交件再推进',
  '仅授权子线程在租户、公司、业务线和目标范围内参数化读写',
  '只计本轮提交且独立读回的新增','核实三份定稿，把本版核验标准和报告规则交独立读回线程',
  '在工作目录写 `workflow-result.json`，用原 `task_id`、`run_id` 及 `status`、`summary`、`evidence`、`deliveries`',
  '只有全部活动交件、业务和收尾均通过且宿主对本版返回 PASS 才报 `completed`',
  '`deliveries[].activity_key` 逐字取 `activities[].key` 短名',
  '每项只交已核实的真实输出','空 `outputs` 不进入 `deliveries`',
 ];
 const proofClauses=[
  '主 Agent 从本任务受管回执','接收时按该定义逐份核对原件',
  '三份交件均符合合同且 `outputs` 非空，主 Agent 按 `scope` 顺序读回预检、采集、收尾定稿原件',
  '子线程独立重读本版全部交件，重新只读查询获准上游',
 ];
 const actionClauses=[
  '由获授权的子 Agent 执行业务写入','核验参数化读写范围绑定租户、公司、业务线及目标，要求提交回执与独立读回',
 ];
 const sections=[[text,mainClauses],[verification,proofClauses],[exceptions,actionClauses]];
 const check=content=>{
  for(const [i,[,clauses]] of sections.entries())
   for(const clause of clauses)assert.ok(content[i].includes(clause),clause);
 };
 const originals=sections.map(([body])=>body);
 check(originals);
 if(checkOmissions)for(const [i,[,clauses]] of sections.entries()){
  for(const clause of clauses){
   const misplaced=originals.map((body,j)=>i===j?body.replace(clause,''):body+clause);
   assert.throws(()=>check(misplaced),assert.AssertionError,clause);
  }
 }
}

const deliveryRefs={
 douyin_video_processing:['inputs','leases','verification','qualification','handoff','receipt'],
 douyin_comment_scoring:['inputs','sources','receipt','verification','handoff'],
};
function deliveryFiles(key,text,profile,read,checkOmissions=false){
 const {workflow_skill,support_files}=profile.workflow_agent;
 const roles=deliveryRefs[key]??[];
 const names=['activity-methods.json',...roles.map(role=>role+'.md')];
 const paths=names.map(name=>workflow_skill.replace('SKILL.md','references/'+name));
 assert.deepEqual(support_files,paths);
 if(!roles.length)return {main:text};
 assert.deepEqual(parse(text.split('---\n')[1]).metadata.support_files,paths);
 const links=body=>Array.from(body.matchAll(/\[[^\]\n]+\]\(references\/([a-z-]+\.(?:json|md))\)/g),m=>m[1]).sort();
 const checkLinks=body=>assert.deepEqual(links(body),[...names].sort(),key);
 checkLinks(text);
 const files={main:text};
 for(const [i,path] of paths.entries()){
  const bytes=read(path);
  assert.equal(sha256(bytes),profile.files[path],path);
  if(i)files[roles[i-1]]=bytes.toString();
  if(checkOmissions){
   const link='](references/'+names[i]+')';
   assert.throws(()=>checkLinks(text.replace(link,']')),assert.AssertionError);
   assert.throws(()=>checkLinks(text.replace(link,'](references/'+names[(i+1)%names.length]+')')),assert.AssertionError);
  }
 }
 return files;
}

function checkWorkflowDelivery(key,files) {
 const text=files.main;
 const scoring=key==='douyin_comment_scoring';
 const sources=scoring?files.sources:text;
 const receipt=scoring?files.receipt:text;
 assert.match(sources,/fork_turns=none`.*(?:Activity (?:的 )?|对应 )Skill 绝对路径.*前序真实交件/);
 assert.match(receipt,/`outputs` 为该 Activity Skill 实际交回、主 Agent 已核实的对象/);
 declares(text,[
  /主 Agent 在(?:全部)?必要 Activity 和收尾完成后提交/,
  /workflow-result\.json.*task_id.*run_id.*status.*summary.*evidence.*deliveries/,
 ]);
 if(key==='douyin_lead_outreach'){
  assert.match(text,/每个已完成的 Activity 在 `deliveries` 中交一项/);
 }else{
  declares(receipt,[
   /每个已完成且有非空输出的 Activity 在 `deliveries` 中交一项/,
   /空 `outputs` 不进入 `deliveries`/,
  ]);
 }
 if(key==='douyin_video_processing'){
  declares(text,[
   /主 Agent 只读本单冻结的 Workflow Skill、活动索引、合同与运行输入/,
   /由调用者提供真实Task\/run、公司\/租户\/line、冻结公司配置与原政策、处理范围\/数量\/截止/,
   /workflow-run-input\.json` 绝对路径、`run\.deadline_ms`、`run\.cleanup_deadline_ms`/,
   /主 Agent 独立核验权限与交件/,/业务读写只交获授权的子 Agent/,
   /条件提交回执与同租户正本的独立读回/,
  ]);
  assert.match(files.handoff,/主 Agent 逐条核实提交回执、PG 独立读回和身份原件/);
 }else{
  declares(sources,[
   /workflow-run-input\.json.*(?:本次任务、运行编号、输入和截止|原 Task、run、业务入参和截止|本次 Task\/run、冻结输入、截止)/,
   /冻结输入文件路径、两条绝对截止、上一步回执|冻结输入路径、业务与清理截止/,
  ]);
  declares(text,[
   /`run\.deadline_ms` 和 `run\.cleanup_deadline_ms` 为限/,
   /由获授权的子 Agent 执行业务写入/,/要求提交回执与独立读回/,
  ]);
  if(scoring){
   assert.match(files.inputs,/委派后等交件事件或异常通知/);
   assert.match(text,/交件后按原件和同租户正本独立核验/);
   assert.match(sources,/主 Agent 核实际返回和原件再启动下一项/);
  }else{
   assert.match(text,/主 Agent 等待交件事件[^。]*按原件和同租户正本独立核验/);
  }
 }
}

test('四条发行缺任一交件证据或截止时均拒绝，其他段落不能代替',()=>{
 const source=deliverySources();
 for(const key of keys){
  const {doc,read}=source(key);
  const {profile}=frozenWorkflow(doc,read);
  if(key==='douyin_video_discovery'){
   checkDiscoveryDelivery(profile,read,true);
   continue;
  }
  const text=read(profile.workflow_agent.workflow_skill).toString();
  const files=deliveryFiles(key,text,profile,read,true);
  checkWorkflowDelivery(key,files);
  const deliveryClauses=key==='douyin_lead_outreach'
   ?['每个已完成的 Activity']
   :['且有非空输出','空 `outputs` 不进入 `deliveries`'];
  deliveryClauses.push('实际交回','主 Agent 已核实的对象');
  const required={main:['run.deadline_ms','run.cleanup_deadline_ms']};
  if(key==='douyin_video_processing'){
   required.main.push(...deliveryClauses,'主 Agent 独立核验权限与交件','业务读写只交获授权的子 Agent','条件提交回执','同租户正本的独立读回');
   required.handoff=['逐条核实提交回执'];
  }else{
   required.main.push('由获授权的子 Agent 执行业务写入','要求提交回执','与独立读回');
   if(key==='douyin_comment_scoring'){
    required.receipt=deliveryClauses;
    required.inputs=['委派后等交件事件'];
    required.sources=['主 Agent 核实际返回和原件','冻结输入文件路径'];
    required.main.push('交件后按原件和同租户正本独立核验');
   }else required.main.push(...deliveryClauses,'主 Agent 等待交件事件','按原件和同租户正本独立核验');
  }
  for(const [role,clauses] of Object.entries(required))for(const clause of clauses){
   const incomplete=files[role].replace(clause,'');
   assert.notEqual(incomplete,files[role],key+' '+clause);
   const misplaced={...files,[role]:incomplete};
   if(role!=='main')misplaced.main+='\n'+clause;
   assert.throws(()=>checkWorkflowDelivery(key,misplaced),assert.AssertionError,key+' '+clause);
  }

 }
});

test('四条发行保留原四步回退，默认 104 仅按只读目录交接预检、收尾',()=>{
 const ctx=loadContractsFromDisk();assert.deepEqual(validateContracts(ctx),[]);
 const expected=new Set(ctx.contracts.keyword_acquisition.activities.flatMap(a=>a.steps.map(s=>s.key)));
 const original=withFourStepOutreach();
 const actual=new Set(keys.flatMap(k=>assemble(original,k).activities.flatMap(a=>a.steps.map(s=>s.key))));
 for(const key of expected)assert.ok(actual.has(key),`旧步骤消失：${key}`);
 for(const [source,key,{read,pins}] of [...keys.map(key=>[ctx,key,current]),[original,keys[3],rollback]]){
  const doc=source.contracts[key],plan=planFor(source,key);
  assert.equal(doc.capability,'keyword_acquisition');assert.equal(plan.ok,false);
  assert.match(plan.errors.join('\n'),/FOUNDATION_API_ONLY/);
  const {profile,contract}=frozenWorkflow(doc,read);
  assert.deepEqual(Object.keys(profile).sort(),['commander','files','skill_runtime','skill_source','workflow_agent']);
  assert.deepEqual(profile.skill_source,{
   repository:'perfectuser21/zenithjoy-skills',revision:pins[key],
  });
  const workflowSkill=read(profile.workflow_agent.workflow_skill).toString();
  assert.equal(profile.workflow_agent.result_verifier,undefined);
  assert.equal(profile.workflow_agent.resource_provider,undefined);
  if(source===ctx&&key===keys[3]){
   assert.equal(profile.workflow_agent.workflow_skill,'services/phone-adb-controller/skills/douyin-leadgen-104-readonly/SKILL.md');
   assert.deepEqual(Object.keys(profile.files).sort(),[
    'douyin-leadgen-104-readonly/SKILL.md','douyin-leadgen-104-readonly/references/activity-methods.json',
    'douyin-leadgen-activity-104-cleanup/SKILL.md','douyin-leadgen-activity-104-preflight/SKILL.md',
   ].map(path=>'services/phone-adb-controller/skills/'+path));
   assert.deepEqual(doc.trigger_inputs,['Run']);
   assert.deepEqual(doc.activities.map(a=>a.key),['preflight','cleanup']);
   assert.deepEqual(doc.activities.flatMap(a=>a.steps.map(s=>s.key)),['screen_queue','audit_read_only']);
   assert.deepEqual(doc.always_run,['cleanup']);
   for(const activity of doc.activities){
    assert.deepEqual(activity.inputs.map(i=>i.type),['Run']);
    assert.deepEqual(activity.outputs.map(o=>[o.type,o.fields]),[['Run',['metrics']]]);
    assert.deepEqual(activity.side_effects,[]);
    assert.deepEqual(activity.resources.locks,[]);
   }
   declares(workflowSkill,[/workflow-run-input\.json.*检查上限和截止时间/,/不启动 send_dm 或 write_back/,
    /指定单均退回/,/委派 preflight/,/即使预检中断也委派 cleanup/,/缺证、未决或非 PASS 不得报成功/,
    /workflow-result\.json.*task_id.*run_id.*deliveries.*activity_key.*outputs.*evidence.*summary/]);
  }else if(key==='douyin_video_discovery')checkDiscoveryDelivery(profile,read);
  else checkWorkflowDelivery(key,deliveryFiles(key,workflowSkill,profile,read));
  for(const [path,digest] of Object.entries(profile.files)){
   assert.match(path,/^services\/phone-adb-controller\/skills\/[^/]+\/(?:SKILL\.md|references\/[a-z0-9-]+\.(?:md|json))$/);
   assert.equal(sha256(read(path)),digest,path);
  }
  if(source===ctx&&key===keys[3])assert.deepEqual(profile.workflow_agent.support_files,[profile.workflow_agent.workflow_skill.replace('SKILL.md','references/activity-methods.json')]);
  const methodsPath=profile.workflow_agent.support_files.find(path=>path.endsWith('/activity-methods.json'));
  assert.ok(methodsPath && profile.files[methodsPath],methodsPath);
  assert.doesNotMatch(workflowSkill,/foundation-managed-resources|witness_audio_original|capture_audio_original/);
  const methods=JSON.parse(read(methodsPath));
  assert.equal(methods.workflow_key,key);
  const {activities,errors}=assemble(source,key);
  assert.deepEqual(errors,[]);
  assert.deepEqual(contract.activities.map(a=>a.key),activities.map(a=>a.key));
  assert.deepEqual(Object.keys(profile.skill_runtime),['activities']);
  assert.deepEqual(Object.keys(profile.skill_runtime.activities),activities.map(a=>a.key));
  assert.deepEqual(methods.activities.map(a=>a.activity_ref),doc.activities.map(a=>a.ref??key+'.'+a.key));
  for(const [index,activity] of activities.entries()){
   const slot=contract.activities[index];
   const method=methods.activities[index];
   assert.equal(activity.execution.primary_kind,'agent');
   assert.equal(activity.runtime.entry,'host.mjs');
   assert.equal(slot.runtime.entry,activity.runtime.entry);
   assert.equal(slot.runtime.executor_kind,'agent');
   assert.equal(slot.runtime.protocol,'json-stdio-v1');
   assert.deepEqual(slot.budget,activity.budget);
   assert.deepEqual(slot.failure,activity.failure);
   assert.deepEqual(profile.skill_runtime.activities[activity.key],{skill:method.skill_path});
   assert.ok(profile.files[method.skill_path],method.skill_path);
   assert.equal(parse(read(method.skill_path).toString().split('---\n')[1]).metadata.version,method.skill_version);
   assert.ok(activity.postconditions.length>0);
   for(const step of activity.steps.filter(step=>step.dod.readback.reason?.includes('旧脚本指标'))) {
    const pointer=step.dod.readback.reason.match(/\/postconditions\/(\d+)/);
    assert.ok(pointer && activity.postconditions[Number(pointer[1])],step.key);
   }
  }
 }
});
test('冻结兼容版本保留旧 adapter 与独立验收条款的逐项映射',()=>{
 const ctx=loadContractsFromDisk();
 const archivedContracts=Object.fromEntries(keys.map(key=>[key,parse(archivedFile('product-map/contracts/'+key+'.yaml').toString('utf8'))]));
 ctx.contracts={...ctx.contracts,...archivedContracts};
 for(const key of keys){
  const {profile,contract}=frozenWorkflow(ctx.contracts[key],archivedFile);
  assert.equal(profile.adapter,registeredAdapter);
  const ref=ctx.contracts[key].runtime.profile_ref;
  const archivedAdapter=execFileSync('git',['show',ref.revision+':'+registeredAdapter]);
  assert.equal(profile.files[registeredAdapter],sha256(archivedAdapter));
  const activities=assemble(ctx,key).activities;
  assert.deepEqual(contract.activities.map(a=>a.key),activities.map(a=>a.key));
  for(const a of activities){
   assert.equal(a.execution.primary_kind,'agent');
   assert.equal(a.runtime.entry,registeredAdapter);
   const frozen=contract.activities.find(slot=>slot.key===a.key);
   assert.equal(frozen.runtime.entry,registeredAdapter);
   assert.equal(frozen.runtime.executor_kind,'agent');
   const spec=profile.skill_runtime.activities[a.key];
   assert.equal(spec.checker.mode,'agent');
   assert.ok(a.execution.via.includes(spec.skill));
   assert.match(spec.skill,/^services\/phone-adb-controller\/skills\/[^/]+\/SKILL\.md$/);
   assert.match(profile.files[spec.skill],/^[a-f0-9]{64}$/);
   for(const field of ['steps','inputs','outputs','failure','preconditions','postconditions']){
    assert.deepEqual(frozen.acceptance.document[field],a[field],key+'.'+a.key+'.'+field);
   }
   for(const [field,phase] of Object.entries({inputs:'start',preconditions:'start',outputs:'end',postconditions:'end'})){
    const criteria=frozen.acceptance.criteria.filter(item=>item.source_pointer.startsWith('/'+field+'/'));
    assert.deepEqual(criteria.map(item=>item.source_pointer),a[field].map((_,index)=>'/'+field+'/'+index));
    assert.ok(criteria.every(item=>item.phase===phase),key+'.'+a.key+'.'+phase);
    assert.deepEqual(criteria.map(item=>item.requirement),a[field]);
   }
   if(a.key==='preflight')for(const fact of ['run.identity','host.receipts','phone_lease','brain.device_lock']){
    assert.ok(spec.evidence_kinds.includes(fact),key+' '+fact);
   }
  }
 }
});
test('评分与标记人按run真实认领ID读回，不借历史batch假扮本次评分成功',()=>{
 const doc=historical('douyin_comment_scoring');
 for(const a of doc.activities)for(const s of a.steps){assert.notEqual(s.dod.readback.type,'http');assert.notEqual(s.dod.readback.type,'none');if(s.dod.readback.query)assert.ok(!s.dod.readback.query.includes("harvest_batch = '$RUN_TAG'"));}
 const mark=doc.activities.find(a=>a.key==='mark_leads');
 assert.ok(mark.steps.every(s=>s.dod.readback.type==='evidence'));
 const current=loadContractsFromDisk().contracts.douyin_comment_scoring;
 const score=current.activities.find(a=>a.key==='scoring');
 assert.ok(score.preconditions.some(p=>/精确评论ID.*真实已提交/.test(p)));
 const readback=score.postconditions.find(p=>["逐精确 ID 用独立 P"].some(prefix => p.asserts.startsWith(prefix)));
 assert.ok(readback);
 declares(readback.asserts,[/逐精确\s*ID/,/独立\s*PG\s*读回/,/参数化条件更新原回执/,/relevance/,/intent_grade/,
  /公司政策版本/,/冻结输入与评分摘要/,/同 Task\/run\/Activity\/动作/,/提交与验收均不调用评分模型/]);
 const currentMark=current.activities.find(a=>a.key==='mark_leads');
 assert.ok(currentMark.preconditions.some(p=>/精确ID.*不改变历史harvest_batch/.test(p)));
 assert.ok(currentMark.postconditions.some(p=>["相关对象的Lead实际落"].some(prefix => p.asserts.startsWith(prefix))&&/同事务outbox逐ID可读/.test(p.asserts)));
});

test('103终态排除与异步bridge、104独立资格均有正式合同和读回',()=>{
 const ctx=withFourStepOutreach(),processing=ctx.contracts.douyin_video_processing,scoring=ctx.contracts.douyin_comment_scoring,outreach=ctx.contracts.douyin_lead_outreach;
 assert.ok(ctx.objectTypes.NativeRecipientEvidence);assert.ok(ctx.objectTypes.RecipientQualification);assert.ok(ctx.objectTypes.OutreachBridgeIntent);
 assert.ok(processing.activities.find(a=>a.key==='collection').outputs.some(o=>o.type==='Comment'&&o.fields.includes('recipient_evidence')));
 const score=scoring.activities.find(a=>a.key==='scoring');
 assert.equal(historical('douyin_comment_scoring').activities.find(a=>a.key==='scoring').version,'2.8.0');
 declares(score.postconditions.find(p=>["不相关保存原政策要求的排"].some(prefix => p.asserts.startsWith(prefix))).asserts,[/不相关保存.*排除事实/,/无Lead\/outbox/,/技术失败不写排除/]);
 const mark=scoring.activities.find(a=>a.key==='mark_leads');assert.ok(mark.outputs.some(o=>o.type==='OutreachBridgeIntent'));declares(mark.postconditions.find(p=>["按 Skill 现场用授权原生客户端，凭本单配送动作"].some(prefix => p.asserts.startsWith(prefix))).asserts,
  [/原始请求标识、终态回执、审计记录/,/独立只读事实核对实际\s*outbox IDs/,/comment 到 lead 的映射/,/真实 Feishu GET/,/未知 POST 只查原动作，不重发/]);
 assert.ok(outreach.activities.find(a=>a.key==='send_dm').inputs.some(o=>o.type==='RecipientQualification'));
});


test('预检开始只要求可在开工前读取的身份，原生登录和本轮锁在结束验证',()=>{
 const ctx=withFourStepOutreach();
 for(const key of [keys[0],keys[1],keys[3]]){
  const preflight=assemble(ctx,key).activities.find(a=>a.key==='preflight');
  const expectedAccount=preflight.inputs.find(i=>i.type==='Account');
  const device=preflight.inputs.find(i=>i.type==='Device');
  assert.doesNotMatch(expectedAccount.source,/原生登录态/,key);
  assert.ok(!device.fields.includes('lock_holder'),key);
  assert.ok(preflight.postconditions.some(p=>["手机原生登录账号与本次注","原生登录发送账号、公司/"].some(prefix => p.asserts.startsWith(prefix))&&/原生登录/.test(p.asserts)),key);
  const acquired=preflight.postconditions.find(p=>["本轮执行者实际持有同一硬","用本轮本地锁取得回执和独立读取的 "].some(prefix => p.asserts.startsWith(prefix))).asserts;
  declares(acquired,[/同一硬件/,/本地(?:锁| owner)/,/中央租约/,/预检原件|本地锁取得回执/,/本地.*锁/,/有效期/]);
  assert.equal(preflight.delivery.report,undefined,key);
  if(key===keys[3])declares(acquired,[/Brain 中央租约原件证明同一硬件/,/同轮精确双锁只读回/]);
  else declares(acquired,[/独立 Brain 中央租约原件核硬件、Task owner、租约版本及有效期/,/任一来源缺失、身份不符或锁到期均不得通过/]);
  assert.ok(preflight.preconditions.some(p=>p.includes('本轮任务身份')&&p.includes('资源分配')),key);
 }
});

test('预检未开工时，无本轮资源可收尾；已有副作用仍要按归属核对',()=>{
 const ctx=withFourStepOutreach();
 for(const key of [keys[0],keys[1],keys[3]]){
  const cleanup=assemble(ctx,key).activities.find(a=>a.key==='cleanup');
  const device=cleanup.inputs.find(i=>i.type==='Device');
  assert.ok(!device.fields.includes('lock_holder'),key);
  assert.ok(cleanup.failure.empty_ok.some(c=>/无本轮动作/.test(c)),key);
  const release=cleanup.postconditions.find(p=>["只释放本轮实际持有且已安","只释放本run确实持有且"].some(prefix => p.asserts.startsWith(prefix))).asserts;
  declares(release,[/只释放本(?:轮实际|run确实)持有/,/安全(?:停稳|终止)/,/prepared/,/已发/,/unknown/,/保护/]);
  assert.ok(cleanup.postconditions.some(p=>["如果 App 由本轮打开"].some(prefix => p.asserts.startsWith(prefix))&&/本轮打开/.test(p.asserts)),key);
 }
});

test('预检交接已分配Run，收尾只交自己的Activity状态',()=>{
 const source=deliverySources();
 for(const key of ['douyin_video_processing','douyin_lead_outreach']){
  const {doc,read}=source(key);
  const {activities}=doc;
  const preflight=activities.find(a=>a.key==='preflight'), cleanup=activities.find(a=>a.key==='cleanup');
  const runHandoff=preflight.outputs.find(o=>o.type==='Run');
  assert.equal(runHandoff.effect,'update');
  assert.match(runHandoff.destination,/同一Run.*交接/);
  assert.ok(preflight.preconditions.some(p=>p.includes('本轮任务身份')));
  const acquisition=preflight.postconditions.find(p=>["本轮执行者实际持有同一硬","用本轮本地锁取得回执和独立读取的 "].some(prefix => p.asserts.startsWith(prefix))).asserts;
  declares(acquisition,[/本轮/,/预检原件|本地锁取得回执/,/本地.*锁/]);
  assert.equal(preflight.delivery.report,undefined,key);
  assert.deepEqual(runHandoff.fields,['run_tag','profile','serial']);
  const {profile}=frozenWorkflow(doc,read);
  const skill=read(profile.skill_runtime.activities.preflight.skill).toString();
  if(key==='douyin_video_processing'){
   declares(skill,[/Worker 生成的 `workflow-run-input.json`/,/managed-device-assignment\/v1/,
    /主 Agent 按原单读回本轮 Brain Task/,/handoff\.local_acquire/,/handoff\.central_acquire/,
    /uiautomator dump/,/screencap -p/,/input tap/]);
   assert.doesNotMatch(skill,/phone_preflight|host_receipt_dir/);
   const cleanupMethod=read(profile.skill_runtime.activities.cleanup.skill).toString();
   assert.doesNotMatch(cleanupMethod,/^## 已注册旧版$/m);
   declares(cleanupMethod,[/取得的本地锁/,/lock-release-exact/,/expected_lease_version/,/在途或结果未知/,/确证本轮未曾占用/]);
  }else {
   declares(skill,[/宿主冻结身份及独立 Brain 只读核对/,/核对 Task\/run、公司、设备、账号和 owner/,/冻结的原单/,/lease_version/]);
   assert.doesNotMatch(skill,/host_receipt_dir|phone_preflight/);
  }
  const finalize=cleanup.steps.find(step=>step.key==='finalize_run');
  assert.match(finalize.check,/Workflow终态由宿主/);
  assert.doesNotMatch(finalize.check,/记录真实终态/);
 }
});

test('101交接要求逐VID的实际数据库字段和原始搜索收据',()=>{
 const activity=loadContractsFromDisk().contracts.douyin_video_discovery.activities.find(a=>a.key==='collect_videos');
 const run=activity.outputs.find(output=>output.type==='Run');
 assert.deepEqual(run.fields,['status','stop_reason','all_results_scanned']);
 assert.match(run.destination,/实际操作、提交和读回终态.*执行提案状态/);
 assert.match(run.destination,/整条Workflow终态由宿主/);
 const handoff=activity.postconditions.find(p=>["在正式 outputs."].some(prefix => p.asserts.startsWith(prefix))).asserts;
 assert.match(handoff,/outputs\.Video.*comment_count.*discovery_metrics/);
 assert.match(handoff,/原XML.*SHA256.*原提交回执、真实读回和持久行/);
 assert.match(activity.postconditions.find(p=>["用本轮原始搜索和筛选回执"].some(prefix => p.asserts.startsWith(prefix))).asserts,/原始搜索.*筛选/);
 const readback=activity.postconditions.find(p=>["按本轮原生 PG 客户端参数化写入的原始回执"].some(prefix => p.asserts.startsWith(prefix))).asserts;
 declares(readback,[/本轮原生 PG 客户端参数化写入的原始回执逐 VID 核对新增或更新/,/独立读回确认同一对象及证据摘要/,
  /仅已恢复的读回不证明发生了新提交/,/写前和写后原件/,/保留原处理状态、转写、实采\s*comment_count 和既有 harvest_batch/]);
});
