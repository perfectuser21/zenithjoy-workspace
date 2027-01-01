// Only the disposable clone gets commits. The archive carries its own root lock,
// while the candidate restores the original root and retains the selected Workflow pins.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {cpSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename, dirname, join, resolve, sep} from 'node:path';
import {isDeepStrictEqual, parseArgs} from 'node:util';
import {parse, parseDocument} from 'yaml';
import {readTask} from '../release-gate/staging-task.mjs';
import {REPO} from '../release-gate/acceptance-record.mjs';
import {freezeRegisteredProfiles} from './freeze-registered-profiles.mjs';
import {pinRegisteredProfiles} from './pin-registered-profiles.mjs';
import {advanced, canReuseRollbackAssessment, checkMethods, LOCK_PATH, verifyRollbackSource, writeMethodsLock} from './leadgen-methods.mjs';
import {COMMANDER_SKILLS_DIR} from './contracts-lib.mjs';
import {businessSkillRevision} from './foundation-host-bindings.mjs';
import {requiresSkillAcceptance, skillAcceptanceDefinition} from '../../services/phone-adb-controller/deployment-skill-acceptance.mjs';
import {buildFoundationBundle} from '../../services/phone-adb-controller/leadgen-foundation/build.mjs';
import {registeredProfilePath} from '../../services/phone-adb-controller/registered-activity/profile-definition.mjs';
import {fixedSourceEnvironment, readPinnedSkill, skillOwner, workflowPins} from '../../services/phone-adb-controller/deployment-fixed-source.mjs';

const pinsFile = 'product-map/workflow-skill-sources.json';
const lockFile = '.skills-source.json';
const contractFile = key => 'product-map/contracts/' + key + '.yaml';
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const read = (root, file) => readFileSync(join(root, file), 'utf8');
const json = (root, file) => JSON.parse(read(root, file));
const encode = data => JSON.stringify(data, null, 2) + '\n';
const need = (ok, message) => { if (!ok) throw Error(message); };
const environment = () => ({...fixedSourceEnvironment(), GIT_NO_LAZY_FETCH:'1', GIT_ALLOW_PROTOCOL:'file'});
function git(root, ...args) {
  return execFileSync('git', ['-C',root,...args], {
    env:environment(), stdio:['ignore','pipe','pipe'], maxBuffer:16*1024*1024, encoding:'utf8',
  }).trimEnd();
}

function inspectSource(source, lock, revision, pinned=false) {
  const remote = git(source,'remote','get-url','origin').replace(/\.git$/, '');
  need(['https://github.com/'+lock.repository,'git@github.com:'+lock.repository].includes(remote), '中央仓 origin 不符');
  need(/^[a-f0-9]{40}$/.test(revision) && git(source,'cat-file','-t',revision)==='commit', '需要完整中央提交');
  if (!pinned) {
    try { git(source,'merge-base','--is-ancestor',revision,'refs/remotes/origin/main'); }
    catch { throw Error('中央提交不可从 origin/main 追溯，请核对本地中央仓的主线引用'); }
  }
  const {profiles} = JSON.parse(git(source,'show',revision+':distribution/catalog.json'));
  const rows=profiles[lock.profile].files;
  const files=new Map(rows.map(row=>[row.path,row]));
  need(files.size===rows.length,'中央分发目录存在重复路径');
  return files;
}

function workflowSupport(source, lock, key, agent) {
  const skill=agent.workflow_skill;
  const body=readPinnedSkill(source,lock,skill).toString('utf8');
  const header=/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(body);
  const metadata=header && parse(header[1])?.metadata;
  const support=metadata?.support_files;
  const prefix=skill.slice(0,-'SKILL.md'.length)+'references/';
  need(metadata?.document_role==='workflow-index' && Array.isArray(support)
    && support[0]===prefix+'activity-methods.json' && support[0]===agent.support_files[0]
    && new Set(support).size===support.length && support.every(file=>
      typeof file==='string' && file.startsWith(prefix) && skillOwner(file)===key &&
      /^(?:[\w-]+\/)*[\w-]+\.(?:md|json)$/.test(file.slice(prefix.length))),
    '工作流交接文件声明不符 '+key);
  return support;
}

