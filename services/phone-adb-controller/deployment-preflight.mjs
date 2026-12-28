// 部署前证据核验；HTTP只创建不可变发布声明，不触及目标机器。
import {readFileSync,lstatSync,realpathSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {setTimeout as wait} from 'node:timers/promises';
import {checkDeploymentCompanyReadiness} from './company-config-readiness.mjs';
import {workflowPins} from './deployment-fixed-source.mjs';
import {archivedMethods,verifiedRevision} from './deployment-archived-method.mjs';
import {digest} from './runtime-definition.mjs';
export const DEPLOY_REPO='perfectuser21/zenithjoy-workspace';
export const DEPLOY_HOSTS=['xian-m4','mmv'];
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA=/^[0-9a-f]{40}$/;
export const WORKFLOWS=[101,102,103,104].map(n=>`b1000000-0000-4000-8000-${String(n).padStart(12,'0')}`);
const requireThat=(ok,message)=>{if(!ok)throw Error(`部署预检: ${message}`);};
const equal=(a,b)=>digest(a)===digest(b);
const key=c=>`${c.kind}:${c.repo}:${c.path||''}:${c.revision}`;
const fixedSourcePath=path=>typeof path==='string'&&path.length>0&&path.length<=1000&&/^[A-Za-z0-9_./-]+$/.test(path)&&path.split('/').every(part=>part&&part!=='.'&&part!=='..');
function validateResolvedSource(binding,verifySupport,archived){
 if(!Object.hasOwn(binding,'resolved_source'))return;
 const source=binding.resolved_source;
 // 派生身份来自官方固定锁/catalog已核验的snapshot绑定；报告不能自行增加身份。
 // 本部署协议只消费业务自有Skill镜像路径；不是允许任意catalog.source的通用resolver。
 requireThat(binding.kind==='skill'&&fixedSourcePath(binding.path),'仅固定Skill可携派生来源');
 requireThat(source&&typeof source==='object'&&!Array.isArray(source)&&Object.keys(source).sort().join(',')==='path,repo,revision'
  &&source.repo==='perfectuser21/zenithjoy-skills'&&typeof source.revision==='string'&&SHA.test(source.revision)&&fixedSourcePath(source.path)
  &&source.path===`business-skills/zenithjoy/${binding.path}`,'中央Skill派生来源无效');
 requireThat(typeof binding.content_sha256==='string'&&/^[0-9a-f]{64}$/.test(binding.content_sha256)&&binding.digest==='sha256:'+binding.content_sha256,'中央Skill内容摘要或元数据无效');
 if(binding.path==='SKILL.md'||binding.path.endsWith('/SKILL.md')){
  requireThat(typeof binding.name==='string'&&binding.name.trim()&&typeof binding.version==='string'&&binding.version.trim(),'中央Skill内容摘要或元数据无效');
  return;
 }
 const raw=binding.raw;
 requireThat(raw&&['kind','path','repo','revision','digest'].every(k=>raw[k]===binding[k])
  &&(raw.resolved_source?equal(raw.resolved_source,source):archived?.has(binding)&&!Object.hasOwn(raw,'resolved_source')),'中央Skill支持文件缺少固定声明');
 if(verifySupport)verifySupport(binding);
}
// 已登记的独立预发工作流使用 Brain 身份，不能从业务编号推算 UUID。
const candidateWorkflows={douyin_inbox_review:'e74c953e-9f91-4a79-862d-05ae48f435b5'};
export function deploymentWorkflowIds(rows,sha,{archiveFoundation,root}={}){
 if(!archiveFoundation)return WORKFLOWS;
 requireThat(Array.isArray(rows),'缺固定定义');
 const pins=root&&workflowPins(root,sha);
 const ids=[...WORKFLOWS];
 for(const [name,id] of Object.entries(candidateWorkflows)){
  const matches=rows.filter(w=>w.workflow_id===id||w.payload?.key===name);
  if(!matches.length&&!pins?.[name])continue;
  requireThat((!pins||pins[name])&&matches.length===1&&matches[0].workflow_id===id&&matches[0].payload?.key===name,
   '缺少或不匹配的固定预发工作流 '+name);
  ids.push(id);
 }
 return ids;
}
function deploymentDefinitions(full,sha,ids){
 requireThat(Array.isArray(full?.workflows)&&Array.isArray(full?.activities),'缺固定定义');
 const workflows=full.workflows.filter(w=>ids.includes(w.workflow_id));
 requireThat(workflows.length===ids.length&&ids.every(id=>workflows.filter(w=>w.workflow_id===id).length===1),'缺四流程唯一Workflow或预发登记不完整');
 for(const kind of ['workflows','activities']){
  requireThat(new Set(full[kind].map(r=>r.id)).size===full[kind].length,'固定定义版本重复');
  for(const r of full[kind]){
   const field=kind==='workflows'?'workflow_id':'activity_id';
   requireThat(UUID.test(r.id)&&UUID.test(r[field])&&r.payload?.[field]===r[field]&&r.source_repo===DEPLOY_REPO&&r.source_commit===sha,'完整定义身份或来源不符');
   requireThat(r.payload_sha256===digest({source:{repo:r.source_repo,path:r.source_path,commit:r.source_commit},payload:r.payload}),'完整定义摘要不符');
  }
 }
 const referenced=new Set(workflows.flatMap(w=>w.payload.activities||[]).map(r=>r.activity_version_id));
 const activities=full.activities.filter(a=>referenced.has(a.id));
 return {workflows,activities};
}
function componentsFor(definitions,sha,{archiveFoundation,methods,ids=WORKFLOWS}={}){
 requireThat(Array.isArray(definitions?.workflows)&&Array.isArray(definitions?.activities),'缺固定定义');
 requireThat(definitions.workflows.length===ids.length&&ids.every(id=>definitions.workflows.filter(w=>w.workflow_id===id&&w.payload?.workflow_id===id).length===1),'缺四流程唯一Workflow或预发登记不完整');
 const all=[...definitions.workflows,...definitions.activities],components=new Map();
 const add=c=>{const old=components.get(key(c));requireThat(!old||equal(old,c),'组件身份冲突');components.set(key(c),c);};
 for(const row of all){
  requireThat(UUID.test(row.id)&&row.source_repo===DEPLOY_REPO&&row.source_commit===sha,'定义来源SHA不符');
  requireThat(row.payload_sha256===digest({source:{repo:row.source_repo,path:row.source_path,commit:row.source_commit},payload:row.payload}),'定义摘要不符');
  add({kind:'repo',repo:row.source_repo,revision:row.source_commit});
 }
 const refs=definitions.workflows.flatMap(w=>w.payload.activities||[]),referenced=new Set(refs.map(r=>r.activity_version_id));
 requireThat(referenced.size>0&&definitions.activities.length===referenced.size&&new Set(definitions.activities.map(a=>a.id)).size===referenced.size,'Activity版本集合不完整');
 for(const ref of refs)requireThat(definitions.activities.some(a=>a.id===ref.activity_version_id&&a.activity_id===ref.activity_id&&a.payload.activity_id===ref.activity_id),'Activity引用身份不符');
 for(const a of definitions.activities){
  requireThat(Array.isArray(a.payload.implementation_bindings)&&a.payload.implementation_bindings.length>0,'缺实现绑定');
  for(const b of a.payload.implementation_bindings){
   // raw是规范化保留的来源描述，不是可执行组件，不能被伪标为已核验。
   if(b.kind==='raw'&&b.status==='unresolved')continue;
   requireThat(['code','skill'].includes(b.kind)&&b.status==='verified'&&b.repo===DEPLOY_REPO
     &&verifiedRevision(b,sha,methods,archiveFoundation)&&/^sha256:[0-9a-f]{64}$/.test(b.digest||''),'实现绑定未核验');
   requireThat(typeof b.path==='string'&&!b.path.startsWith('/')&&!b.path.includes('\\')&&!b.path.split('/').some(p=>['.','..',''].includes(p)),'组件路径无效');
   if(b.revision!==sha)add({kind:'repo',repo:b.repo,revision:b.revision});
   add({kind:b.kind,repo:b.repo,path:b.path,revision:b.revision,digest:b.digest});
  }
  requireThat(a.payload.implementation_bindings.some(b=>b.scope==='activity'&&['code','skill'].includes(b.kind)&&b.status==='verified'),'缺Activity固定实现');
 }
 return [...components.values()].sort((a,b)=>key(a).localeCompare(key(b)));
}
// 与官方pilotPlanBody/release-proof同形；来源集合必须由本快照完整绑定重建，不能只信报告自证。
export function deploymentAssertionPlan(report,snapshot,{archiveFoundation=false,verifySupport,root}={}){
 return assertionPlan(report,snapshot,archivedMethods(snapshot.definitions,snapshot.revision,root),archiveFoundation,verifySupport);
}
function assertionPlan(report,snapshot,methods,archiveFoundation,verifySupport){
 const keys=['scope','source','definition_versions','expected_usages','required_assertions','assertion_source'];
 if(Object.hasOwn(report,'implementation_source_set')){
  const supplied=report.implementation_source_set,activities=snapshot?.definitions?.activities;
  requireThat(Array.isArray(supplied)&&supplied.length>0&&Array.isArray(activities)&&activities.length>0,'实现来源集合为空或格式无效');
  const expected=[];
  for(const a of activities){
   requireThat(UUID.test(a.activity_id)&&UUID.test(a.id)&&Array.isArray(a.payload?.implementation_bindings)&&a.payload.implementation_bindings.length>0,'实现来源缺固定Activity版本');
   for(const b of a.payload.implementation_bindings){
    requireThat(['code','skill'].includes(b.kind)&&b.status==='verified'&&b.repo===snapshot.repo&&SHA.test(b.revision)&&/^sha256:[0-9a-f]{64}$/.test(b.digest||'')&&typeof b.path==='string'&&b.path.length&&!b.path.startsWith('/')&&!b.path.includes('\\')&&!b.path.split('/').some(p=>['.','..',''].includes(p)),'实现来源绑定无效');
    requireThat(['activity','step'].includes(b.scope)&&['implementation','implementation_bindings'].includes(b.field)&&(b.index===undefined||(Number.isInteger(b.index)&&b.index>=0)),'实现来源定位无效');
    if(b.scope==='step')requireThat(typeof b.step_key==='string'&&a.payload.steps?.some(s=>s.locator?.step_key===b.step_key),'实现来源缺固定Step');
    validateResolvedSource(b,verifySupport,methods);
    expected.push({activity_id:a.activity_id,activity_definition_version_id:a.id,...Object.fromEntries(['kind','repo','path','revision','digest','scope','step_key','field','index','resolved_source'].filter(k=>b[k]!==undefined).map(k=>[k,b[k]]))});
   }
  }
  expected.sort((a,b)=>digest(a).localeCompare(digest(b)));
  requireThat(new Set(expected.map(r=>digest(r))).size===expected.length&&equal(supplied,expected),'实现来源集合与完整固定绑定不符');
  keys.push('implementation_source_set');
 }else{
  // 旧报告仍按原样验真。候选可另行验证并携带声明过的 Foundation 原始归档。
  requireThat(snapshot?.definitions?.activities?.every(a=>
   a.payload?.registration_protocol!=='definition-freeze-v1'&&(a.payload?.implementation_bindings||[]).every(b=>{
    validateResolvedSource(b,verifySupport,methods);
    return !['code','skill'].includes(b.kind)||(b.repo===snapshot.repo&&verifiedRevision(b,snapshot.revision,methods,archiveFoundation));
   })),'作者协议或跨版本实现缺完整来源集合');
 }
 return Object.fromEntries(keys.map(k=>[k,report[k]]));
}
export const missingSkillCatalog=()=>{throw Error('部署预检: 缺少固定中央Skill支持文件清单');};
export function validateDeploymentEvidence(bundle,sha,readFile,{archiveFoundation=false,verifySupport=missingSkillCatalog,root}={}){
 requireThat(SHA.test(sha),'DEPLOY_SHA必须固定');
 const {snapshot,report,receipt}=bundle||{};
 requireThat(snapshot?.schema_version===1&&snapshot.scope==='zenithjoy'&&snapshot.repo===DEPLOY_REPO&&snapshot.revision===sha&&snapshot.status==='verified'&&Array.isArray(snapshot.gaps)&&snapshot.gaps.length===0,'快照来源/状态不符');
 const {snapshot_sha256,...body}=snapshot;requireThat(snapshot_sha256===digest(body),'快照摘要不符');
 const ids=deploymentWorkflowIds(snapshot.definitions?.workflows,sha,{archiveFoundation,root});
 const definitions=deploymentDefinitions(snapshot.definitions,sha,ids);
 const methods=archivedMethods(snapshot.definitions,sha,root);
 const components=componentsFor(definitions,sha,{archiveFoundation,methods,ids});
 requireThat(report?.protocol==='pilot_release_verification_v1'&&report.purpose==='release_verification'&&report.scope==='zenithjoy'&&report.source?.repo===DEPLOY_REPO&&report.source.head_revision===sha&&report.verification_status==='verified'&&Array.isArray(report.gaps)&&report.gaps.length===0,'CI来源或状态未核验');
 requireThat(equal(Object.keys(report.source).sort(),['head_revision','repo'])&&report.snapshot_sha256===snapshot_sha256&&report.assertion_source==='current_registration','CI不是本次完整试点发布证据');
 const plan=assertionPlan(report,snapshot,methods,archiveFoundation,verifySupport);
 requireThat(Array.isArray(report.expected_usages)&&report.expected_usages.length>0&&report.assertion_plan_sha256===digest(plan),'完整回归计划摘要不符');
 requireThat(receipt?.purpose==='release_verification'&&receipt.actor==='pilot_release_verification'&&receipt.verdict==='PASS'&&receipt.scope==='declared_pilot_regressions'&&receipt.business_runtime_status==='not_evaluated'&&receipt.snapshot_sha256===snapshot_sha256&&receipt.assertion_plan_sha256===report.assertion_plan_sha256&&equal(receipt.source,report.source)&&receipt.report_sha256===digest(Buffer.from(JSON.stringify(report))),'CI回执未核验');
 requireThat(Array.isArray(report.required_assertions)&&report.required_assertions.length>0&&Array.isArray(receipt.assertions)&&receipt.assertions.length>0,'缺真实回归断言');
 requireThat(receipt.assertions.every(a=>a.source_repo===DEPLOY_REPO&&a.source_revision===sha&&a.exit_code===0&&!a.error&&!a.signal&&/^[0-9a-f]{64}$/.test(a.test_sha256||'')),'回归执行证据不符');
 for(const kind of ['workflows','activities'])requireThat(Array.isArray(report.definition_versions?.[kind])&&snapshot.definitions[kind].every(row=>report.definition_versions[kind].some(r=>r.id===row.id&&r.payload_sha256===row.payload_sha256&&r.source_repo===row.source_repo&&r.source_commit===row.source_commit)),'CI不覆盖完整固定定义');
 for(const c of components.filter(c=>c.kind!=='repo'))requireThat('sha256:'+digest(readFile(c.path,c.revision))===c.digest,'本机部署组件字节不符');
 return {definitions,components};
}
function verifyRelease(release,{id,environment,target,manifest}){
 requireThat(release&&release.id===id&&UUID.test(id),'release不存在或ID不符');
 requireThat(release.environment===environment&&release.target===target,'release目标或环境不符');
 requireThat(release.manifest_sha256===digest({environment:release.environment,target:release.target,payload:release.payload}),'release摘要不符');
 requireThat(release.payload?.verification?.status==='verified','release定义或CI仍unknown');
 requireThat(manifest.source_repo===DEPLOY_REPO&&SHA.test(manifest.source_commit),'部署manifest来源无效');
 const components=componentsFor(release.payload,manifest.source_commit);
 requireThat(Array.isArray(release.payload.components)&&equal([...release.payload.components].sort((a,b)=>key(a).localeCompare(key(b))),components),'release组件与冻结定义不符');
 for(const c of components.filter(c=>c.kind!=='repo'))requireThat(manifest.files.some(f=>f.path===c.path&&`sha256:${f.content_sha256}`===c.digest),'release组件无本机固定字节');
 return release;
}
export async function preflightDeploymentReleases({manifest,environment,releaseIds,request,companyReadiness}){
 requireThat(typeof environment==='string'&&environment.length>0,'缺部署环境');
 requireThat(releaseIds&&equal(Object.keys(releaseIds).sort(),[...DEPLOY_HOSTS].sort())&&DEPLOY_HOSTS.every(h=>UUID.test(releaseIds[h])),`必须明确全部${DEPLOY_HOSTS.length}目标release`);
 const releases=[];
 for(const target of DEPLOY_HOSTS){const id=releaseIds[target],response=await request(`/api/brain/releases/${id}`);releases.push(verifyRelease(response?.release,{id,environment,target,manifest}));}
 const requireScoringExclusion=environment==='production'&&manifest.files?.some(f=>f.path==='release-evidence/20261031_180000_leadgen_comment_policy_exclusion.sql');
 if(requireScoringExclusion||manifest.files?.some(f=>f.path.endsWith('/company-config-lib.js')||f.path==='company-config-lib.js')) {
  requireThat(typeof companyReadiness==='function','COMPANY_READINESS_REQUIRED');
  const readiness=await companyReadiness({requireScoringExclusion});
  requireThat(readiness?.schema_verified===true&&['ready','disabled'].includes(readiness.business_runtime_status)&&Array.isArray(readiness.gaps),'COMPANY_READINESS_INVALID');
  if(requireScoringExclusion)requireThat(readiness.scoring_exclusion_verified===true,'SCORING_EXCLUSION_SCHEMA_NOT_READY');
  releases.company_readiness=readiness;
 }
 return releases;
}
export async function prepareDeploymentReleases({bundle,sha,environment,attemptKey,readFile,request,companyReadiness=checkDeploymentCompanyReadiness}){
 const {definitions,components}=validateDeploymentEvidence(bundle,sha,readFile);
 requireThat(components.every(c=>c.revision===sha),'旧版平铺发布不支持归档组件');
 requireThat(environment==='production'&&typeof attemptKey==='string'&&/^github:\d+:[\w:.-]+$/.test(attemptKey),'部署环境/attempt无效');
 const releaseIds={};
 const manifest={source_repo:DEPLOY_REPO,source_commit:sha,files:components.filter(c=>c.kind!=='repo').map(c=>({path:c.path,content_sha256:c.digest.slice(7)}))};
 for(const target of DEPLOY_HOSTS){
  const input={release_key:`phone-adb:${sha}:${target}:${attemptKey.split(':')[1]}:${digest(bundle.report)}`,environment,target,actor:'phone-adb-deployer',
   workflows:definitions.workflows.map(w=>({workflow_definition_version_id:w.id,payload_sha256:w.payload_sha256})),components,
   ci_evidence:[{report:bundle.report,receipt:bundle.receipt,evidence_ref:`https://github.com/${DEPLOY_REPO}/actions/runs/${attemptKey.split(':')[1]}`}]};
  const response=await request('/api/brain/releases',input),release=response?.release;
  verifyRelease(release,{id:release?.id,environment,target,manifest});
  requireThat(equal(release.payload.workflows.map(w=>[w.id,w.payload_sha256]).sort(),definitions.workflows.map(w=>[w.id,w.payload_sha256]).sort()),'Brain返回其他固定版本');
  releaseIds[target]=release.id;
 }
 await preflightDeploymentReleases({manifest,environment,releaseIds,request,companyReadiness});return releaseIds;
}
export function readDeploymentToken(path){
 const stat=lstatSync(path);requireThat(stat.isFile()&&stat.uid===process.getuid()&&(stat.mode&0o077)===0,'凭据镜像权限无效');
 const lines=readFileSync(path,'utf8').split(/\r?\n/).filter(l=>/^\s*(?:export\s+)?CECELIA_INTERNAL_TOKEN\s*=/.test(l));
 requireThat(lines.length===1,'缺唯一CECELIA_INTERNAL_TOKEN');
 const raw=lines[0].replace(/^\s*(?:export\s+)?CECELIA_INTERNAL_TOKEN\s*=\s*/,'').trim();
 const token=/^(['"])(.*)\1$/.exec(raw)?.[2]??raw;
 requireThat(/^[A-Za-z0-9_.~+/=-]{8,}$/.test(token),'凭据镜像格式无效');return token;
}
const RELEASE_READ_RETRY_DELAYS = [1000, 2000, 4000, 8000, 8000];
function isFixedStagingRelease(context, serialized) {
 const {sha, attemptKey} = context;
 const pilotRunId = typeof attemptKey === 'string' && /^github:(\d+):[\w:.-]+$/.exec(attemptKey)?.[1];
 if (typeof sha !== 'string' || !SHA.test(sha) || !pilotRunId || typeof serialized !== 'string') return false;
 const input = JSON.parse(serialized);
 const environment = `staging:${sha}`;
 if (input?.environment !== environment || !DEPLOY_HOSTS.includes(input.target) || input.actor !== 'phone-adb-deployer') return false;
 const evidence = input.ci_evidence;
 const ref = `https://github.com/${DEPLOY_REPO}/actions/runs/${pilotRunId}`;
 if (!Array.isArray(evidence) || evidence.length !== (input.target === 'mmv' ? 2 : 1) ||
     !evidence.every(item => item?.report && typeof item.report === 'object' && item.evidence_ref === ref)) return false;
 return input.release_key === unifiedReleaseKey({
  environment, sha, target: input.target, pilotRunId, reports: evidence.map(item => item.report),
 });
}

export function unifiedReleaseKey({environment, sha, target, pilotRunId, reports}) {
 return `phone-adb-unified:${environment}:${sha}:${target}:${pilotRunId}:${digest(reports)}`;
}

export function brainRequest(base, token, {retryReleaseReads = false, candidateReleaseRecovery} = {}) {
 const url = new URL(base);
 requireThat(['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && token, 'Brain地址/凭据未配置');
 return async (path, body) => {
  const target = new URL(path, url);
  const method = body ? 'POST' : 'GET';
  const releasePath = '/api/brain/releases/';
  const canRetry = retryReleaseReads && method === 'GET' && target.origin === url.origin &&
    target.pathname.startsWith(releasePath) && UUID.test(target.pathname.slice(releasePath.length));
  const signal = AbortSignal.timeout(30000);
  const options = {
   method, redirect: 'error',
   headers: {'Content-Type': 'application/json', Authorization: `Bearer ${token}`, Connection: 'close'},
   body: body ? JSON.stringify(body) : undefined, signal,
  };
  for (let attempt = 0; ; attempt++) {
   let response;
   try {
    response = await fetch(target, options);
   } catch (error) {
    const code = error?.cause?.code;
    const safeCode = typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? code : 'TRANSPORT_ERROR';
    const failure = Error(`Brain request failed ${method} ${target.pathname} code=${safeCode}`);
    const delay = RELEASE_READ_RETRY_DELAYS[attempt];
    if (!canRetry || code !== 'UND_ERR_SOCKET' || delay === undefined) throw failure;
    await wait(delay, undefined, {signal}).catch(() => { throw failure; });
    continue;
   }
   requireThat(response.ok, `Brain HTTP ${response.status}`);
   try { return await response.json(); }
   catch {
    const failure = Error(`Brain response invalid ${method} ${target.pathname}`);
    // The staging ledger may have committed before the response stream was cut.
    if (attempt !== 0 || signal.aborted || !candidateReleaseRecovery || method !== 'POST' ||
        target.href !== new URL('/api/brain/releases', url).href ||
        (response.status !== 200 && response.status !== 201) ||
        !isFixedStagingRelease(candidateReleaseRecovery, options.body)) throw failure;
    await wait(1000, undefined, {signal}).catch(() => { throw failure; });
   }
  }
 };
}
if(process.argv[1]&&realpathSync(process.argv[1])===realpathSync(fileURLToPath(import.meta.url))){
 try{await preflightDeploymentReleases({manifest:JSON.parse(readFileSync(process.argv[2],'utf8')),environment:process.env.WF_DEPLOY_ENVIRONMENT,releaseIds:JSON.parse(process.env.WF_RELEASE_IDS||'{}'),request:brainRequest(process.env.BRAIN_URL,process.env.BRAIN_INTERNAL_TOKEN),companyReadiness:async options=>{const readiness=await checkDeploymentCompanyReadiness({requireEnabled:(process.env.WF_COMPANY_REQUIRE_ENABLED||'').split(',').filter(Boolean),...options});process.stderr.write(JSON.stringify({company_readiness:readiness})+'\n');return readiness;}});}
 catch(error){process.stderr.write(`${error.message}\n`);process.exitCode=1;}
}
