#!/usr/bin/env node
// 仅消费本仓同一个主线成功run的固定attempt；artifact作为JSON数据读取，绝不解包执行代码。
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtempSync,writeFileSync,rmSync,realpathSync,appendFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {digest} from '../../../services/phone-adb-controller/runtime-definition.mjs';
import {deploymentAssertionPlan} from '../../../services/phone-adb-controller/deployment-preflight.mjs';
import {hasBilibiliPilotSource} from '../../../services/phone-adb-controller/deployment-fixed-source.mjs';
import {BILIBILI_COMPONENT_PATHS,BILIBILI_PILOT_SCOPE} from '../../../services/phone-adb-controller/bilibili-verify-release.mjs';
const REPO='perfectuser21/zenithjoy-workspace',WORKFLOW='.github/workflows/pilot-release-verification.yml';
const SCOPES=['zenithjoy','commander-generic','cecelia-device-patrol-definitions'];
const ensure=(ok,why)=>{if(!ok)throw Error(`部署CI来源拒绝: ${why}`);};
function validateMainRun(run){
 ensure(run?.repository?.full_name===REPO&&run.head_repository?.full_name===REPO&&Number.isSafeInteger(run.repository.id)&&run.repository.id===run.head_repository.id,'同仓身份');
 ensure(Number.isSafeInteger(run.id)&&run.status==='completed'&&run.conclusion==='success','成功run');
 ensure(Number.isSafeInteger(run.run_attempt)&&run.run_attempt>0,'run attempt');
 ensure(run.head_branch==='main'&&/^[0-9a-f]{40}$/.test(run.head_sha),'主线SHA');
}
function validatePilot(run){
 validateMainRun(run);
 ensure(['push','workflow_dispatch'].includes(run.event)&&run.path===WORKFLOW,'主线事件/工作流');
}
export function validateSourceRun(run,mainSha){
 validatePilot(run);
 ensure(/^[0-9a-f]{40}$/.test(mainSha)&&run.head_sha===mainSha,'固定当前main SHA（禁止旧run回退）');return run;
}
export function selectArtifact(artifacts,name,run){
 const matches=artifacts.filter(a=>a.name===name);ensure(matches.length===1,'artifact缺失/歧义');
 const a=matches[0],w=a.workflow_run;
 ensure(Number.isSafeInteger(a.id)&&!a.expired&&w?.id===run.id&&w.head_sha===run.head_sha&&w.head_branch==='main'&&w.repository_id===run.repository.id&&w.head_repository_id===run.repository.id,'artifact所属run/仓库');return a;
}
export function readArtifactJson(bytes,name){
 ensure(['head.json','report.json','receipt.json'].includes(name)&&bytes.length<32*1024*1024,'artifact限制');
 const dir=mkdtempSync(join(tmpdir(),'phone-deploy-evidence-')),file=join(dir,'input.zip');
 try{writeFileSync(file,bytes,{mode:0o600});const names=execFileSync('unzip',['-Z1',file],{encoding:'utf8',maxBuffer:1024*1024}).trim().split('\n');
  ensure(names.filter(n=>n===name).length===1,'固定JSON文件缺失/重复');
  return JSON.parse(execFileSync('unzip',['-p',file,name],{encoding:'utf8',maxBuffer:16*1024*1024}));
 }finally{rmSync(dir,{recursive:true,force:true});}
}
function scopedEvidence(zip,scope,sha){
 const snapshot=readArtifactJson(zip,'head.json').snapshot,report=readArtifactJson(zip,'report.json'),receipt=readArtifactJson(zip,'receipt.json');
 const sourceMatches=source=>source?.repo===REPO&&source.head_revision===sha;
 ensure(snapshot?.scope===scope&&snapshot.repo===REPO&&snapshot.revision===sha,'snapshot scope/来源');
 ensure(report?.scope===scope&&sourceMatches(report.source),'report scope/来源');
 ensure(receipt?.scope==='declared_pilot_regressions'&&receipt.verdict==='PASS'&&sourceMatches(receipt.source),'receipt scope/来源/结果');
 ensure(/^[0-9a-f]{64}$/.test(snapshot.snapshot_sha256||'')&&report.snapshot_sha256===snapshot.snapshot_sha256&&receipt.snapshot_sha256===snapshot.snapshot_sha256,'scope快照回执绑定');
 ensure(/^[0-9a-f]{64}$/.test(report.assertion_plan_sha256||'')&&receipt.assertion_plan_sha256===report.assertion_plan_sha256&&receipt.report_sha256===createHash('sha256').update(JSON.stringify(report)).digest('hex'),'scope报告回执绑定');
 if(scope==='cecelia-device-patrol-definitions'||scope===BILIBILI_PILOT_SCOPE){
  const {snapshot_sha256,...body}=snapshot;
  ensure(snapshot_sha256===digest(body),'第三scope快照正文摘要');
  ensure(report.assertion_plan_sha256===digest(deploymentAssertionPlan(report,snapshot)),'第三scope断言计划摘要');
 }
 return {snapshot,report,receipt};
}
// 仅恢复路由来源，不是Pilot/业务PASS；实际恢复权威仍是原生release与两机持久journal。
export async function recoverySource(sha,github){
 ensure(/^[0-9a-f]{40}$/.test(sha||''),'恢复必须显式完整SHA');
 const main=(await github(`repos/${REPO}/git/ref/heads/main`)).object.sha;
 ensure(/^[0-9a-f]{40}$/.test(main),'主线SHA');
 const ancestry=await github(`repos/${REPO}/compare/${main}...${sha}`);
 ensure(['identical','behind'].includes(ancestry.status)&&ancestry.merge_base_commit?.sha===sha,'恢复源必须是主线已合并祖先');
 return {source_repo:REPO,source_commit:sha};
}
async function listRunArtifacts(runPath,github){
 const path=runPath+'/artifacts?per_page=100';
 const first=await github(path);
 const total=first.total_count;
 const artifacts=[];
 for(let page=1;page===1||artifacts.length<total;page++){
  const listing=page===1?first:await github(path+'&page='+page);
  ensure(Number.isSafeInteger(total)&&total>=0&&listing.total_count===total&&
   listing.artifacts?.length===Math.min(100,total-artifacts.length),'artifact分页不完整');
  artifacts.push(...listing.artifacts);
 }
 return artifacts;
}
async function pilotEvidence(runId,github,candidateSha,expectedAttempt,automatic){
 ensure(/^[1-9]\d{0,14}$/.test(String(runId))&&Number.isSafeInteger(Number(runId)),'run_id');
 ensure(expectedAttempt===undefined||/^[1-9]\d{0,14}$/.test(String(expectedAttempt)),'触发run attempt');
 const mainSha=automatic?undefined:(await github(`repos/${REPO}/git/ref/heads/main`)).object.sha;
 if(candidateSha){
  ensure(/^[0-9a-f]{40}$/.test(candidateSha),'显式候选SHA');
  const ancestry=await github(`repos/${REPO}/compare/${mainSha}...${candidateSha}`);
  ensure(['identical','behind'].includes(ancestry.status)&&ancestry.merge_base_commit?.sha===candidateSha,'候选必须是主线已合并祖先');
 }
 const runPath=`repos/${REPO}/actions/runs/${runId}`;
 const sourcePath=expectedAttempt===undefined?runPath:`${runPath}/attempts/${expectedAttempt}`;
 const run=await github(sourcePath);
 if(automatic)validatePilot(run);
 else validateSourceRun(run,candidateSha||mainSha);
 ensure(run.id===Number(runId),'请求run身份');
 ensure(expectedAttempt===undefined||run.run_attempt===Number(expectedAttempt),'请求run attempt身份');
 const artifacts=await listRunArtifacts(runPath,github);
 const names=SCOPES.map(scope=>`pilot-release-verification-${scope}-${run.head_sha}`);
 const legacy=expectedAttempt===undefined&&candidateSha&&!artifacts.some(artifact=>
  names.some(name=>artifact.name.startsWith(`${name}-attempt-`)));
 const artifactName=scope=>`pilot-release-verification-${scope}-${run.head_sha}${legacy?'':`-attempt-${run.run_attempt}`}`;
 const scopes=[...SCOPES];
 if(artifacts.some(artifact=>artifact.name===artifactName(BILIBILI_PILOT_SCOPE)))scopes.push(BILIBILI_PILOT_SCOPE);
 const selected=scopes.map(scope=>({
  scope,artifact:selectArtifact(artifacts,artifactName(scope),run),
 }));
 const [zenithjoy,commander,patrol,bilibili]=await Promise.all(selected.map(async({scope,artifact})=>scopedEvidence(await github(`repos/${REPO}/actions/artifacts/${artifact.id}/zip`,true),scope,run.head_sha)));
 return {run:{id:run.id,sha:run.head_sha,repo:REPO,event:run.event,path:run.path,branch:'main',...(legacy?{}:{attempt:run.run_attempt})},...zenithjoy,commander,patrol,...(bilibili?{bilibili}:{})};
}
export async function downloadDeploymentEvidence(runId,github,candidateSha,expectedAttempt){
 return pilotEvidence(runId,github,candidateSha,expectedAttempt,false);
}