function inputs(root, source, workflows, revision, rollback) {
  const pins = workflowPins(root);
  need(workflows.length && workflows.every(key=>Object.hasOwn(pins,key)), '未知或未独立固定的工作流');
  const lock = json(root,lockFile);
  const previous = Object.fromEntries(workflows.map(key=>[key,pins[key]]));
  const after = inspectSource(source,lock,revision);
  if (rollback) verifyRollbackSource(root, rollback, revision, git(root,'rev-parse','HEAD'));
  for(const [key,prior] of Object.entries(previous)) {
    if(prior===revision) continue;
    if (rollback) {
      git(source,'merge-base','--is-ancestor',revision,prior);
      continue;
    }
    try { git(source,'merge-base','--is-ancestor',prior,revision); }
    catch { throw Error(key+' 的目标提交必须包含当前固定版本，请核对中央仓历史'); }
  }
  const uses = new Map(), support = new Map();
  for (const key of Object.keys(pins)) {
    const path=registeredProfilePath(key);
    const bytes=read(root,path);
    const {profile}=JSON.parse(bytes);
    const files = new Set(Object.keys(profile.files));
    if(workflows.includes(key)) {
      const declared=workflowSupport(source,{...lock,revision},key,profile.workflow_agent);
      support.set(key,declared);
      for(const file of declared) files.add(file);
    }
    const {commander_skill,runtime} = parse(read(root, contractFile(key)));
    need(runtime.profile_ref.digest==='sha256:'+sha256(bytes),'工作流档案漂移 '+key);
    if (commander_skill) files.add(COMMANDER_SKILLS_DIR+'/'+commander_skill.name+'/SKILL.md');
    for (const file of files) {
      if (!uses.has(file)) uses.set(file, []);
      uses.get(file).push(key);
      // 回退时旧版可能没有新增交接。仅按目标声明取件，原使用方仍参与共享冲突检查。
      if(workflows.includes(key) && (!profile.workflow_agent.support_files.includes(file) || support.get(key).includes(file)))
        readPinnedSkill(source,{...lock,revision},file);
    }
  }
  const changed = [], excluded = [], blocked = [];
  const catalogs = new Map();
  function before(key) {
    const sha = pins[key] ?? lock.revision;
    if(!catalogs.has(sha)) catalogs.set(sha,inspectSource(source,lock,sha,true));
    return catalogs.get(sha);
  }
  for(const key of Object.keys(pins)) before(key);
  before();

  const paths = new Set([...after.keys(), ...[...catalogs.values()].flatMap(c=>[...c.keys()])]);
  for (const path of [...paths].sort()) {
    const owner = skillOwner(path);
    if (isDeepStrictEqual(before(owner).get(path),after.get(path))) continue;
    const consumers = uses.get(path) ?? [];
    if (!consumers.some(key=>workflows.includes(key))) {
      excluded.push(path);
      continue;
    }
    if(!workflows.includes(owner) || consumers.some(key=>!workflows.includes(key))) {
      blocked.push({path,owner,consumers});
    }
    changed.push(path);
  }
  need(!blocked.length,'共享依赖需要同时选择 '+JSON.stringify(blocked));
  for(const key of workflows.filter(requiresSkillAcceptance)) {
    skillAcceptanceDefinition(key,path=>readPinnedSkill(source,{...lock,revision},path));
  }
  return {lock, pins, changed, excluded, previous, support};
}

