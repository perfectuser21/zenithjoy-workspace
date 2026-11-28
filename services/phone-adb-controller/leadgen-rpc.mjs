import {readPublicDomainSamplingProof} from './public-domain-sampling.mjs';
import {publicDomainPgRequired,loadPublicDomainPg,verifyPublicDomainTask,verifyPublicDomainCompany,verifyPublicDomainCompanyBinding,verifyManagedOutreachRelay,standaloneAgentScoringContext,standaloneCollectionClaimScope} from './public-domain-pg.mjs';
// mmv执行端：每次请求先核固定发布SHA及完整声明文件，再允许队列或模型动作。
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { hostname } from 'node:os';
import { deploymentTarget } from './runtime-host.mjs';
const root = dirname(fileURLToPath(import.meta.url));
const exec = promisify(execFile);
const require = createRequire(import.meta.url);

function trustedShort(value) {
  if(typeof value!=='string'||!/^https:\/\/v\.douyin\.com\/[A-Za-z0-9_-]+\/?(?:\?[^\s#]*)?(?:#[^\s]*)?$/.test(value))throw Error('RPC_SHARE_LINK_INVALID');
  return value;
}

// 只解析本次已复制的受信短链；不抓正文，不从标题猜ID，不动PG。
export async function resolveCopiedShareLink(value,{execute=exec}={}) {
  let url=trustedShort(value);
  for(let hop=0;hop<2;hop++){
    let stdout;
    try {({stdout}=await execute('curl',['-sS','-I','--connect-timeout','5','--max-time','10','-A','Mozilla/5.0',url],{timeout:12000,maxBuffer:1024*1024}));}
    catch {throw Error('RPC_SHARE_LINK_NETWORK');}
    const lines=stdout.split(/\r?\n/),statuses=lines.filter(s=>/^HTTP\//.test(s));
    const status=statuses.at(-1)?.match(/^HTTP\/\S+\s+(\d{3})/)?.[1];
    const location=lines.filter(s=>/^location:/i.test(s)).at(-1)?.replace(/^location:\s*/i,'').trim();
    if(!/^3\d\d$/.test(status||'')||!location)throw Error('RPC_SHARE_LINK_HTTP');
    let next;try {next=new URL(location);}catch {throw Error('RPC_SHARE_LINK_UNTRUSTED');}
    if(next.protocol!=='https:'||!['v.douyin.com','www.douyin.com','www.iesdouyin.com'].includes(location.split('/')[2])||next.username||next.password)throw Error('RPC_SHARE_LINK_UNTRUSTED');
    const match=next.pathname.match(/^\/(?:share\/)?(video|note)\/([0-9]{16,24})\/?$/);
    if(match&&['www.douyin.com','www.iesdouyin.com'].includes(next.hostname))return {resolved_url:`https://www.douyin.com/${match[1]}/${match[2]}`,content_id:match[2],content_type:match[1]};
    try {url=trustedShort(location);}catch {throw Error('RPC_SHARE_LINK_ID_MISSING');}
  }
  throw Error('RPC_SHARE_LINK_ID_MISSING');
}

export function verifyRpcSource(source, { read = readFileSync, base = root } = {}) {
  if (!/^[a-f0-9]{40}$/.test(source?.commit || '') || !Array.isArray(source.files) || !source.files.length) throw Error('RPC_SOURCE_MISSING');
  const manifest = JSON.parse(read(resolve(base, 'deployment-manifest.json'), 'utf8'));
  if (manifest.source_commit !== source.commit) throw Error('RPC_SOURCE_REVISION_MISMATCH');
  for (const file of source.files) {
    if (!/^[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*$/.test(file.path || '')
        || file.path.split('/').some(p => p === '..' || p === '.') || !/^[a-f0-9]{64}$/.test(file.sha256 || '')) throw Error('RPC_SOURCE_PATH_INVALID');
    let bytes;try{bytes=read(resolve(base,file.path));}catch(error){if(error.code==='ENOENT')throw Error(`RPC_SOURCE_DEPENDENCY_MISSING:${file.path}`);throw error;}
    const actual = createHash('sha256').update(bytes).digest('hex');
    if (actual !== file.sha256) throw Error('RPC_SOURCE_BYTES_MISMATCH');
  }
  for (const path of ['runtime/runtime-policy.json','runtime/runtime-policy-sdk33.json','official-owner-read-connection.mjs','official-skill-owner.mjs','device-epoch-fence-stop-continuation.mjs','device-epoch-fence-diagnostic-recovery.mjs','raw-turn-budget.mjs','native-phone-runtime.mjs','native-phone-vision.mjs','native-phone-vision-step.py','locate-element.py','native-phone-clip-state.mjs','native-phone-adb-read.mjs','native-phone-command-source.mjs','adb-shell-v2.mjs','adb-shell-v2-protocol.mjs','native-phone-local-producer.mjs','native-phone-ui.mjs','native-phone-ui-step.py','native-phone-search-macros.mjs','native-phone-search-step.py','native-phone-link-macros.mjs','native-phone-link-step.py','native-phone-queue.mjs','native-phone-preflight-adapter.mjs','native-phone-link-resolver.mjs','douyin-phone-adb','search-video-tab.py','clipboard-widget-cancel.py','config/native-phone-command-sources.json','config/native-phone-pillow-mmv.json','config/native-phone-pillow-xian-m4.json','config/native-phone-reviews/xiaolongxia-sdk35-xian-m4.md','config/native-phone-reviews/jinoshengyuan-work-sdk36-xian-m4.json','config/native-phone-reviews/yueshengyun-work-sdk34-xian-m4.json','config/native-phone-reviews/cloud-phone-test-sdk31.md','native-scoring-workflow.mjs','native-scoring-runtime.mjs','native-scoring-producers.mjs','native-scoring-control.mjs','native-activity-authority.mjs','native-task-lease.mjs','native-scoring-readback.mjs','preflight-judge.mjs','preflight-local-leaves.mjs','preflight-local-step.py','preflight-metadata.mjs','preflight-native-domain.mjs','preflight-pg-stream.mjs','preflight-phone-driver.mjs','preflight-control-scope.mjs','preflight-phone-scope.mjs','config/preflight-control-hosts.json','preflight-pg-dependencies.mjs','preflight-pg-lock.json','central-device-lease.mjs','brain-authority-get.mjs','outreach-order-lock.py','leadgen-outreach-scope.js','queued-recipient-evidence.js','judge-recipient.js','leadgen-outreach-bridge.js','lead-fields-lib.js','nickname-match-lib.js','queued-comment-history.js','leadgen-rpc.mjs','leadgen-queue.js','leadgen-score-context.js','leadgen-committed-partial.js','leadgen-frozen-policy-evidence.js','leadgen-response-recovery.js','leadgen-score-exclusion.js','leadgen-comment-admission.js','leadgen-sampled-admission.js','leadgen-comment-admission-authority.js','producer-pending-claim.js','qualification-quarantine-recovery-102n.js','qualification-quarantine-recovery-102n-authority.js','single-video-recovery.js','single-video-recovery-authority.js','single-video-recovery-0353.js','single-video-recovery-0353-authority.js','leadgen-policy-review.js','leadgen-scoring-handler.mjs','commander-model-receipt.mjs','activity-commander.mjs','leadgen-runner-adapter.mjs','common-runner/activity-runtime.js','common-runner/activity-contract.js','common-runner/activity-process.js','common-runner/activity-judgment.js','common-runner/runner-commander-bridge.js','common-runner/package.json','common-runner/source.json','skills/runner-commander/SKILL.md','commander/AGENTS.md','commander/skills/workflow-commander/SKILL.md','skills/leadgen-activity-execution.md','skills/douyin-leadgen-activity-101-collect-videos/SKILL.md','skills/douyin-leadgen-activity-102-preflight/SKILL.md','skills/douyin-leadgen-activity-102-dedup/SKILL.md','skills/douyin-leadgen-activity-102-qualification/SKILL.md','skills/douyin-leadgen-activity-102-collection/SKILL.md','skills/douyin-leadgen-activity-102-cleanup/SKILL.md','skills/douyin-leadgen-activity-103-scoring/SKILL.md','skills/douyin-leadgen-activity-103-mark-leads/SKILL.md','skills/douyin-leadgen-activity-104-preflight/SKILL.md','skills/douyin-leadgen-activity-104-send-dm/SKILL.md','skills/douyin-leadgen-activity-104-write-back/SKILL.md','skills/douyin-leadgen-activity-104-cleanup/SKILL.md','activity-skill-executor.mjs','activity-skill-primary-broker.mjs','leadgen-agent-tools.mjs','leadgen-agent-artifacts.mjs','own-accounts-lib.js','activity-skill-recovery.mjs','activity-skill-broker.mjs','activity-skill-tool.mjs','leadgen-skill-agent.mjs','leadgen-client.mjs','native-operation-receipt.mjs','runtime-definition.mjs','producer-descriptor.mjs','no-comments-evidence.mjs','comment-count-evidence.py','runtime-host.mjs','runtime-release.mjs','commander/wf-agent-handoff.py','commander/wf-agent-lib.py','discovery-metrics.js','discovery-metrics-queue.js','leadgen-db-lib.js',
    'leadgen-outreach-orders.js','next-outreach-lib.js','dm-rate-ramp-lib.js','config/leadgen-outreach-rate-ramp.json',
    'leadgen-db-connect.js','company-config-lib.js','judge-video.js','judge-video-lib.js','judge-jev.js','judge-comment.js','qualify-video.js',
    'transcribe-qwen-audio.js','line-routes.js','stats-line.js','next-keywords.js','keyword-enabled-lib.js',
    'verify-step.mjs','step-judge.mjs','checks/probes-lib.js','checks/schema.json',
    'checks/douyin-video-discovery.yaml','checks/douyin-video-processing.yaml','checks/douyin-comment-scoring.yaml',
    'checks/douyin-lead-outreach.yaml','plans/douyin_video_discovery.steps.json','plans/douyin_video_processing.steps.json',
    'plans/douyin_comment_scoring.steps.json','plans/douyin_lead_outreach.steps.json']) {
    if (!source.files.some(f => f.path === path)) throw Error(`RPC_SOURCE_DEPENDENCY_MISSING:${path}`);
  }
}

export async function handleRpc(input, deps = {}) {
  (deps.verify || verifyRpcSource)(input.source);
  let pool;
  const isPublic=publicDomainPgRequired(root);
  let relayedOutreach,authorizeWrite;
  if(Object.hasOwn(input,'managed_outreach')){
    const deployment=JSON.parse(readFileSync(resolve(root,'deployment-manifest.json'),'utf8'));
    if(isPublic||deployment.target!=='mmv'||deploymentTarget(hostname())!=='mmv')throw Error('RPC_OUTREACH_AUTHORITY_HOST');
    const {readBrain}=await import('./device-epoch-fence-review.mjs');
    authorizeWrite=()=>verifyManagedOutreachRelay({input,environment:deployment.environment,read:readBrain});
    relayedOutreach=await authorizeWrite();
  }
  if(isPublic&&['commander','commander_readback','activity_skill','activity_skill_authority','activity_skill_stop'].includes(input.kind))throw Error('RPC_PUBLIC_DOMAIN_OPERATION_REFUSED');
  if(isPublic&&['outreach','outreach_policy'].includes(input.kind)
   &&(deps.pool||!input.source.files.some(file=>file.path==='standalone-outreach-tools.mjs')))throw Error('RPC_PUBLIC_DOMAIN_OPERATION_REFUSED');
  if(isPublic&&!deps.pool)await verifyPublicDomainTask({runtimeRoot:root,input});
  const fixedPool=isPublic&&!deps.pool?loadPublicDomainPg({runtimeRoot:root,input}):null;
  const getPool=()=>fixedPool||require('./leadgen-db-connect.js').getPool();
  try {
    if(fixedPool)await verifyPublicDomainCompany({runtimeRoot:root,pool:fixedPool});
    if(relayedOutreach){
      pool=getPool();
      await verifyPublicDomainCompanyBinding({company:relayedOutreach.company,scope:relayedOutreach,pool,runTag:relayedOutreach.run_tag});
    }
    if(input.kind==='outreach'){pool??=deps.pool||getPool();return {ok:true,result:await require('./leadgen-outreach-orders.js').outreachRequest(input.request,{sourceCommit:input.source.commit,pool,authorizeWrite,managedOutreach:isPublic||Boolean(relayedOutreach)})};}
    if(input.kind==='outreach_policy'){pool=deps.pool||getPool();return {ok:true,result:await require('./leadgen-outreach-orders.js').outreachPolicy(input,{pool})};}
    if(input.kind==='resolve_share_link')return {ok:true,result:await resolveCopiedShareLink(input.url,{execute:deps.resolveExec||exec})};
    if(['activity_skill','activity_skill_authority','activity_skill_stop'].includes(input.kind)){
      if(input.request?.source_commit!==input.source.commit)throw Error('RPC_SKILL_SOURCE_MISMATCH');
      const {runSkillAgent,stopSkillAgent,skillAuthority,verifySkillRequest}=await import('./leadgen-skill-agent.mjs');
      await verifySkillRequest(input.request);
      if(input.kind==='activity_skill_stop')return {ok:true,result:await stopSkillAgent(input.request)};
      return input.kind==='activity_skill_authority'?{ok:true,authorized:skillAuthority(input.request)}:{ok:true,result:await runSkillAgent(input.request)};
    }
    if (input.kind === 'commander_readback') {
      if(input.receipt?.source_commit!==input.source.commit)throw Error('RPC_COMMANDER_SOURCE_MISMATCH');
      const {readReturnedCommanderTurn}=await import('./commander-owner-state.mjs');
      return {ok:true,decision:await readReturnedCommanderTurn(input.receipt,{home:deps.commanderHome,requireNonce:true})};
    }
    if (input.kind === 'commander') {
      if(input.receipt?.source_commit!==input.source.commit)throw Error('COMMANDER_SOURCE_MISMATCH');
      const {verifyCommanderWorkspace}=await import('./leadgen-skill-agent.mjs');
      verifyCommanderWorkspace({home:deps.commanderHome});
      const { openClawCommander } = await import('./activity-commander.mjs');
      return { ok: true, decision: await openClawCommander({execute:deps.commanderExecute,home:deps.commanderHome})(input.receipt) };
    }
    if (input.kind === 'keywords') {
      pool = deps.pool || getPool();
      const result = await require('./next-keywords.js').companyKeywords(pool,
        { lineHint: input.line, runId: input.run, limit: input.limit, keywords: input.keywords }, deps);
      return { ok: true, result: result.keywords, config: result.config };
    }
    if(input.kind==='verify'){
      const names={douyin_video_discovery:'douyin-video-discovery',douyin_video_processing:'douyin-video-processing',
        douyin_comment_scoring:'douyin-comment-scoring',douyin_lead_outreach:'douyin-lead-outreach'};
      const name=names[input.workflow];if(!name)throw Error('RPC_VERIFY_WORKFLOW_INVALID');
      const {loadChecks}=require('./checks/probes-lib.js');
      const {doc,errors}=loadChecks(resolve(root,'checks',`${name}.yaml`),resolve(root,'checks/schema.json'));
      if(errors.length)throw Error('RPC_VERIFY_CHECKS_INVALID');
      const spec=JSON.parse(readFileSync(resolve(root,'plans',`${input.workflow}.steps.json`),'utf8'));
      const {runProbes,runSteps,resolveLineKey}=await import('./verify-step.mjs');
      pool=deps.pool||getPool();
      const params={runTag:input.run,lineKey:resolveLineKey(input.line),metrics:input.metrics||{},word:''};
      const probes=await runProbes({doc,stage:input.stage,params,deps:{pool},timeoutMs:45000});
      const steps=await runSteps({spec,stage:input.stage,params,deps:{pool},timeoutMs:45000});
      return {ok:true,result:{...probes,steps}};
    }
    pool = deps.pool || getPool();
    if (input.kind === 'queue') {
      const collectOp=input.request?.op;
      if(['collect_source_read','collect_claim','qualification_policy','qualification_submit','collect_comment_readback'].includes(collectOp)){
        if(!fixedPool||!input.source.files.some(file=>file.path==='standalone-collection-tools.mjs'))throw Error('RPC_COLLECTION_CLAIM_AUTHORITY');
        const scope=standaloneCollectionClaimScope({runtimeRoot:root,input});
        const collection=require('./standalone-collection-tools.mjs');
        const operation={collect_source_read:'readStandaloneCollectionSource',collect_claim:'claimStandaloneCollectionVideo',qualification_policy:'readStandaloneCollectionPolicy',
          qualification_submit:'recordStandaloneCollectionQualification',collect_comment_readback:'readStandaloneCollectionComment'}[collectOp];
        return {ok:true,result:await collection[operation](pool,input.request,scope)};
      }
      const scoring=fixedPool?standaloneAgentScoringContext({runtimeRoot:root,input}):{};
      if(input.request?.op==='score_committed_scope') {
        if(!scoring.agentScoreIdentity||!input.source.files.some(file=>file.path==='standalone-scoring-tools.mjs')){
          throw Error('AGENT_SCORE_AUTHORITY_REQUIRED');
        }
        const {selectStandaloneScoringComment}=require('./standalone-scoring-tools.mjs');
        return {ok:true,result:await selectStandaloneScoringComment(pool,input.request,scoring)};
      }
      return {ok:true,result:await require('./leadgen-queue.js').queueRequest(pool,input.request,{
        sourceCommit:input.source.commit,execution:input.source.execution,...scoring,
        ...(isPublic?{sampledAdmission:{readProof:sourceRun=>readPublicDomainSamplingProof({runtimeRoot:root,sourceRun,lineKey:require('./line-routes.js').routeOf(input.request.line).key})}}:{}),
        resolveHistoryUrl:url=>resolveCopiedShareLink(url,{execute:deps.resolveExec||exec}),
      })};
    }
    if (input.kind === 'qualify') {
      const args = input.request;
      if (!['judge'].includes(args?.cmd) || !/^\d{16,24}$/.test(args.videoId || '')) throw Error('RPC_QUALIFY_INVALID');
      if (args.audio && !/^\/tmp\/(?:qa|qv)-[a-zA-Z0-9_.-]+$/.test(args.audio)) throw Error('RPC_AUDIO_PATH_INVALID');
      return { ok: true, result: await require('./qualify-video.js').runQualify({ cmd: args.cmd, args, pool }) };
    }
    throw Error('RPC_KIND_INVALID');
  } finally { if (!deps.pool && (pool||fixedPool)) await (pool||fixedPool).end(); }
}

const recoveryReasons=new Set([
  'SCOPE_INVALID','AUTHORITY_UNAVAILABLE','AUTHORITY_INVALID','OLD_RUN_UNKNOWN',
  'ROW_SCOPE_INVALID','POLICY_SCOPE_INVALID','VIDEO_SCOPE_INVALID','DOWNSTREAM_PRESENT',
  'RECEIPT_INVALID','READBACK_INVALID','WRITE_FAILED','COMMIT_UNKNOWN_READBACK_REQUIRED',
  'CONNECTION_FAILED','BEGIN_FAILED','LOCK_FAILED','ROW_READ_FAILED','AUDIT_READ_FAILED',
  'POLICY_READ_FAILED','VIDEO_READ_FAILED','DOWNSTREAM_READ_FAILED',
  'AUTHORITY_RECHECK_FAILED','UPDATE_FAILED','AUDIT_WRITE_FAILED','ROLLBACK_UNKNOWN',
]);

// Only fixed recovery reasons cross the process boundary. Never send a database
// exception, SQL text, connection string, or arbitrary FALSE_EXCLUSION_* suffix.
export function rpcFailureReceipt(error) {
  if(error?.executionStopped===false)return {ok:false,error:'RPC_EXECUTION_STOP_UNKNOWN',
    execution_stopped:false,external_effect:'unknown'};
  const message=String(error?.message||'');
  const recovery=message.match(/^FALSE_EXCLUSION_([A-Z_]+)$/);
  if(recovery&&recoveryReasons.has(recovery[1])){
    const unresolved=['COMMIT_UNKNOWN_READBACK_REQUIRED','ROLLBACK_UNKNOWN'].includes(recovery[1]);
    return {ok:false,error:`RPC_RECOVERY_STAGE:${recovery[1]}`,
      ...(unresolved?{execution_stopped:false,external_effect:'unknown'}:{})};
  }
  const code=/^RPC_[A-Z_]+(?::[a-zA-Z0-9_.-]+)?$/.test(message)
    ?message:'RPC_OPERATION_FAILED';
  return {ok:false,error:code};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.stdout.write(JSON.stringify(await handleRpc(JSON.parse(readFileSync(0, 'utf8')))) + '\n'); }
  catch (error) {
    process.stdout.write(JSON.stringify(rpcFailureReceipt(error)) + '\n'); process.exitCode = 1;
  }
}