const deployWorkflow='deploy-phone-adb-controller.yml';
const sshStep='SSH 到 mmv 部署两机 + drift-check + Bark 通知';
async function deployedBase(github){
 const actions=`repos/${REPO}/actions`;
 const history=await github(`${actions}/workflows/${deployWorkflow}/runs?event=workflow_run&status=success&branch=main&per_page=30`);
 for(const run of history.workflow_runs){
  validateMainRun(run);
  ensure(run.event==='workflow_run'&&run.path===`.github/workflows/${deployWorkflow}`,'候选部署来源');
  const {jobs}=await github(`${actions}/runs/${run.id}/attempts/${run.run_attempt}/jobs`);
  const matches=jobs.filter(job=>job.steps?.some(step=>step.name===sshStep));
  ensure(matches.length===1,'候选部署任务');
  const [job]=matches;
  ensure(Number.isSafeInteger(job.id)&&job.run_id===run.id&&job.run_attempt===run.run_attempt&&job.status==='completed'&&job.conclusion==='success','候选部署任务来源');
  const steps=job.steps.filter(step=>step.name===sshStep);
  ensure(steps.length===1,'候选部署步骤');
  if(steps[0].conclusion==='skipped')continue;
  ensure(steps[0].conclusion==='success','候选部署结果');
  // workflow_run 的 head_sha 是调度时的 main，不一定是实际进入 SSH 的 Pilot。
  const marker=/^phone-candidate ([a-f0-9]{40})$/.exec(run.display_title);
  if(marker)return marker[1];
  if(run.display_title!=='Deploy phone-adb-controller to mmv+xian-m4')return null;
  const log=await github(`${actions}/jobs/${job.id}/logs`,true);
  const legacy=[...log.toString().matchAll(/^\d{4}-\d\d-\d\dT[\d:.]+Z   DEPLOY_SHA: ([a-f0-9]{40})\r?$/gm)];
  return legacy.length===1?legacy[0][1]:null;
 }
 return null;
}

