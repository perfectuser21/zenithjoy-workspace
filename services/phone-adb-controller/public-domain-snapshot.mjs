import outreachBridge from './leadgen-outreach-bridge.js';
import outreachScope from './leadgen-outreach-scope.js';
import {freezePhonePeerSsh} from './official-phone-peer-transport.mjs';
import {validatePhoneExecution} from './official-phone-execution.mjs';
import {readFileSync,writeFileSync,chmodSync,mkdirSync,realpathSync,lstatSync,constants,openSync,closeSync,fsyncSync,readdirSync,existsSync} from 'node:fs';
import {join,resolve,dirname,isAbsolute,posix} from 'node:path';
import {createHash} from 'node:crypto';
import {freezePreflightProfile} from './preflight-control-scope.mjs';
import {freezePublicPreflightRoute} from './public-preflight-route.mjs';
import {epochCompatibilityRecordScope,isCloudEpochSourceCompatibility} from './epoch-source-compatibility.mjs';
import {agentInput} from './runtime-definition.mjs';
import {validateStandaloneIdentity,standaloneScope} from './standalone-skill-authority.mjs';
const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
export const hash=v=>createHash('sha256').update(Buffer.isBuffer(v)||typeof v==='string'?v:JSON.stringify(canonical(v))).digest('hex');
const fail=s=>{throw Error('PUBLIC_DOMAIN_'+s);};
const logicalHost=machine=>({'us-mac-m4':'mmv','xian-mac-m4':'xian-m4'})[machine]??machine;
const inputEnv={profile:'P',serial:'SERIAL',line:'LEADGEN_LINE',run_tag:'WFR_TAG',limit:'LEADGEN_LIMIT',source_run:'LEADGEN_SOURCE_RUN',comment_limit:'LEADGEN_COMMENT_LIMIT',sort:'LEADGEN_SORT',time_layer:'LEADGEN_TIME_LAYER',location:'LEADGEN_LOCATION',max_screens:'LEADGEN_MAX_SCREENS',max_attempts:'LEADGEN_DISCOVERY_MAX_ATTEMPTS',collection_budget_s:'QUEUED_VIDEO_COLLECTION_SECONDS'};
const allowedEnv=new Set([...Object.values(inputEnv),'LEADGEN_MMV_DEVICE_RUNTIME','DOUYIN_ADB_PORT','ADB_SERVER_SOCKET','DOUYIN_PHONE_REGISTRY','LEADGEN_DISCOVERY_MAX_SECONDS','LEADGEN_SOURCE_KIND','QUEUED_VIDEO_RECORD_SECONDS']);
function privateWrite(file,bytes){const fd=openSync(file,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o600);try{writeFileSync(fd,bytes);fsyncSync(fd);}finally{closeSync(fd);}}
// 从同一发布包读取 Workflow 定义和它声明的方法，版本与身份必须一致。
function activitySkillPlan({root,workflowKey,expectedRefs}){
 if(realpathSync(root)!==root)fail('ACTIVITY_SKILL_PATH');
 const segment=v=>typeof v==='string'&&/^[a-z][a-z0-9_-]*$/.test(v);
 const matches=[];
 for(const entry of readdirSync(root,{withFileTypes:true})){
  if(!entry.isDirectory()||!segment(entry.name))continue;
  const path=join(root,entry.name,'references','activity-methods.json');
  if(!existsSync(path))continue;
  if(realpathSync(path)!==path)fail('ACTIVITY_SKILL_PATH');
  const index=JSON.parse(readFileSync(path,'utf8'));
  if(index.workflow_key===workflowKey)matches.push({name:entry.name,index});
 }
 if(matches.length!==1)fail('ACTIVITY_SKILL_INDEX');
 const [{name,index}]=matches, refs=new Set(),names=new Set([name]);
 if(!Array.isArray(index.activities)||!index.activities.length||index.activities.length>32)fail('ACTIVITY_SKILL_INDEX');
 if(expectedRefs&&(index.activities.length!==expectedRefs.length
  ||index.activities.some((row,offset)=>row.activity_ref!==expectedRefs[offset])))fail('ACTIVITY_SKILL_SEQUENCE');
 const activities=index.activities.map(row=>{
  const {activity_ref,skill_name,skill_path,skill_version}=row;
  if(!segment(skill_name)||names.has(skill_name)||typeof activity_ref!=='string'||refs.has(activity_ref)
   ||typeof skill_version!=='string'||!/^\d+\.\d+\.\d+$/.test(skill_version)
   ||skill_path!=='services/phone-adb-controller/skills/'+skill_name+'/SKILL.md')fail('ACTIVITY_SKILL_INDEX');
  const path=join(root,skill_name,'SKILL.md');
  if(realpathSync(path)!==path)fail('ACTIVITY_SKILL_PATH');
  const header=readFileSync(path,'utf8').match(/^---\n([\s\S]*?)\n---\n/)?.[1];
  if(!header||header.match(/^name: (\S+)$/m)?.[1]!==skill_name
   ||header.match(/^  version: (\S+)$/m)?.[1]!==skill_version
   ||header.match(/^  activity_ref: (\S+)$/m)?.[1]!==activity_ref
   ||!/^  method_role: single-activity$/m.test(header))fail('ACTIVITY_SKILL_VERSION');
  refs.add(activity_ref);names.add(skill_name);
  return {activity_ref,version:skill_version,path:'skill/workflow/'+skill_name+'/SKILL.md'};
 });
 return {directories:[...names],playbook:'skill/workflow/'+name+'/SKILL.md',
  manifest:'skill/workflow/'+name+'/references/activity-methods.json',activities};
}