function bindMethods(root, source, workflow, lock, revision, archive, rollback, support) {
  const file = join(root,contractFile(workflow));
  const original = readFileSync(file,'utf8');
  const yaml = parseDocument(original);
  const doc = yaml.toJS();
  const method = path=>readPinnedSkill(source,{...lock,revision},path).toString('utf8');
  const front = path=>parse(method(path).match(/^---\r?\n([\s\S]*?)\r?\n---/)[1]);
  const changes = [];
  function set(path, value) {
    const node = yaml.getIn(path,true);
    need(typeof node?.value==='string' && typeof value==='string', '合同绑定缺少标量字段 '+path.join('.'));
    if(node.value!==value) changes.push([...node.range.slice(0,2),value]);
  }
  const agent=doc.implementation.foundation_registration.workflow_agent;
  const index=JSON.parse(method(agent.support_files[0]));
  // Workflows without Commander do not participate in the legacy four-workflow methods lock.
  if(!archive && !doc.commander_skill) {
    const before={...lock,revision:workflowPins(root)[workflow]};
    for(const file of [agent.workflow_skill,...index.activities.map(row=>row.skill_path)]) {
      const old=readPinnedSkill(source,before,file).toString('utf8');
      if(file!==agent.workflow_skill && old===method(file)) continue;
      const prior=parse(old.match(/^---\r?\n([\s\S]*?)\r?\n---/)[1]);
      const current=front(file);
      need(current.name===prior.name && (rollback ? advanced(prior.metadata.version,current.metadata.version) : advanced(current.metadata.version,prior.metadata.version)),
        '方法或工作流版本未前进 '+file);
    }
  }
  need(index.workflow_key===workflow && index.activities.length===doc.activities.length, '活动索引不一致');
  for(const [i,slot] of doc.activities.entries()) {
    const row = index.activities[i];
    need(row.activity_ref===(slot.ref??workflow+'.'+slot.key),'活动次序不符');
    if (slot.ref) continue;
    const j = slot.implementation_bindings.findIndex(b=>!b.purpose && b.kind==='skill');
    const binding = slot.implementation_bindings[j];
    need(binding && row.skill_name===binding.name && row.skill_path===binding.path &&
      skillOwner(binding.path)===workflow,'方法路径或归属不符');
    const {name,metadata} = front(binding.path);
    need(name===binding.name && metadata.activity_ref===row.activity_ref && metadata.version===row.skill_version,'方法身份或版本不符');
    need(metadata.activity_version===slot.version,'须单独核对活动合同版本 '+row.activity_ref);
    const path=['activities',i,'implementation_bindings',j];
    set([...path,'version'],row.skill_version);
    if(archive) {
      doc.runtime.profile_ref.revision=archive;
      set([...path,'revision'], businessSkillRevision(doc,revision,lock.revision));
    }
  }
  if(doc.commander_skill) {
    const path=COMMANDER_SKILLS_DIR+'/'+doc.commander_skill.name+'/SKILL.md';
    need(skillOwner(path)===workflow,'Commander 无独立来源');
    const commander=front(path);
    need(commander.name===doc.commander_skill.name,'Commander 身份不符');
    set(['commander_skill','version'],commander.version);
  }
  let text=original;
  for(const [start,end,value] of changes.sort((a,b)=>b[0]-a[0])) {
    need(/^(?:contract|[a-f0-9]{40}|[0-9]+\.[0-9]+\.[0-9]+)$/.test(value),'非法绑定值');
    text=text.slice(0,start)+value+text.slice(end);
  }
  if(support && !isDeepStrictEqual(agent.support_files,support)) {
    const list=parseDocument(text).getIn(['implementation','foundation_registration','workflow_agent','support_files'],true);
    const [start,end]=list.range;
    text=text.slice(0,start)+JSON.stringify(support)+text.slice(end);
  }
  writeFileSync(file,text);
}

function isolatedClone(root, clone) {
  git(root,'clone','-q','--shared','--no-checkout','--',root,clone);
  git(clone,'remote','set-url','origin',git(root,'remote','get-url','origin'));
}

function commit(root, message, allowed) {
  const files = git(root,'diff','--name-only','HEAD').split('\n').filter(Boolean);
  need(files.every(file=>allowed.includes(file)), '未选中的文件发生变化 '+files.join(','));
  git(root,'add','--',...allowed);
  const date=git(root,'show','-s','--format=%cI','HEAD');
  execFileSync('git',['-C',root,'-c','user.name=Product Map Candidate','-c','user.email=candidate@localhost',
    'commit','-qm',message],{env:{...environment(),GIT_AUTHOR_DATE:date,GIT_COMMITTER_DATE:date},stdio:'pipe'});
  return git(root,'rev-parse','HEAD');
}

function inspectMethods(root, prior, workflows, evidence, rollback) {
  const actual = writeMethodsLock(root,{methodCompatibility:evidence,rollback});
  const required = Object.create(null);
  for (const section of ['activities','workflows']) {
    for(const [key,value] of Object.entries(prior[section])) {
      const next=actual[section][key];
      if(!workflows.includes(key.split('.')[0])) {
        need(isDeepStrictEqual(next,value),'方法锁越界 '+key);
      } else if(section==='activities' && next.skill.content_digest!==value.skill.content_digest) {
        need(next.contract_digest===value.contract_digest,'需另审合同 '+key);
        if(rollback && !evidence[key] && canReuseRollbackAssessment(value,next)) continue;
        required[key]={kind:'contract_preserving',previous_skill_digest:value.skill.content_digest,
          current_skill_digest:next.skill.content_digest,contract_digest:next.contract_digest};
      }
    }
  }
  for(const key of Object.keys(evidence)) {
    need(required[key] && required[key].previous_skill_digest===evidence[key]?.previous_skill_digest,'评审范围或原摘要不符 '+key);
  }
  return required;
}