export async function automaticCandidate(runId,github,expectedAttempt,root=process.cwd()){
 ensure(expectedAttempt!==undefined,'触发run attempt缺失');
 const bundle=await pilotEvidence(runId,github,undefined,expectedAttempt,true);
 const sha=bundle.run.sha;
 const git=(...args)=>execFileSync('git',args,{cwd:root,stdio:['ignore','pipe','pipe']});
 const unchanged=(from,to)=>{
  git('merge-base','--is-ancestor',from,to);
  return git('rev-list','--full-history','-1',from+'..'+to,'--','services/phone-adb-controller','package-lock.json',
   ...BILIBILI_COMPONENT_PATHS,'product-map/contracts/douyin_*.yaml',
   '.skills-source.json','product-map/workflow-skill-sources.json','scripts/skills-source.py').length===0;
 };
 let base=null,unrelated=false;
 try{
  base=await deployedBase(github);
  unrelated=base!==null&&unchanged(base,sha);
 }catch{
  base=null;
 }
 const main=(await github(`repos/${REPO}/git/ref/heads/main`)).object.sha;
 ensure(/^[a-f0-9]{40}$/.test(main),'主线SHA');
 if(unrelated)ensure(hasBilibiliPilotSource(root,sha)===Boolean(bundle.bilibili),'B站独立Pilot证据与源码不符');
 if(sha!==main){
  ensure(unrelated&&unchanged(sha,main),'过时 Pilot 缺少无关变更证明');
  return {decision:'superseded',sha,base,main};
 }
 if(unrelated)return {decision:'unrelated',sha,base,main};
 return {decision:'deploy',sha,base,main,bundle};
}
if(process.argv[1]&&realpathSync(process.argv[1])===realpathSync(fileURLToPath(import.meta.url))){
 try{const github=async(path,binary=false)=>{const bytes=execFileSync('gh',['api',path],{maxBuffer:32*1024*1024,stdio:['ignore','pipe','pipe']});return binary?bytes:JSON.parse(bytes.toString());};
  const mode=process.argv[5]||'candidate';ensure(['candidate','maintenance-install','maintenance-recover','promote','recover','rollback'].includes(mode),'操作类型');
  const restoring=['recover','rollback','maintenance-recover'].includes(mode);
  const expectedAttempt=process.argv[6]||undefined;
  let bundle;
  if(process.env.GITHUB_EVENT_NAME==='workflow_run'){
   ensure(mode==='candidate'&&!process.argv[4],'自动事件仅准备 Pilot 候选');
   const result=await automaticCandidate(process.argv[2],github,expectedAttempt);
   console.log(`phone-candidate decision=${result.decision} base=${result.base||'unknown'} pilot=${result.sha} main=${result.main}`);
   bundle=result.bundle;
   if(!bundle&&process.env.GITHUB_OUTPUT)appendFileSync(process.env.GITHUB_OUTPUT,`decision=${result.decision}\n`);
  }else{
   bundle=restoring?await recoverySource(process.argv[4],github):await downloadDeploymentEvidence(process.argv[2],github,process.argv[4]||undefined,expectedAttempt);
  }
  if(bundle){
   writeFileSync(process.argv[3],JSON.stringify(bundle)+'\n',{mode:0o600});
   if(process.env.GITHUB_OUTPUT)appendFileSync(process.env.GITHUB_OUTPUT,`decision=deploy\nsha=${restoring?bundle.source_commit:bundle.run.sha}\nrun_id=${restoring?'':bundle.run.id}\n`);
  }
 }catch{process.stderr.write('部署CI证据来源或固定JSON不满足要求；未发起部署。\n');process.exitCode=1;}
}
