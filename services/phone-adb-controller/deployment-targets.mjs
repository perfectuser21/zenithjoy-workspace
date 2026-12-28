// 同一目标只有一个完整release；不同安装根是同一个ACK的本机视图。
import {readFileSync,realpathSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {archivedMethods,verifiedRevision} from './deployment-archived-method.mjs';
import {digest} from './runtime-definition.mjs';
import {assertBilibiliFrozenWorkflow,BILIBILI_PILOT_SCOPE,BILIBILI_WORKFLOW} from './bilibili-verify-release.mjs';
import {DEPLOY_REPO,deploymentWorkflowIds,validateDeploymentEvidence,missingSkillCatalog,deploymentAssertionPlan,brainRequest,unifiedReleaseKey} from './deployment-preflight.mjs';
import {execFileSync} from 'node:child_process';
import {readDeploymentSource,fixedSourceEnvironment} from './deployment-fixed-source.mjs';
import {verifyBusinessAdmission} from './deployment-business-admission.mjs';
import {V1,V2,installationProtocol,commanderMap,verifyRetiredComponents,fixedPackageProtocol} from './deployment-protocol.mjs';
import {preflightPgLockIdentity} from './preflight-pg-dependencies.mjs';
const pgLockPath='services/phone-adb-controller/preflight-pg-lock.json';
const extraKeys=['workflow_report.internal','workflow_commander.internal','douyin_video_publish.android'];
const need=(v,m)=>{if(!v)throw Error('统一部署: '+m);};
const same=(a,b)=>digest(a)===digest(b);
const rowHash=r=>digest({source:{repo:r.source_repo,path:r.source_path,commit:r.source_commit},payload:r.payload});
// 同一发行可引用多个历史提交；每个 descriptor 都必须对应已核验 Activity 的原来源和当前依赖锁的精确内容。
export function verifyPreflightPgBindings(activities,components,sha,lock,{archiveFoundation=false,hostDescriptorSha256}={}){
 need(same(lock,preflightPgLockIdentity()),'预检依赖Git锁身份不符');
 const expectedDigest='sha256:'+lock.lock_sha256;
 const revisions=new Set();
 for(const activity of activities||[]){
  for(const binding of activity.payload.implementation_bindings||[]){
   if(binding.path!==pgLockPath)continue;
   const {kind,status,repo,revision,purpose,digest}=binding;
   need(kind==='code'&&status==='verified'&&repo===DEPLOY_REPO&&digest===expectedDigest
    &&(revision===sha||(archiveFoundation&&purpose==='foundation_host'&&typeof revision==='string'&&/^[a-f0-9]{40}$/.test(revision))),
    '预检依赖冻结Activity绑定来源或摘要不符');
   revisions.add(revision);
  }
 }
 const locks=components.filter(component=>component.path===pgLockPath);
 if(!revisions.size){
  need(!locks.length&&hostDescriptorSha256===lock.lock_sha256,'预检依赖缺冻结Activity绑定或宿主摘要不符');
  return;
 }
 need(locks.length===revisions.size,'预检依赖缺中央Git descriptor固定组件');
 for(const {kind,repo,revision,digest} of locks){
  need(kind==='code'&&repo===DEPLOY_REPO&&digest===expectedDigest&&revisions.delete(revision),
   '预检依赖组件与冻结Activity绑定不一致');
 }
}
export function bindingComponents(definitions,sha,{preflightPgLock,archiveFoundation=false,hostDescriptorSha256,root}={}){
 const methods=archivedMethods(definitions,sha,root);
 const entries=new Map([[`repo:${sha}`,{kind:'repo',repo:DEPLOY_REPO,revision:sha}]]);
 for(const a of definitions.activities){
  need(a.payload.implementation_bindings?.some(b=>b.scope==='activity'&&['code','skill'].includes(b.kind)&&b.status==='verified'),'缺Activity固定入口');
  for(const b of a.payload.implementation_bindings){
   if(b.kind==='raw'&&b.status==='unresolved')continue;
   need(['code','skill'].includes(b.kind)&&b.status==='verified'&&b.repo===DEPLOY_REPO
    &&verifiedRevision(b,sha,methods,archiveFoundation)
    &&/^sha256:[0-9a-f]{64}$/.test(b.digest||'')&&typeof b.path==='string'&&!b.path.startsWith('/')&&!b.path.includes('\\')&&!b.path.split('/').some(x=>['.','..',''].includes(x)),'固定binding无效');
   if(b.revision!==sha)entries.set('repo:'+b.revision,{kind:'repo',repo:b.repo,revision:b.revision});
   const value={kind:b.kind,repo:b.repo,path:b.path,revision:b.revision,digest:b.digest},key=`${b.kind}:${b.path}:${b.revision}`;
   need(!entries.has(key)||same(entries.get(key),value),'binding同路径冲突');entries.set(key,value);
  }
 }
 const components=[...entries.values()].sort((a,b)=>`${a.kind}:${a.path||''}:${a.revision}`.localeCompare(`${b.kind}:${b.path||''}:${b.revision}`));
 if(preflightPgLock)verifyPreflightPgBindings(definitions.activities,components,sha,preflightPgLock,{archiveFoundation,hostDescriptorSha256});
 return components;
}
function checkScope(e,scope,sha,{archiveFoundation=false,verifySupport=missingSkillCatalog,root}={}){
 const {snapshot:s,report:r,receipt:c}=e||{};
 need(s?.scope===scope&&s.repo===DEPLOY_REPO&&s.revision===sha&&s.status==='verified'&&Array.isArray(s.gaps)&&!s.gaps.length,'缺同SHA完整'+scope+'快照');
 const {snapshot_sha256,...body}=s;need(snapshot_sha256===digest(body),'快照摘要不符');
 const defs=s.definitions;need(defs?.workflows?.length&&defs.activities?.length,'空定义');
 for(const kind of ['workflows','activities']){need(new Set(defs[kind].map(x=>x.id)).size===defs[kind].length,'重复定义');for(const row of defs[kind])need(row.source_repo===DEPLOY_REPO&&row.source_commit===sha&&row.payload_sha256===rowHash(row),'定义来源漂移');}
 need(r?.protocol==='pilot_release_verification_v1'&&r.purpose==='release_verification'&&r.scope===scope&&same(r.source,{repo:DEPLOY_REPO,head_revision:sha})&&r.verification_status==='verified'&&Array.isArray(r.gaps)&&!r.gaps.length&&r.snapshot_sha256===snapshot_sha256&&r.assertion_source==='current_registration','完整CI来源不符');
 const plan=deploymentAssertionPlan(r,s,{archiveFoundation,verifySupport,root});
 need(r.expected_usages?.length&&r.assertion_plan_sha256===digest(plan),'CI计划摘要不符');
 for(const kind of ['workflows','activities'])need(Array.isArray(r.definition_versions?.[kind])&&new Set(r.definition_versions[kind].map(x=>x.id)).size===r.definition_versions[kind].length&&defs[kind].every(w=>r.definition_versions[kind].some(v=>v.id===w.id&&v.payload_sha256===w.payload_sha256&&v.source_repo===w.source_repo&&v.source_commit===w.source_commit)),'报告缺冻结定义');
 need(c?.purpose==='release_verification'&&c.actor==='pilot_release_verification'&&c.scope==='declared_pilot_regressions'&&c.business_runtime_status==='not_evaluated'&&c.verdict==='PASS'&&same(c.source,r.source)&&c.snapshot_sha256===snapshot_sha256&&c.assertion_plan_sha256===r.assertion_plan_sha256&&c.report_sha256===digest(Buffer.from(JSON.stringify(r))),'CI receipt不符');
 need(r.required_assertions?.length&&c.assertions?.length===r.required_assertions.length&&new Set(c.assertions.map(x=>x.assertion_ref)).size===c.assertions.length,'完整receipt断言缺失/重复');
 for(const a of r.required_assertions)need(c.assertions.some(v=>v.assertion_ref===a.assertion_ref&&v.source_repo===DEPLOY_REPO&&v.source_revision===sha&&v.exit_code===0&&!v.error&&!v.signal&&/^[a-f0-9]{64}$/.test(v.test_sha256||'')&&same(v.source_bindings,a.source_bindings)),'完整receipt断言失败');
 return defs;
}
function subset(definitions,workflows){
 const refs=workflows.flatMap(w=>w.payload.activities||[]),ids=new Set(refs.map(r=>r.activity_version_id));
 const activities=definitions.activities.filter(a=>ids.has(a.id));
 need(ids.size&&activities.length===ids.size&&refs.every(r=>activities.some(a=>a.id===r.activity_version_id&&a.activity_id===r.activity_id&&a.payload.activity_id===r.activity_id)),'活动依赖闭包缺失');return{workflows,activities};
}
export function targetDefinitions(bundle,sha,readFile,{preflightPgLock,archiveFoundation=false,bilibiliRequired=false,verifySupport,root}={}){
 const {definitions:leadgen}=validateDeploymentEvidence(bundle,sha,readFile,{archiveFoundation,verifySupport,root});
 // 第三scope是whole-Pilot门禁，不进入双机安装闭包。
 checkScope(bundle.patrol,'cecelia-device-patrol-definitions',sha,{verifySupport});
 const scopes=[checkScope(bundle,'zenithjoy',sha,{archiveFoundation,verifySupport,root}),checkScope(bundle.commander,'commander-generic',sha,{archiveFoundation,verifySupport,root})],all={workflows:[],activities:[]};
 need(bilibiliRequired===Boolean(bundle.bilibili),'B站独立Pilot证据与候选源码不匹配');
 if(bilibiliRequired){
  const bili=checkScope(bundle.bilibili,BILIBILI_PILOT_SCOPE,sha,{archiveFoundation,verifySupport,root});
  need(bili.workflows.length===1&&bili.workflows[0].payload.key===BILIBILI_WORKFLOW,'B站独立Pilot必须覆盖唯一核验Workflow');
  assertBilibiliFrozenWorkflow(bili.workflows[0],bili.activities,sha);
  scopes.push(bili);
 }
 for(const kind of ['workflows','activities']){const rows=new Map();for(const defs of scopes)for(const row of defs[kind]){need(!rows.has(row.id)||same(rows.get(row.id),row),'同ID跨scope冻结冲突');rows.set(row.id,row);}all[kind]=[...rows.values()];}
 const selected=leadgen.workflows;
 need(all.workflows.filter(w=>selected.some(s=>s.workflow_id===w.workflow_id)).length===selected.length,'跨范围重复Workflow');
 const extras=extraKeys.map(key=>{const found=all.workflows.filter(w=>w.payload.key===key);need(found.length===1,'缺或重复Commander workflow: '+key);return found[0];});
 const bili=all.workflows.filter(w=>w.payload.key===BILIBILI_WORKFLOW);
 need(bili.length===Number(bilibiliRequired),'小白只读B站workflow身份与独立Pilot不符');
 if(bili.length)assertBilibiliFrozenWorkflow(bili[0],all.activities,sha);
 const mmv=subset(all,[...selected,...extras]);need(new Set(mmv.workflows.map(w=>w.workflow_id)).size===selected.length+extras.length,'MMV流程身份冲突');
 const hostDescriptorSha256=preflightPgLock?digest(readFile(pgLockPath,sha)):undefined;
 const result={};for(const [target,definitions]of [['xian-m4',subset(all,[...selected,...bili])],['mmv',mmv]]){
  const components=bindingComponents(definitions,sha,{preflightPgLock,archiveFoundation,hostDescriptorSha256,root});for(const c of components.filter(c=>c.kind!=='repo'))need('sha256:'+digest(readFile(c.path,c.revision))===c.digest,'实际源码binding漂移');result[target]={definitions,components};
 }return result;
}
export {commanderMap};
export function verifyTargetRelease(release,target,sha,expected,environment='production',root){
 need((environment==='production'||environment===`staging:${sha}`)&&release?.target===target&&release.environment===environment&&release.payload?.verification?.status==='verified'&&release.manifest_sha256===digest({environment:release.environment,target:release.target,payload:release.payload}),'release目标/摘要/状态错误');
 const preflightPgLock=release.payload.components?.some(c=>c.kind==='code'&&c.path===pgLockPath)?preflightPgLockIdentity():undefined;
 need(same(release.payload.components,bindingComponents(release.payload,sha,{root,preflightPgLock,archiveFoundation:environment===`staging:${sha}`})),'release组件不等于完整bindings');
 if(expected)need(same(release.payload.components,expected.components),'release依赖源码组件不等于固定目标');
 for(const r of [...release.payload.workflows,...release.payload.activities])need(r.source_repo===DEPLOY_REPO&&r.source_commit===sha&&r.payload_sha256===rowHash(r),'正式release冻结摘要/来源不符');
 const rows=release.payload.workflows,bili=rows.filter(w=>w.payload.key===BILIBILI_WORKFLOW);
 need(bili.length<=1&&(!bili.length||target==='xian-m4'),'只读B站不属于该目标闭包');
 if(bili.length)assertBilibiliFrozenWorkflow(bili[0],release.payload.activities,sha);
 // 创建预发时已按固定来源选齐工作流。验收生产范围的候选时必须与其冻结目标完全一致。
 const ids=deploymentWorkflowIds(expected?.definitions.workflows??rows,sha,{
  archiveFoundation:environment===`staging:${sha}`,root:expected?undefined:root,
 });
 need(ids.every(id=>rows.filter(w=>w.workflow_id===id).length===1)&&rows.length===ids.length+(target==='mmv'?extraKeys.length:bili.length),'release缺完整目标闭包');
 if(target==='mmv')for(const key of extraKeys)need(rows.filter(w=>w.payload.key===key).length===1,'release缺Commander身份');
 if(expected)need(same([...rows].sort((a,b)=>a.id.localeCompare(b.id)),[...expected.definitions.workflows].sort((a,b)=>a.id.localeCompare(b.id)))&&same([...release.payload.activities].sort((a,b)=>a.id.localeCompare(b.id)),[...expected.definitions.activities].sort((a,b)=>a.id.localeCompare(b.id))),'Brain回了其它冻结版本');return release;
}
export async function prepareTargetReleases({bundle,sha,protocol=V1,attemptKey,readFile,request,environment='production',businessRunIds,acceptanceTaskIds,preflightPgLock,bilibiliRequired,verifySupport,root}){
 need(/^github:\d+:[\w:.-]+$/.test(attemptKey),'固定attempt无效');need((environment==='production'||environment===`staging:${sha}`),'发布环境无效');const targets=targetDefinitions(bundle,sha,readFile,{root,preflightPgLock,archiveFoundation:environment===`staging:${sha}`,bilibiliRequired,verifySupport}),releases={};
 installationProtocol({protocol});
 if(protocol===V2)verifyRetiredComponents({releases:Object.fromEntries(Object.entries(targets).map(([host,t])=>[host,{payload:{components:t.components}}]))});
 const admission=environment==='production'?await verifyBusinessAdmission({root,sha,targets,runIds:businessRunIds,acceptanceTaskIds,readFile,request}):null;
 for(const target of ['xian-m4','mmv']){
  const {definitions,components}=targets[target],evidence=[bundle];
  if(target==='mmv')evidence.push(bundle.commander);
  if(target==='xian-m4'&&bilibiliRequired)evidence.push(bundle.bilibili);
  const input={release_key:unifiedReleaseKey({environment,sha,target,pilotRunId:attemptKey.split(':')[1],reports:evidence.map(e=>e.report)}),environment,target,actor:'phone-adb-deployer',workflows:definitions.workflows.map(w=>({workflow_definition_version_id:w.id,payload_sha256:w.payload_sha256})),components,ci_evidence:evidence.map(e=>({report:e.report,receipt:e.receipt,evidence_ref:`https://github.com/${DEPLOY_REPO}/actions/runs/${attemptKey.split(':')[1]}`}))};
  const release=(await request('/api/brain/releases',input)).release;verifyTargetRelease(release,target,sha,targets[target],environment,root);releases[target]=release;
 }
 for(const target of Object.keys(releases)){const row=(await request('/api/brain/releases/'+releases[target].id)).release;need(same(row,releases[target]),'正式release回读变化');}
 return{source_repo:DEPLOY_REPO,source_commit:sha,environment,business_admission:admission,release_ids:Object.fromEntries(Object.entries(releases).map(([k,r])=>[k,r.id])),releases,...(protocol===V2?{protocol}:{commander_releases:commanderMap(releases.mmv)})};
}
export function localManifestView(local,ack){
 need(local.source_repo===ack.source_repo&&local.source_commit===ack.source_commit&&ack.release_id&&ack.observation_id,'安装视图与唯一ACK来源不符');
 return{...local,release_id:ack.release_id,observation_id:ack.observation_id,environment:ack.environment,target:ack.target};
}
export async function verifyDeploymentPlan(plan,request,root){
 need(/^[0-9a-f]{40}$/.test(plan?.source_commit||'')&&plan.source_repo===DEPLOY_REPO&&same(Object.keys(plan.release_ids||{}).sort(),['mmv','xian-m4']),'部署计划身份无效');
 for(const target of ['xian-m4','mmv']){const row=(await request('/api/brain/releases/'+plan.release_ids[target])).release;verifyTargetRelease(row,target,plan.source_commit,undefined,'production',root);need(same(row,plan.releases[target]),'部署计划不是正式release原件');}
 const snapshots=commanderMap(plan.releases.mmv);
 if(installationProtocol(plan)===V2)verifyRetiredComponents(plan);
 else need(same(plan.commander_releases,snapshots),'Commander map不是完整MMV release');
 return plan;
}
if(process.argv[1]&&realpathSync(process.argv[1])===realpathSync(fileURLToPath(import.meta.url))){
 try{const root=execFileSync('git',['-C',process.cwd(),'rev-parse','--show-toplevel'],{encoding:'utf8',env:fixedSourceEnvironment(),stdio:['ignore','pipe','pipe'],timeout:15000}).trim();const plan=JSON.parse(readFileSync(process.argv[2]));need(process.argv[3]===plan.source_commit,'部署源码HEAD与计划不同');const protocol=fixedPackageProtocol(readDeploymentSource(root,plan.source_commit,'services/phone-adb-controller/deployment-protocol.json'));
  need(installationProtocol(plan)===protocol,'版本协议与固定源码不同');
  if(protocol===V2)need(!Object.hasOwn(process.env,'WF_COMMANDER_RELEASES_FILE'),'新版禁止外部 Commander 映射');
  const request=brainRequest(process.env.BRAIN_URL,process.env.BRAIN_INTERNAL_TOKEN);await verifyDeploymentPlan(plan,request,root);
  await verifyBusinessAdmission({root,sha:plan.source_commit,targets:Object.fromEntries(Object.entries(plan.releases).map(([k,r])=>[k,{definitions:r.payload}])),runIds:JSON.parse(process.env.WF_BUSINESS_RUN_IDS||'[]'),acceptanceTaskIds:JSON.parse(process.env.WF_BUSINESS_ACCEPTANCE_TASK_IDS||'{}'),readFile:path=>readDeploymentSource(root,plan.source_commit,path,{materialize:true}),request});
  if(protocol===V1)need(same(JSON.parse(readFileSync(process.env.WF_COMMANDER_RELEASES_FILE)),plan.commander_releases),'实际map文件与计划不同');}
 catch(e){console.error(e.message);process.exitCode=1;}
}