function productMap(root, command) {
  execFileSync(process.execPath,['scripts/product-map/cli.mjs',command],
    {cwd:root,env:environment(),stdio:'pipe',maxBuffer:10*1024*1024});
}

const generated = 'product-map/generated/contracts.json';
function verifyDerived(root, baseline, workflows) {
  const actual=json(root,generated);
  const references=[];
  for(const [key,old] of Object.entries(baseline.capabilities)) {
    const after=actual.capabilities[key];
    if(isDeepStrictEqual(old,after)) continue;
    if(!workflows.includes(key)) {
      // contractsDigest expands ref slots including their owner's binding revision.
      const slots=parse(read(root,contractFile(key))).activities;
      const refs=slots.filter(slot=>slot.ref && workflows.includes(slot.ref.split('.')[0]))
        .map(slot=>slot.ref.split('.')[1]);
      const changed=Object.keys(old.activities).filter(slot=>old.activities[slot]!==after.activities[slot]);
      need(changed.length && changed.every(slot=>refs.includes(slot)),'派生合同越界 '+key);
      references.push({workflow:key,activities:changed});
    }
    delete actual.capabilities[key];
    delete baseline.capabilities[key];
  }
  need(isDeepStrictEqual(actual,baseline),'派生合同有未选中的变动');
  return references;
}

async function plan(root, source, workflows, revision, evidence, temp, rollback) {
  const base=git(root,'rev-parse','HEAD');
  need(!git(root,'status','--porcelain','--untracked-files=normal'),'需要干净的 Workspace');
  const {lock,pins,changed,excluded,previous,support}=inputs(root,source,workflows,revision,rollback);
  const stage=join(temp,'workspace'), cache=join(stage,'.skills-source');
  isolatedClone(root,stage);
  git(stage,'checkout','-q','--detach',base);
  symlinkSync(realpathSync(join(root,'node_modules')),join(stage,'node_modules'),'dir');
  isolatedClone(source,cache);
  const build=(name,keys)=>buildFoundationBundle({
    repoRoot:stage,skillsRepo:cache,outputRoot:join(temp,name),workflowKeys:keys,
  });
  checkMethods(stage);
  productMap(stage,'check');
  build('baseline',Object.keys(pins));
  const report={scope:'offline_build_only',registration:'not_requested',deployment:'not_evaluated',
    base,workflows,previous,revision,changed,excluded,files:[],...(rollback && {rollback})};
  if (!changed.length) {
    need(!Object.keys(evidence).length,'没有可评审的变动');
    return {...report,status:'unchanged'};
  }
  const selected=workflows.filter(key=>pins[key]!==revision);
  for(const key of selected) {
    const profile=json(stage,registeredProfilePath(key)).profile;
    need(Object.keys(profile.files).some(file=>changed.includes(file)) ||
      changed.some(file=>skillOwner(file)===key),'无关联变更，请移除多选的工作流 '+key);
  }
  const profiles=selected.map(registeredProfilePath), contracts=selected.map(contractFile);
  const prior=json(stage,LOCK_PATH), baseline=json(stage,generated);
  const rootBytes=read(stage,lockFile);
  for(const key of selected) {
    pins[key]=revision;
    bindMethods(stage,cache,key,lock,revision,undefined,rollback,support.get(key));
  }
  writeFileSync(join(stage,pinsFile),encode(pins));
  writeFileSync(join(stage,lockFile),encode({...lock,revision}));
  await freezeRegisteredProfiles({root:stage,workflows:selected});
  const allowed=[pinsFile,...profiles,...contracts];
  const archive=commit(stage,'build: freeze selected Workflow sources',[...allowed,lockFile]);
  const tag='foundation-source-workflow-'+archive.slice(0,8);
  git(stage,'tag',tag,archive);
  writeFileSync(join(stage,lockFile),rootBytes);
  pinRegisteredProfiles(stage,archive,selected);
  for(const key of selected) bindMethods(stage,cache,key,lock,revision,archive);
  const required=inspectMethods(stage,prior,selected,evidence,rollback);
  productMap(stage,'generate');
  report.derivedReferences=verifyDerived(stage,baseline,selected);
  const files=git(stage,'diff','--name-only',base).split('\n');
  allowed.push(LOCK_PATH,generated);
  need(files.every(file=>allowed.includes(file)), '候选越界 '+files.join(','));
  git(stage,'diff','--check',base);
  const missing=Object.keys(required).filter(key=>!evidence[key]);
  const result={...report,files,archive,tag,required,missing};
  try {
    checkMethods(stage,{base});
  } catch(error) {
    if(missing.length && error.message==='METHOD_COMPATIBILITY_REQUIRED: '+missing[0]) {
      return {...result,status:'review_required'};
    }
    throw error;
  }
  productMap(stage,'check');
  const candidate=commit(stage,'build: bind selected Workflow sources',[...allowed,lockFile]);
  const branch='cp-workflow-'+candidate.slice(0,12);
  git(stage,'branch',branch,candidate);
  const output=join(temp,'artifacts');
  mkdirSync(output);
  const receipt=build('verification',selected);
  if(report.derivedReferences.length) build('references',report.derivedReferences.map(item=>item.workflow));
  writeFileSync(join(output,'verification.json'),encode(receipt));
  const bundle=join(output,'candidate.bundle');
  git(stage,'bundle','create',bundle,'^'+base,'refs/heads/'+branch,'refs/tags/'+tag);
  git(stage,'bundle','verify',bundle);
  const patch=join(output,'restore.patch');
  git(stage,'diff','--binary','--output='+patch,candidate,base);
  git(stage,'apply','--index',patch);
  git(stage,'diff','--exit-code',base);
  need(git(stage,'write-tree')===git(stage,'rev-parse',base+'^{tree}'),'逆向补丁未还原基线');
  return {...result,status:'verified',candidate,branch,restore_tree:git(stage,'write-tree'),
    artifacts:Object.fromEntries(['candidate.bundle','restore.patch','verification.json']
      .map(file=>[file,sha256(readFileSync(join(output,file)))]))};
}