// 全部Skill参考资料固定到本轮目录；执行期间不再读取可变源目录。
export function freezeStandaloneSkillFiles({source,runDirectory,files,activitySkills}){
 const base=dirname(realpathSync(source)),entries=[];let size=0;
 const walk=(directory,prefix='')=>{for(const entry of readdirSync(directory,{withFileTypes:true})){
  const relative=prefix?prefix+'/'+entry.name:entry.name,path=join(directory,entry.name),stat=lstatSync(path);
  if(!/^[A-Za-z0-9_.-]+$/.test(entry.name)||entry.name==='.'||entry.name==='..'||stat.isSymbolicLink()||realpathSync(path)!==path)fail('STANDALONE_SKILL_PATH');
  if(stat.isDirectory())walk(path,relative);else {if(!stat.isFile()||(stat.mode&0o022))fail('STANDALONE_SKILL_FILE');const bytes=readFileSync(path);size+=bytes.length;entries.push({relative,bytes});if(entries.length>64||size>2*1024*1024)fail('STANDALONE_SKILL_LIMIT');}
 }};walk(base);
 const plan=activitySkills?activitySkillPlan(activitySkills):null;
 if(plan){
  for(const name of plan.directories)walk(join(activitySkills.root,name),'workflow/'+name);
  const reference=activitySkills.entryReference;
  if(reference){
   const entry=entries.find(item=>item.relative===reference);
   if(!entry||reference==='SKILL.md')fail('ACTIVITY_SKILL_ENTRY');
   const from=posix.dirname('skill/'+reference);
   entry.bytes=Buffer.from([
    '# 本轮 Workflow 执行入口',
    '依次读取 [已发布的 Playbook]('+posix.relative(from,plan.playbook)+') 和 [Activity 方法清单]('+posix.relative(from,plan.manifest)+')。',
    '以 Playbook 的顺序和交接条件为准。到每一步时，读取该 Activity 已冻结的 Skill，通过本轮宿主工具执行。',
    '宿主缺少所需能力时，按原 Activity 的失败或收尾方法处理，并记录具体缺口。'
   ].join('\n')+'\n');
  }
 }
 for(const {relative,bytes}of entries){const name='skill/'+relative,dest=join(runDirectory,name);mkdirSync(dirname(dest),{recursive:true,mode:0o700});privateWrite(dest,bytes);files[name]=hash(bytes);}
 if(plan)return {playbook:plan.playbook,manifest:plan.manifest,activities:plan.activities};
}
export async function prepareStandaloneOutreachSnapshot(options,{pool}){
 const cfg=options.profile.domain_adapter.config;
 const identity=options.identity,input=identity?.input,resources=cfg.resources;
 if(cfg.workflow_key!=='douyin_lead_outreach'||cfg.primary_host!=='codex-exec-v1'||!input
  ||typeof input.order_id!=='string'||resources.machine!==identity.machine_id
  ||input.profile!==resources.profile||input.serial!==resources.serial||input.line!==resources.line)fail('OUTREACH_ORDER');
 const scope=await outreachBridge.resolveConfirmedOutreachScope(pool,{
  line:resources.line,order_id:input.order_id,run:input.run_tag,profile:resources.profile,
  serial:resources.serial,company:cfg.company,
 });
 if(input.outreach_scope!==undefined&&hash(input.outreach_scope)!==hash(scope))fail('OUTREACH_ORDER');
 return preparePublicDomainSnapshot({...options,identity:{...identity,input:{...input,outreach_scope:scope}}});
}

