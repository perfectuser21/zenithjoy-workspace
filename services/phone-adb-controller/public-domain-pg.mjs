import outreachScope from './leadgen-outreach-scope.js';
import {readFileSync,existsSync,realpathSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {readFrozen,canonical,digest,assertExecutionMode} from './runtime-definition.mjs';
import {standaloneScope,standaloneTaskProjectionMatches,standaloneExecutionContextMatches} from './standalone-skill-authority.mjs';
import {loadPreflightPg} from './preflight-pg-dependencies.mjs';
import {validatePublicDomainIdentity,publicDomainTaskProjectionMatches} from './public-domain-authority.mjs';
import {fetchBrainAuthorityGet} from './brain-authority-get.mjs';
const fail=()=>{throw Error('PUBLIC_DOMAIN_PG_SCOPE');};
function frozenDomain(frozen){
 if(frozen.standalone_skill!==undefined){
  let scope;try{scope=standaloneScope(frozen);}catch{fail();}
  const p=frozen.standalone_skill;if(p.scope_sha256!==digest(scope)||canonical(p.scope)!==canonical(scope))fail();
  return {p,scope};
 }
 return {p:frozen.public_domain,scope:null};
}
export function publicDomainPgRequired(runtimeRoot){const file=join(dirname(runtimeRoot),'run-definition.json');if(!existsSync(file))return false;const f=JSON.parse(readFileSync(file,'utf8'));return Boolean(f.public_domain||f.standalone_skill);}
export async function verifyPublicDomainTask({runtimeRoot,input,env=process.env}){
 const {p,scope}=frozenDomain(readFrozen(dirname(runtimeRoot)));
 if(input&&(scope?.workflow_key==='douyin_lead_outreach'||['outreach','outreach_policy'].includes(input.kind)))assertStandaloneOutreachRequest(scope,input);
 return readPublicDomainClaim({identity:p,scope,env});
}
export async function readPublicDomainClaim({identity:p,scope,env=process.env}){
 const b=p?.run_binding;
 if(!p||!env.BRAIN_URL||!env.BRAIN_INTERNAL_TOKEN)fail();
 const url=new URL(`/api/brain/tasks/${encodeURIComponent(p.task_id)}`,env.BRAIN_URL);
 const readFailure=(phase,cause)=>Object.assign(Error('PUBLIC_DOMAIN_PG_SCOPE'),{code:'PUBLIC_DOMAIN_TASK_GET_'+phase,...(cause?{cause}:{})});
 let response,task;
 try{response=await fetchBrainAuthorityGet(url,{headers:{Authorization:'Bearer '+env.BRAIN_INTERNAL_TOKEN},timeoutMs:10000});}
 catch(error){throw readFailure('TRANSPORT',error);}
 if(!response.ok)throw readFailure('HTTP');
 try{task=await response.json();}catch(error){throw readFailure('BODY',error);}
 const projection={identity:p,binding:{id:b.run_binding_id,run_id:p.run_id,task_id:p.task_id,workflow_id:b.workflow_id,workflow_definition_version_id:b.workflow_definition_version_id,attempt_key:b.attempt_key,activities:b.activities}};
 if(p.protocol==='codex-exec-v1'?!standaloneTaskProjectionMatches(task,p,scope):!publicDomainTaskProjectionMatches(task,projection))fail();
 return {run_id:p.run_id,task_id:p.task_id,binding_id:b.run_binding_id,claim_verified:true,claim:{claimed_by:task.claimed_by,claimed_at:task.claimed_at}};
}
export async function verifyPublicDomainCompany({runtimeRoot,pool,env=process.env}){
 const {p,scope}=frozenDomain(readFrozen(dirname(runtimeRoot)));
 return verifyPublicDomainCompanyBinding({company:p?.company,scope,pool,runTag:env.WFR_TAG});
}
export async function verifyPublicDomainCompanyBinding({company:c,scope,pool,runTag}){
 if(!c)fail();
 const matches=row=>row?.company_id===c.company_id&&row?.tenant_id===c.tenant_id&&Number(row?.version)===c.version&&row?.status==='enabled'&&row?.policy_id===c.policy_id;
 if(scope){
  // 独立任务的line可解析到现行配置；先核唯一映射仍是本轮冻结公司，不能只核一个自选company ID。
  const profiles=(await pool.query(`SELECT company_id,tenant_id,config_version AS version,config_status AS status,runtime_config->>'policy_id' AS policy_id,runtime_config->'routing'->>'line_key' AS line_key
 FROM zenithjoy.tenant_company_profiles WHERE runtime_config->'routing'->>'line_key'=$1`,[scope.line])).rows;
  if(profiles.length!==1||!matches(profiles[0])||profiles[0].line_key!==scope.line||runTag!==scope.run_tag)fail();
 }

 const rows=(await pool.query(`SELECT company_id,tenant_id,version,snapshot->>'config_status' AS status,snapshot->'runtime_config'->>'policy_id' AS policy_id
 FROM zenithjoy.company_config_runs WHERE company_id=$1 AND tenant_id=$2 AND run_id=$3`,[c.company_id,c.tenant_id,runTag])).rows;
 const actual=rows.length?rows:(await pool.query(`SELECT company_id,tenant_id,config_version AS version,config_status AS status,runtime_config->>'policy_id' AS policy_id
 FROM zenithjoy.tenant_company_profiles WHERE company_id=$1 AND tenant_id=$2`,[c.company_id,c.tenant_id])).rows;
 if(actual.length!==1||!matches(actual[0]))fail();
 return {company_id:c.company_id,tenant_id:c.tenant_id,version:c.version,policy_id:c.policy_id,verified:true};
}
export function loadPublicDomainPg({runtimeRoot,input,env=process.env}){
 if(['NODE_PATH','NODE_OPTIONS','NODE_PG_FORCE_NATIVE'].some(k=>env[k]))fail();
 const dir=env.WFR_RUN_DIR;
 if(!dir||realpathSync(dir)!==dir||realpathSync(runtimeRoot)!==join(dir,'runtime')||env.WF_HOME!==runtimeRoot||!['code','agent'].includes(env.LEADGEN_EXECUTION_MODE))fail();
 const frozen=readFrozen(dir),{p,scope}=frozenDomain(frozen),b=p?.run_binding;
 if(!scope)validatePublicDomainIdentity({...p,mode:'formal'});
 if(scope&&(env.WFR_TAG!==scope.run_tag||env.P!==scope.profile||env.SERIAL!==scope.serial||env.LEADGEN_LINE!==scope.line||!input?.source?.execution))fail();
 if(assertExecutionMode(frozen,env)!==env.LEADGEN_EXECUTION_MODE||p.task_id!==env.WF_BRAIN_TASK_ID||p.run_id!==env.WFR_RUN_ID||env.WFR_ATTEMPT!=='a1'
  ||!Number.isSafeInteger(p.cleanup_deadline_ms)||Date.now()>=p.cleanup_deadline_ms||frozen.run_identity?.run_id!==p.run_id
  ||input?.source?.commit!==frozen.deployment?.source_commit||b.workflow_definition_version_id!==frozen.workflow_version?.id
  ||b.workflow_id!==frozen.workflow_version?.payload?.workflow_id||!(['douyin_video_discovery','douyin_video_processing','douyin_comment_scoring'].includes(env.WF_BRAIN_WORKFLOW)
    ||scope?.workflow_key==='douyin_lead_outreach'&&env.WF_BRAIN_WORKFLOW==='douyin_lead_outreach')
  ||frozen.workflow_version.payload.key!==env.WF_BRAIN_WORKFLOW)fail();
 if(input.source.execution&&canonical(input.source.execution)!==canonical({run:env.WFR_TAG,run_id:p.run_id,profile:env.P,line:env.LEADGEN_LINE}))fail();
 const requestRun=input?.request?.run??input?.run,requestLine=input?.request?.line??input?.line;
 if(requestRun!==undefined&&requestRun!==env.WFR_TAG||requestLine!==undefined&&requestLine!==env.LEADGEN_LINE)fail();
 const {Pool}=loadPreflightPg({runtimeRoot,frozen:{...frozen,preflight_pg:frozen.public_pg}});
 return env.DATABASE_URL?new Pool({connectionString:env.DATABASE_URL}):new Pool({host:env.PGHOST,port:Number(env.PGPORT||5432),user:env.PGUSER,password:env.PGPASSWORD,database:env.PGDATABASE||'zenithjoy'});
}


// Derive the scoring action from the same frozen task already verified by RPC.
// The caller supplies the verdict only. It cannot select another origin or action.
export function standaloneAgentScoringContext({runtimeRoot,input}){
 const request=input.request;
 if(input.kind!=='queue'||!['score_committed_scope','score_input','score_submit'].includes(request?.op))return {};
 const {p,scope}=frozenDomain(readFrozen(dirname(runtimeRoot)));
 if(scope?.workflow_key!=='douyin_comment_scoring'||request.run!==scope.run_tag
  ||request.line!==scope.line||request.source_run!==null||request.limit!==1)fail();
 if(request.op==='score_committed_scope'){
  if(request.committed_origin_run!==scope.source_run)fail();
 }else{
  const sources=request.sources;
  if(!sources||typeof sources!=='object'||Array.isArray(sources)||Object.keys(sources).length!==1
   ||Object.values(sources)[0]!==scope.source_run)fail();
 }
 return {
  agentScoreIdentity:{task_id:p.task_id,run_id:p.run_id,activity_key:'scoring',
   action_id:'standalone-scoring:'+p.run_id,attempt:1,tool_action:'score_submit'},
  execution:{...input.source.execution,task_id:p.task_id},
 };
}

export function standaloneCollectionClaimScope({runtimeRoot,input}){
 const runDirectory=dirname(runtimeRoot),frozen=readFrozen(runDirectory),{p,scope}=frozenDomain(frozen);
 if(input.kind!=='queue'||!['collect_source_read','collect_claim','qualification_policy','qualification_submit','collect_comment_readback'].includes(input.request?.op)||scope?.workflow_key!=='douyin_video_processing')fail();
 if(input.request.op==='qualification_submit'&&frozen.activity_playbook){
  return {...scope,qualification_authority:{runDirectory,runIdentity:{task_id:p.task_id,run_id:p.run_id,run_tag:scope.run_tag,workflow:'102'}}};
 }
 return scope;
}


// The central order authority reconstructs the request scope from Brain, never from the peer.
export async function verifyManagedOutreachRelay({input,environment,read}){
 const ref=input?.managed_outreach;
 if(input?.kind!=='outreach'||!ref||typeof read!=='function'||Object.getPrototypeOf(ref)!==Object.prototype
  ||Object.keys(ref).sort().join(',')!=='lease_version,run_id,task_id'
  ||![ref.run_id,ref.task_id].every(id=>typeof id==='string'&&/^[a-f0-9-]{36}$/.test(id))
  ||typeof ref.lease_version!=='string'||!/^[1-9]\d{0,9}$/.test(ref.lease_version))fail();
 const [value,definition,reconciliation,deviceLocks]=await Promise.all([
  read('/api/brain/tasks/'+ref.task_id),
  read('/api/brain/runs/'+ref.run_id+'/definition'),
  read('/api/brain/runs/'+ref.run_id+'/reconciliation'),
  read('/api/brain/device-locks'),
 ]);
 const task=value?.task??value,p=task?.result?.codex_skill_direct;
 const requested=task?.payload?.scope;
 if(!requested||typeof requested!=='object'||Array.isArray(requested))fail();
 const scope={task_id:task.id,...requested};
 if(!standaloneTaskProjectionMatches(task,p,scope)||p.task_id!==ref.task_id||p.run_id!==ref.run_id
  ||p.machine_id!=='xian-mac-m4'||scope.machine_id!==p.machine_id||scope.source_commit!==input.source?.commit
  ||canonical(input.source.execution)!==canonical({run:scope.run_tag,run_id:ref.run_id,profile:scope.profile,line:scope.line}))fail();
 const b=definition?.binding,r=reconciliation?.task_run,links=reconciliation?.links;
 if(b?.source_kind!=='internal'||b.id!==p.run_binding.run_binding_id||b.run_id!==ref.run_id||b.task_run_id!==p.task_run_id
  ||b.actor!==p.claimer||b.attempt_key!==p.run_binding.attempt_key
  ||b.workflow_id!==p.run_binding.workflow_id||b.workflow_definition_version_id!==p.run_binding.workflow_definition_version_id
  ||!b.release_id||!b.observation_id||definition.release?.id!==b.release_id||definition.release?.target!=='xian-m4'
  ||definition.release.environment!==environment||definition.workflow?.source_commit!==scope.source_commit
  ||definition.workflow?.payload?.key!==scope.workflow_key
  ||r?.id!==p.task_run_id||r.task_id!==ref.task_id||r.run_id!==ref.run_id||r.status!=='running'||r.ended_at!==null
  ||!standaloneExecutionContextMatches(r.context,p,scope)||links?.task_id!==ref.task_id||links.task_run_id!==p.task_run_id)fail();
 const locks=deviceLocks?.locks?.filter(lock=>lock.device_name===scope.serial);
 if(deviceLocks?.success!==true||locks?.length!==1||locks[0].locked_by!==ref.task_id||locks[0].lease_version!==ref.lease_version
  ||locks[0].expired!==false||!(Date.parse(locks[0].expires_at)>Date.now()+1000))fail();
 assertStandaloneOutreachRequest(scope,input);
 return scope;
}

export function assertStandaloneOutreachRequest(scope,input){
 if(scope?.workflow_key!=='douyin_lead_outreach'||!scope.outreach_scope)fail();
 const order=scope.outreach_scope;
 if(input.kind==='queue'){
  const q=input.request;
  if(q?.op!=='company_config'||q.step!=='104'||q.run!==scope.run_tag||q.line!==scope.line||q.limit!==1)fail();
  return;
 }
 if(input.kind==='outreach_policy'){
  if(input.line!==scope.line||input.profile!==scope.profile||input.sender_douyin_id!==scope.expected_account)fail();
  return;
 }
 const q=input.request,approval=scope.outreach_approval;
 if(input.kind!=='outreach'||!q||q.run!==scope.run_tag||q.line!==scope.line||q.limit!==1)fail();
 if(['claim_outreach','prepare_outreach'].includes(q.op)){
  if(!outreachScope.matchesOutreachApproval(scope)||!(Date.parse(approval.expires_at)>Date.now())||q.profile!==scope.profile
   ||q.sender_douyin_id!==scope.expected_account||q.outreach_mode!=='exact'||canonical(q.outreach_scope)!==canonical(order)
   ||q.message_sha256!==approval.message_sha256)fail();
  if(q.op==='claim_outreach')return;
  if(q.target_douyin_id!==order.target_douyin_id)fail();
 }else if(['write_outreach','outreach_readback'].includes(q.op)){
  const r=q.receipt;
  if(!outreachScope.matchesOutreachApproval(scope)||r?.version!==2||r.outreach_mode!=='exact'||canonical(r.outreach_scope)!==canonical(order)
   ||r.sender_douyin_id!==scope.expected_account||r.target_douyin_id!==order.target_douyin_id
   ||r.message_sha256!==approval.message_sha256)fail();
 }else if(q.op!=='release_outreach')fail();
 if(q.id!==order.record_id)fail();
}