function externalOutput(value, root, source) {
  need(value.trim(),'输出路径不能为空');
  const target=resolve(value);
  const parent=realpathSync.native(dirname(target));
  need([root,source].every(path=>parent!==path && !parent.startsWith(path+sep)),'请指定仓外目录');
  const output=join(parent,basename(target));
  const existing=lstatSync(output,{throwIfNoEntry:false});
  need(!existing || existing.isDirectory(),'目标不是目录');
  return output;
}

async function exportOwner(root) {
  const branch=git(root,'branch','--show-current');
  need(/^cp-[a-z0-9][a-z0-9._-]*$/.test(branch),'需要 cp- 任务分支');
  const origin=git(root,'remote','get-url','origin').replace(/\.git$/,'');
  need(['https://github.com/','git@github.com:','ssh://git@github.com/'].some(prefix=>origin===prefix+REPO),'Workspace origin 不符');
  const specific=join(root,'.dev-mode.'+branch), legacy=join(root,'.dev-mode');
  const marker=process.env.DEV_MODE_FILE ? resolve(process.env.DEV_MODE_FILE) :
    lstatSync(specific,{throwIfNoEntry:false}) ? specific : legacy;
  need([specific,legacy].includes(marker) && lstatSync(marker,{throwIfNoEntry:false})?.isFile(),'缺仓内原单标记');
  const fields=parse(readFileSync(marker,'utf8'));
  need(fields?.branch===branch,'原单标记分支不符');
  const brain=process.env.BRAIN_API_URL || 'http://localhost:5221';
  need(/^http:\/\/(localhost|127\.0\.0\.1):[0-9]+\/?$/.test(brain),'需要本机 Brain 端口');
  const task=await readTask(fields.task_id,async path=>{
    const response=await fetch(new URL(path,brain),{redirect:'error',signal:AbortSignal.timeout(20000)});
    need(response.ok,'Brain HTTP '+response.status);
    return response.json();
  });
  const {payload,result,claimed_by,claimed_at,execution_attempts}=task;
  const selection=result?.coding_pathway_selection;
  const text=value=>typeof value==='string' && value.trim();
  const sha=value=>typeof value==='string' && /^[0-9a-f]{40}$/.test(value);
  need(task.status==='in_progress' && ['dev','codex_dev'].includes(task.task_type) &&
    text(claimed_by) && Number.isFinite(Date.parse(claimed_at)) && selection?.actor===claimed_by,'原单执行权不符');
  need(payload?.branch===branch && [REPO,REPO.split('/')[1]].includes(payload.repo) &&
    (payload.base_repo===undefined || payload.base_repo===REPO) && sha(payload.base_sha),'原单仓库、分支或基线不符');
  need(text(selection.playbook) && sha(selection.source_revision) && text(selection.intent) &&
    Array.isArray(selection.acceptance) && selection.acceptance.length && selection.acceptance.every(text),'缺冻结的 P-Stack 剧本或验收项');
  for(const until of [task.lease_until,payload.lease_until]) {
    if(until!=null) need(Date.parse(until)>Date.now(),'原单执行租约已过期');
  }
  git(root,'merge-base','--is-ancestor',payload.base_sha,'HEAD');
  return {id:task.id,type:task.task_type,branch,base:payload.base_sha,claimed_by,claimed_at,execution_attempts,
    run:payload.current_run_id,selection};
}