export function preparePublicDomainSnapshot({identity,profile,runDirectory,deadline_ms,cleanup_deadline_ms,standaloneSkillPath}){
 const cfg=profile.domain_adapter.config,template=structuredClone(cfg.snapshot);
 const standalone=cfg.primary_host==='codex-exec-v1',outreach=cfg.workflow_key==='douyin_lead_outreach';
 if(outreach&&!standalone)fail('OUTREACH_HOST');
 if(standalone&&(identity.protocol!=='codex-exec-v1'||!standaloneSkillPath||!isAbsolute(standaloneSkillPath)||identity.skill?.path!=='skill/SKILL.md'||hash(readFileSync(standaloneSkillPath))!==identity.skill.sha256))fail('STANDALONE_SKILL');
 if(!template?.deployment?.source_commit||!template.release?.id||!template.workflow_version?.id||!Array.isArray(template.activities)||!cfg.step_spec)fail('SNAPSHOT_REQUIRED');
 if(cfg.primary_host==='raw-model-v1'&&[template.discovery_phone_scope,template.collection_phone_scope].some(s=>s?.policy?.schema_version===2))fail('RAW_EPOCH_UNSUPPORTED');
 if(!cfg.company||!['company_id','tenant_id'].every(k=>/^[a-f0-9-]{36}$/.test(cfg.company[k]||''))||!Number.isSafeInteger(cfg.company.version)||cfg.company.version<1||typeof cfg.company.policy_id!=='string'||!cfg.company.policy_id)fail('COMPANY');
 if(!isAbsolute(profile.cwd||'')||hash(profile)!==identity.profile_sha256)fail('PROFILE_DIGEST');
 const root=realpathSync(profile.cwd),dir=resolve(runDirectory);if(!isAbsolute(runDirectory)||dir!==runDirectory)fail('DIRECTORY');
 const input=identity.input||{},env={...process.env};
 for(const k of Object.keys(env))if(k.startsWith('LEADGEN_'))delete env[k];
 for(const k of ['NODE_PATH','NODE_OPTIONS','NODE_PG_FORCE_NATIVE','PYTHONPATH','PYTHONHOME','PYTHONSTARTUP','PYTHONINSPECT','LEADGEN_EXECUTION_TRANSPORT','LEADGEN_MAX_TURNS','LEADGEN_COMMENT_LIMIT','LEADGEN_SOURCE_RUN','LEADGEN_SOURCES_FILE','LEADGEN_DISCOVERY_MAX_ATTEMPTS','LEADGEN_DISCOVERY_MAX_CANDIDATES','BRAIN_TASK_ID','WFR_BRAIN_TASK_ID','WF_STOP_FILE','WF_RELEASE_ID','WF_DEPLOYMENT_MANIFEST','WF_BRAIN_PROJECT_ID'])delete env[k];
 for(const [k,v] of Object.entries(cfg.env||{})){if(!allowedEnv.has(k)||typeof v!=='string'||/[\r\n\0]/.test(v))fail('ENVIRONMENT');env[k]=v;}
 for(const [k,n] of Object.entries(inputEnv))if(input[k]!==undefined&&input[k]!==null){if(!['string','number'].includes(typeof input[k])||/[\r\n\0]/.test(String(input[k])))fail('INPUT');env[n]=String(input[k]);}
 if(cfg.workflow_key==='douyin_video_discovery'){if(env.LEADGEN_SOURCE_KIND&&env.LEADGEN_SOURCE_KIND!=='keyword')fail('SOURCE_KIND');env.LEADGEN_SOURCE_KIND='keyword';}
 if(input.task_id!==undefined&&input.task_id!==identity.task_id)fail('TASK_IDENTITY');
 if(template.workflow_version.payload?.key!==cfg.workflow_key||identity.run_binding.workflow_id!==template.workflow_version.payload?.workflow_id||identity.run_binding.workflow_definition_version_id!==template.workflow_version.id)fail('WORKFLOW_IDENTITY');
 for(const a of template.activities){const b=identity.run_binding.activities[a.reference?.slot_key],m=profile.metadata?.[a.reference?.slot_key];if(!b||b.reference_id!==a.reference.reference_id||b.activity_id!==a.reference.activity_id||b.activity_definition_version_id!==a.version?.id||m?.activity_id!==b.activity_id)fail('ACTIVITY_IDENTITY');}
 if(Object.keys(identity.run_binding.activities).length!==template.activities.length)fail('ACTIVITY_IDENTITY');
 if(!/^[A-Za-z0-9_-]{1,120}$/.test(env.WFR_TAG||'')||!env.P||!env.SERIAL||!env.LEADGEN_LINE||!/^[0-9]+$/.test(env.LEADGEN_LIMIT||''))fail('INPUT');
 // The formal profile's domain configuration is the resource authority, never a request-selected endpoint/account.
 const standaloneSource=standalone&&['douyin_video_processing','douyin_comment_scoring'].includes(cfg.workflow_key);
 const requiresSource=cfg.workflow_key==='douyin_video_processing'||cfg.workflow_key!=='douyin_video_discovery'&&(env.LEADGEN_SOURCE_RUN!==undefined||input.upstream!==undefined);
 if(requiresSource&&(!/^[A-Za-z0-9_-]{1,120}$/.test(env.LEADGEN_SOURCE_RUN||'')||env.LEADGEN_SOURCE_RUN===env.WFR_TAG))fail('SOURCE_RUN');
 // 独立采集和评分在业务工具中核派单的固定来源，无须读取上一轮的宿主工作目录。
 if(requiresSource&&(!standaloneSource||input.upstream!==undefined)&&(!input.upstream||!['run_id','task_id'].every(k=>/^[a-f0-9-]{36}$/.test(input.upstream[k]||''))||typeof input.upstream.run_directory!=='string'||!/^[a-f0-9]{64}$/.test(input.upstream.profile_sha256||'')))fail('UPSTREAM');
 const fixed=cfg.resources;
 const remote=cfg.phone_execution?validatePhoneExecution(cfg.phone_execution,{sourceCommit:template.deployment.source_commit,workflow:cfg.workflow_key,resources:fixed}):null;
 if(remote&&(identity.machine_id!=='us-mac-m4'||cfg.primary_host!=='official-child-v1'||hash(template.phone_execution)!==hash(remote)))fail('PHONE_PEER_WORKER');
 if(remote&&(!cfg.phone_peer_ssh||!template.phone_peer_ssh||hash(cfg.phone_peer_ssh)!==hash(template.phone_peer_ssh)||hash(template.phone_peer_ssh)!==hash(freezePhonePeerSsh())))fail('PHONE_PEER_SSH_SOURCE');
 const phoneHost=remote?'xian-m4':logicalHost(fixed.machine);
 if(!fixed||fixed.machine!==identity.machine_id||fixed.profile!==env.P||fixed.serial!==env.SERIAL||fixed.line!==env.LEADGEN_LINE||!fixed.account)fail('RESOURCE_IDENTITY');
 if(template.deployment.target!==logicalHost(fixed.machine)||template.release.target!==logicalHost(fixed.machine))fail('RESOURCE_IDENTITY');
 const publicIdentity={protocol:'workflow-domain/v1',run_id:identity.run_id,task_id:identity.task_id,machine_id:identity.machine_id};
 if(cfg.workflow_key!=='douyin_comment_scoring'){
  if(!template.preflight_profile||!remote&&hash(freezePreflightProfile({env}))!==hash(template.preflight_profile))fail('PREFLIGHT_PROFILE');
  const scope=template[outreach?'outreach_phone_scope':cfg.workflow_key==='douyin_video_discovery'?'discovery_phone_scope':'collection_phone_scope'];
  if(!scope||scope.profile!==fixed.profile||scope.serial!==fixed.serial||scope.expected_account!==fixed.account||scope.target!==phoneHost||scope.policy?.host_id!==phoneHost)fail('RESOURCE_SCOPE');
  if(scope.policy.schema_version===2){
   // 使用真实本轮身份构造原record验证视图，不改候选scope或原epoch事实。
   const cloudSuccessor=isCloudEpochSourceCompatibility(template.epoch_source_compatibility);
   if(cloudSuccessor&&(!identity.run_id||identity.mode!=='formal'||template.epoch_source_compatibility.receipt.candidate_manifest_sha256!==hash(profile.files)))fail('COMPATIBILITY_SOURCE');
   const recordScope=standalone?epochCompatibilityRecordScope({...template,execution_mode:cfg.execution_mode,primary_host:cfg.primary_host,standalone_skill:identity})
    :cloudSuccessor?epochCompatibilityRecordScope({...template,public_domain:publicIdentity}):scope;
   if(hash(freezePublicPreflightRoute({root,files:profile.files,scope:recordScope}))!==hash(template.public_preflight_route)||hash(scope.policy_binding)!==hash(template.public_preflight_route))fail('RESOURCE_ROUTE');
   env.ZJ_ADB_HOST_CONFIG=template.public_preflight_route.policy_path;
  }else if(scope.policy?.endpoint!==(phoneHost==='xian-m4'?'tcp:127.0.0.1:5037':'tcp:127.0.0.1:5041')||phoneHost==='xian-m4'&&scope.policy.transport!=='usb'||template.public_preflight_route)fail('RESOURCE_SCOPE');
 }
 if(cfg.workflow_key==='douyin_comment_scoring'){if(env.P!=='mmv-scoring'||env.SERIAL!=='none')fail('RESOURCE_ROUTE');}
 else {const endpoint=(template.discovery_phone_scope||template.collection_phone_scope||template.outreach_phone_scope).policy.endpoint;if((phoneHost==='mmv'?env.LEADGEN_MMV_DEVICE_RUNTIME!=='1':env.LEADGEN_MMV_DEVICE_RUNTIME!==undefined)||env.DOUYIN_ADB_PORT!==endpoint.split(':').at(-1)||env.ADB_SERVER_SOCKET!==endpoint)fail('RESOURCE_ROUTE');}
 const executionMode=cfg.execution_mode??'code';if(!['code','agent'].includes(executionMode)||executionMode!==(template.execution_mode??'code'))fail('EXECUTION_MODE');
 const planned=profile.contract?.activities||[];
 if(planned.length!==template.activities.length||planned.some(a=>!identity.run_binding.activities[a.key]||profile.metadata?.[a.key]?.executor_kind!==(executionMode==='agent'?'agent':'code')))fail('EXECUTION_ACTIVITIES_REQUIRED');
 const runtime=join(dir,'runtime');mkdirSync(dir,{recursive:true,mode:0o700});mkdirSync(runtime,{mode:0o700});
 const files={};
 for(const [name,expected]of Object.entries(profile.files||{})){
  if(!name||isAbsolute(name)||name.split('/').some(v=>v==='..'||v==='')||!/^[a-f0-9]{64}$/.test(expected))fail('FILE_PATH');
  const source=join(root,name),s=lstatSync(source);if(!s.isFile()||s.isSymbolicLink()||(s.mode&0o022)||realpathSync(source)!==source)fail('FILE_SOURCE');
  const bytes=readFileSync(source);if(hash(bytes)!==expected)fail('FILE_DIGEST');const dest=join(runtime,name);mkdirSync(dirname(dest),{recursive:true,mode:0o700});privateWrite(dest,bytes);if(s.mode&0o111)chmodSync(dest,0o700);files['runtime/'+name]=expected;
 }
 if(!profile.files[cfg.step_spec])fail('STEP_SPEC');const steps=readFileSync(join(runtime,cfg.step_spec));privateWrite(join(dir,'step-dod.json'),steps);files['step-dod.json']=hash(steps);
 Object.assign(env,{HOME:process.env.HOME,WF_HOME:runtime,WF_DEPLOYMENT_ROOT:runtime,WFR_RUN_DIR:dir,WFR_HOSTKEY:logicalHost(fixed.machine),WFR_RUN_ID:identity.run_id,WFR_ATTEMPT:'a1',WF_BRAIN_TASK_ID:identity.task_id,WF_BRAIN_WORKFLOW:cfg.workflow_key,LEADGEN_EXECUTION_MODE:executionMode,LEADGEN_LOCAL_RPC:'1',DOUYIN_PHONE_ADB:join(runtime,'douyin-phone-adb'),WF_RUN_START_TS:String(Math.floor((deadline_ms-profile.domain_adapter.budget.max_duration_s*1000)/1000)),WF_RUN_MAX_SECONDS:String(Math.ceil((cleanup_deadline_ms-Math.floor((deadline_ms-profile.domain_adapter.budget.max_duration_s*1000)/1000)*1000)/1000))});
 if(Array.isArray(input.sources)){
  if(!input.sources.length||input.sources.some(s=>typeof s!=='string'||!s.trim()||/[\r\n\0]/.test(s)))fail('SOURCES');const bytes=Buffer.from(input.sources.join('\n')+'\n');privateWrite(join(dir,'sources.txt'),bytes);files['sources.txt']=hash(bytes);env.LEADGEN_SOURCES_FILE=join(dir,'sources.txt');
 }
 delete template.snapshot_sha256;delete template.agent_input;delete template.native_task_lease;delete template.native_claim;
 if(executionMode==='agent'&&['official-child-v1','codex-exec-v1'].includes(cfg.primary_host)){if(template.execution_transport!==undefined||template.max_turns!==undefined)fail('AGENT_TRANSPORT');template.primary_host=cfg.primary_host;}
 else if(executionMode==='agent'){if(template.execution_transport!=='raw-model-v1'||!Number.isInteger(template.max_turns)||template.max_turns<1||template.max_turns>64)fail('AGENT_TRANSPORT');env.LEADGEN_EXECUTION_TRANSPORT=template.execution_transport;env.LEADGEN_MAX_TURNS=String(template.max_turns);}else{delete template.execution_transport;delete template.max_turns;}
 const binding=identity.run_binding;
 Object.assign(template,{execution_mode:executionMode,files,public_domain:{...publicIdentity,profile_sha256:identity.profile_sha256,runtime_snapshot_sha256:profile.metadata[planned[0].key].runtime_snapshot_sha256,run_binding:binding,deadline_ms,cleanup_deadline_ms,company:structuredClone(cfg.company),...(remote?{phone_resources:structuredClone(fixed)}:{}),...(input.upstream?{upstream:structuredClone(input.upstream)}:{})},run_identity:{capability:cfg.workflow_key,tag:env.WFR_TAG,profile:env.P,serial:env.SERIAL,run_id:identity.run_id}});
 if(standalone){
  delete template.public_domain;
  template.agent_input=agentInput(env,{standalone:true});
  if(outreach){
   if(typeof input.order_id!=='string'||input.order_id!==input.outreach_scope?.record_id)fail('OUTREACH_ORDER');
   template.outreach_scope=structuredClone(outreachScope.validateOutreachScope(input.outreach_scope,
    {record_id:input.order_id,run_tag:env.WFR_TAG,profile:env.P,serial:env.SERIAL,line_key:env.LEADGEN_LINE,company_id:cfg.company.company_id}));
   delete template.outreach_approval;
   if(Object.hasOwn(input,'outreach_approval'))template.outreach_approval=structuredClone(input.outreach_approval);
  }
  const scope={...template.agent_input,...(outreach?{order_id:input.order_id,outreach_scope:template.outreach_scope,...(template.outreach_approval===undefined?{}:{outreach_approval:template.outreach_approval})}:{}),source_commit:template.deployment.source_commit,expected_account:fixed.account,company:structuredClone(cfg.company),machine_id:identity.machine_id,approved_keywords:identity.approved_keywords};
  template.standalone_skill={...structuredClone(identity),scope,scope_sha256:hash(scope),runtime_snapshot_sha256:profile.metadata[planned[0].key].runtime_snapshot_sha256,deadline_ms,cleanup_deadline_ms,company:structuredClone(cfg.company)};
  const methodsRoot=join(runtime,'skills');
  const activitySkills=cfg.workflow_key==='douyin_video_processing'
   ?{root:methodsRoot,workflowKey:cfg.workflow_key,entryReference:'references/102.md',
     expectedRefs:planned.map(({key})=>cfg.workflow_key+'.'+key)}:undefined;
  const playbook=freezeStandaloneSkillFiles({source:standaloneSkillPath,runDirectory:dir,files,activitySkills});
  if(playbook)template.activity_playbook=playbook;
  validateStandaloneIdentity(template.standalone_skill);standaloneScope(template);
 }
 for(const key of ['discovery_phone_scope','collection_phone_scope','outreach_phone_scope'])if(template[key])Object.assign(template[key],{task_id:identity.task_id,run_id:identity.run_id,attempt:'a1',source_commit:template.deployment.source_commit});
 privateWrite(join(dir,'activity.log'),'');privateWrite(join(dir,'comments.tsv'),'');mkdirSync(join(dir,'native-operations'),{mode:0o700});
 return {env,runtime,dir,snapshot:template,privateWrite};
}