export async function runCandidateCli(root,args) {
  if(args.length===1 && args[0]==='--help') {
    process.stdout.write('skill-candidate --workflow <key> [--workflow <key>] --revision <中央主线完整 SHA> [--rollback-to <曾固定该版本的 Workspace 提交>] [--source <中央仓>] [--method-compatibility <评审 JSON>] [--output <仓外新目录>]\n'+
      '默认离线预览。导出前向 Brain 核对 P-Stack /dev 原单执行权，不登记、不验证部署、不发布。required 中每项补真实 reviewed_by、reason 后交给 --method-compatibility。\n'+
      '生成的 candidate.bundle 含候选分支和归档标签，按原流程保留两者及提交祖先。restore.patch 从候选精确还原基线。\n');
    return;
  }
  const temp=mkdtempSync(join(tmpdir(),'workflow-skill-'));
  const exporting=args.some(arg=>arg==='--output'||arg.startsWith('--output='));
  try {
    const {values:v}=parseArgs({args,options:{
      workflow:{type:'string',multiple:true},revision:{type:'string'},source:{type:'string'},
      output:{type:'string'},'rollback-to':{type:'string'},'method-compatibility':{type:'string'},
    }});
    need(v.workflow?.length && v.workflow.every(key=>key.trim()),'需要 --workflow <工作流>');
    need(/^[a-f0-9]{40}$/.test(v.revision??''),'需要 --revision <中央主线完整 SHA>');
    root=realpathSync.native(root);
    const source=realpathSync.native(v.source??join(root,'.skills-source'));
    const output=v.output===undefined?null:externalOutput(v.output,root,source);
    const owner=output ? await exportOwner(root) : null;
    const evidence=v['method-compatibility']?JSON.parse(readFileSync(v['method-compatibility'],'utf8')):{};
    const workflows=[...new Set(v.workflow)].sort();
    need(evidence && !Array.isArray(evidence) && typeof evidence==='object','评审文件格式错误');
    const target=v['rollback-to'];
    if (target!==undefined) need(workflows.length===1 && /^[a-f0-9]{40}$/.test(target),'回退须指定一个工作流和完整 Workspace 提交');
    const rollback=target && {workflow:workflows[0],workspace:target};
    const report=await plan(root,source,workflows,v.revision,evidence,temp,rollback);
    need(git(root,'rev-parse','HEAD')===report.base && !git(root,'status','--porcelain'),'生成期间 Workspace 已改变');
    if(output && report.status==='verified') {
      need(isDeepStrictEqual(owner,await exportOwner(root)),'生成期间原单执行权或冻结选择已改变');
      need(git(root,'rev-parse','HEAD')===report.base && !git(root,'status','--porcelain'),'导出前 Workspace 已改变');
      need(externalOutput(v.output,root,source)===output,'生成期间目标目录已改变');
      const artifacts=join(temp,'artifacts');
      writeFileSync(join(artifacts,'report.json'),encode(report));
      const existing=lstatSync(output,{throwIfNoEntry:false});
      if(existing) {
        need(existing.isDirectory(),'目标不是目录');
        for(const file of [...Object.keys(report.artifacts),'report.json']) {
          const target=join(output,file);
          need(lstatSync(target,{throwIfNoEntry:false})?.isFile() &&
            readFileSync(target).equals(readFileSync(join(artifacts,file))),'目标已存在且内容不符 '+file);
        }
      } else {
        mkdirSync(output,{mode:0o700});
        cpSync(artifacts,output,{recursive:true,force:false,errorOnExist:true});
      }
    }
    process.stdout.write(encode(report));
    if (report.status==='review_required' && v.output) process.exitCode=1;
  } catch(error) {
    console.error(error.message);
    if(exporting) console.error('请通过 P-Stack /dev 在原单工作树导出候选。');
    process.exitCode=1;
  } finally {
    rmSync(temp,{recursive:true,force:true});
  }
}
