import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,rmSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {execFileSync,spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {parse,stringify} from 'yaml';
import {createHash} from 'node:crypto';
import {workflowSources} from '../foundation-host-bindings.mjs';
import {checkMethods,collectMethods} from '../leadgen-methods.mjs';

const source=fileURLToPath(new URL('../../../',import.meta.url));
const cli=join(source,'scripts/product-map/leadgen-methods.mjs');
const flows=['douyin_video_discovery','douyin_video_processing','douyin_comment_scoring','douyin_lead_outreach'];
const skillRoot='services/phone-adb-controller/skills/';
const lockPath='product-map/contracts/leadgen-activity-methods.lock.json';
const policy=skillRoot+'leadgen-activity-execution.md';
const call=(root,...args)=>spawnSync(process.execPath,[cli,'--root',root,...args],{encoding:'utf8'});
function put(root,path,value){mkdirSync(dirname(join(root,path)),{recursive:true});writeFileSync(join(root,path),typeof value==='string'||Buffer.isBuffer(value)?value:JSON.stringify(value,null,2)+'\n');}
function json(root,path){return JSON.parse(readFileSync(join(root,path),'utf8'));}
// A disposable fixture repository must not inherit workstation production hooks.
function git(root,...args){return execFileSync('git',['-c','core.hooksPath=.git/fixture-hooks',...args],{cwd:root,encoding:'utf8'}).trim();}

test('Pilot 101–105 每个自有活动的业务 Skill 与工作流锁定来源一致',()=>{
  const pins=json(source,'product-map/workflow-skill-sources.json');
  const current=json(source,'.skills-source.json').revision;
  for(const flow of [...flows,'douyin_inbox_review']){
    const doc=parse(readFileSync(join(source,'product-map/contracts',flow+'.yaml'),'utf8'));
    const profile=doc.runtime.profile_ref;
    assert.match(pins[flow],/^[a-f0-9]{40}$/,flow);
    assert.equal(doc.source_repo,'perfectuser21/zenithjoy-workspace');
    assert.equal(profile.repo,doc.source_repo);
    assert.match(profile.revision,/^[a-f0-9]{40}$/,flow);
    assert.equal(JSON.parse(archived(profile.revision,'.skills-source.json')).revision,pins[flow],flow);
    const expected=pins[flow]===current?'contract':profile.revision;
    for(const activity of doc.activities.filter(a=>!a.ref)){
      const skills=activity.implementation_bindings.filter(b=>b.purpose===undefined && b.kind==='skill');
      const ref=flow+'.'+activity.key;
      assert.equal(skills.length,1,ref);
      assert.equal(skills[0].repo,doc.source_repo,ref);
      assert.equal(skills[0].revision,expected,ref);
    }
  }
  const path='product-map/contracts/'+flows[0]+'.yaml';
  const doc=parse(readFileSync(join(source,path),'utf8'));
  const skill=doc.activities.find(a=>!a.ref).implementation_bindings.find(b=>b.purpose===undefined && b.kind==='skill');
  skill.revision='0'.repeat(40);
  assert.throws(()=>collectMethods(source,{read:p=>p===path?Buffer.from(stringify(doc)):readFileSync(join(source,p))}),
    /FOUNDATION_HOST_EXECUTED_SKILL/);
});

test('Commander 仅凭默认锁和工作流锁的浅缓存即可离线通过合同回归',t=>{
  const root=mkdtempSync(join(tmpdir(),'leadgen-commander-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  git(root,'clone','--quiet','--shared','--no-checkout',source,'.');
  git(root,'remote','set-url','origin','https://github.com/perfectuser21/zenithjoy-workspace.git');
  git(root,'checkout','HEAD','--','.skills-source.json','package.json','product-map','scripts','services/phone-adb-controller');
  symlinkSync(join(source,'node_modules'),join(root,'node_modules'),'dir');
  const cache=join(root,'.skills-source');
  git(root,'init','--quiet',cache);
  const current=json(root,'.skills-source.json').revision;
  const pins=json(root,'product-map/workflow-skill-sources.json');
  const extra=[...new Set(Object.values(pins))].filter(pin=>pin!==current);
  const fetch=(...revisions)=>git(cache,'-c','protocol.allow=never','-c','protocol.file.allow=always','fetch','--quiet','--no-tags','--depth=1',
    process.env.SKILLS_SOURCE_DIR||join(source,'.skills-source'),...revisions);
  const env={...process.env,SKILLS_SOURCE_DIR:cache,GIT_ALLOW_PROTOCOL:'file'};
  delete env.SKILLS_SOURCE_SSH_KEY;
  delete env.NODE_TEST_CONTEXT;
  // 105 没有 commander_skill，按注册配置核验工作流正文。
  const {profile}=json(root,'services/phone-adb-controller/registered-activity/profiles/douyin_inbox_review.json');
  const inboxSkill=profile.workflow_agent.workflow_skill;
  const sources=workflowSources(root,path=>readFileSync(join(root,path)));
  fetch(current);
  if(pins.douyin_inbox_review!==current)
    assert.throws(()=>sources.read(inboxSkill),err=>err.message.includes('cat-file -t '+pins.douyin_inbox_review));
  if(extra.length){
    const probe=spawnSync(process.execPath,['--input-type=module','-e',`
      import {loadContractsFromDisk,validateContracts} from './scripts/product-map/contracts-lib.mjs';
      process.stdout.write(JSON.stringify(validateContracts(loadContractsFromDisk())));
    `],{cwd:root,env,encoding:'utf8'});
    assert.equal(probe.status,0,probe.stderr);
    const errors=JSON.parse(probe.stdout);
    for(const flow of flows)if(pins[flow]!==current)
      assert.ok(errors.some(e=>e.startsWith(flow+': commander_skill ')&&e.includes('固定源不可读')),flow);
    fetch(...extra);
  }
  assert.equal(createHash('sha256').update(sources.read(inboxSkill)).digest('hex'),profile.files[inboxSkill]);
  const result=spawnSync(process.execPath,['--test','scripts/product-map/__tests__/commander-skill-contracts.test.js'],
    {cwd:root,env,encoding:'utf8'});
  assert.equal(result.status,0,result.stdout+result.stderr);
});

const archivedFiles=new Map();
function archived(revision,file){
 const key=revision+':'+file;
 if(!archivedFiles.has(key))archivedFiles.set(key,execFileSync('git',['-C',source,'show',key],{maxBuffer:4*1024*1024}));
 return archivedFiles.get(key);
}
test('104 仅能原样采用基线已归档的两步方法，重写锁不能掩盖来源漂移',t=>{
 const base='34a5b7d94f4ac69860277a54153269c9ce6b4df4';
 const pin='product-map/contracts/variants/douyin_lead_outreach.readonly.json';
 const {revision}=JSON.parse(archived(base,pin));
 const root=mkdtempSync(join(tmpdir(),'leadgen-104-methods-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 git(source,'clone','-q','--shared','--no-checkout',source,root);
 const cache=process.env.SKILLS_SOURCE_DIR||join(source,'.skills-source');
 symlinkSync(cache,join(root,'.skills-source'),'dir');
 for(const path of [pin,lockPath,'.skills-source.json','product-map/workflow-skill-sources.json',
   ...flows.map(key=>'product-map/contracts/'+key+'.yaml')])put(root,path,archived(base,path));
 const contract='product-map/contracts/douyin_lead_outreach.yaml';
 const doc=parse(archived(revision,contract).toString());
 for(const path of [contract,doc.runtime.profile_ref.path,doc.input_schema.$ref])put(root,path,archived(revision,path));
 refresh(root);
 const result=check(root,base);
 assert.equal(result.status,0,result.stderr);
 assert.deepEqual(json(root,lockPath).workflows.douyin_lead_outreach.activities.map(a=>a.activity_ref),
   ['douyin_lead_outreach.preflight','douyin_lead_outreach.cleanup']);
 put(root,pin,{revision:base});
 assert.match(check(root,base).stderr,/READONLY_SOURCE_DRIFT/);
 put(root,pin,archived(base,pin));
 put(root,contract,archived(revision,contract).toString().replace('抖音线索只读选单','已变更'));
 refresh(root);
 assert.match(check(root,base).stderr,/READONLY_SOURCE_DRIFT/);
});

function fixture(t,{legacy=false}={}){
  const revision=legacy?'c3de2aca5e4dc8a7846863f55510005f1e57f57e':'1f81fb41840018c7ef5fcc1f78c793b082c52601';
  const root=mkdtempSync(join(tmpdir(),'leadgen-method-fixture-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
  const docs={};put(root,policy,'# Fixture shared execution policy\nNo runtime takeover is implemented.\n');
  // The code-backed fixture exercises compatibility with archived releases.
  // The registered Skill-only path is verified against the ordinary workflow contracts.
  for(let i=0;i<flows.length;i++){
    const flow=flows[i],p='product-map/contracts/'+flow+'.yaml';
    docs[flow]=parse(archived(revision,p).toString());
    // This fixture exercises business method evolution; frozen host delivery has its own real-Git tests.
    delete docs[flow].runtime;
    for(const a of docs[flow].activities.filter(a=>!a.ref))a.implementation_bindings=a.implementation_bindings.filter(b=>b.purpose!=='foundation_host');
    for(const a of docs[flow].activities.filter(a=>!a.ref)){
      for(const b of a.implementation_bindings.filter(b=>b.kind==='code'))put(root,b.path,archived(revision,b.path));
      const name='douyin-leadgen-activity-'+(101+i)+'-'+a.key.replaceAll('_','-'),path=skillRoot+name+'/SKILL.md';
      const b=a.implementation_bindings.find(b=>b.kind==='skill');Object.assign(b,{name,path,version:'0.1.0'});
      put(root,path,'---\n'+stringify({name,metadata:{version:'0.1.0',activity_ref:flow+'.'+a.key,activity_version:a.version,support_files:[policy]}})+'---\n\nFixture activity method; no execution.\n\n[Workflow](../douyin-leadgen-'+(101+i)+'/SKILL.md)\n[Contract](../../../../product-map/contracts/'+flow+'.yaml)\n');
    }
  }
  for(let i=0;i<flows.length;i++){
    const flow=flows[i],d=docs[flow],business=skillRoot+'douyin-leadgen-'+(101+i)+'/SKILL.md';
    d.commander_skill.version='0.2.0';put(root,'product-map/contracts/'+flow+'.yaml',stringify(d));
    put(root,business,'---\n'+stringify({name:'douyin-leadgen-'+(101+i),metadata:{version:'0.2.0'}})+'---\n\nFixture workflow reads references/activity-methods.json.\n');
    put(root,'services/phone-adb-controller/commander/skills/wf-'+flow+'/SKILL.md','---\n'+stringify({name:'wf-'+flow,version:'0.2.0'})+'---\n\nFixture commander reads references/activity-methods.json.\n');
    put(root,skillRoot+'douyin-leadgen-'+(101+i)+'/references/activity-methods.json',{workflow_key:flow,activities:d.activities.map(a=>{
      const ref=a.ref||flow+'.'+a.key;const [owner,key]=ref.split('.');const b=docs[owner].activities.find(x=>x.key===key).implementation_bindings.find(x=>x.kind==='skill');
      return {activity_ref:ref,skill_name:b.name,skill_version:b.version,skill_path:b.path};
    })});
  }
  const generated=call(root,'--write');assert.equal(generated.status,0,generated.stderr);
  git(root,'init','-q');git(root,'add','.');git(root,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','fixture baseline');
  return {root,revision,base:git(root,'rev-parse','HEAD')};
}
function approveFixtureMethod(root,before,ref){
 const current=json(root,lockPath).activities[ref];
 put(root,'approved-method-fixture.json',{[ref]:{kind:'contract_preserving',previous_skill_digest:before.activities[ref].skill.content_digest,current_skill_digest:current.skill.content_digest,contract_digest:current.contract_digest,reason:'Independent fixture review: versioned method preserves original input, output and acceptance.',reviewed_by:'fixture-independent-reviewer'}});
 const r=call(root,'--write','--method-compatibility','approved-method-fixture.json');assert.equal(r.status,0,r.stderr);
}
function check(root,base){return call(root,'--base',base);}
function refresh(root){const r=call(root,'--write');assert.equal(r.status,0,r.stderr);}
function editFront(root,path,edit){const text=readFileSync(join(root,path),'utf8');const match=text.match(/^---\n([\s\S]*?)\n---/);const f=parse(match[1]);edit(f);put(root,path,text.replace(match[0],'---\n'+stringify(f)+'---'));}

function reviewedCodeBaseline(t){
 const {root}=fixture(t),before=json(root,lockPath),path='services/phone-adb-controller/leadgen-foundation/checker-facts.mjs';
 put(root,path,readFileSync(join(root,path),'utf8')+'\n// first isolated reviewed implementation change\n');
 const current=collectMethods(root),approvals={};
 for(const [ref,a] of Object.entries(current.activities))approvals[ref]={kind:'internal_compatible',reason:'Fixture independent review of exact code-only change.',reviewed_by:'fixture-reviewer',previous_code_digest:before.activities[ref].code_digest,current_code_digest:a.code_digest};
 put(root,'approved-code-fixture.json',approvals);const generated=call(root,'--write','--compatibility','approved-code-fixture.json');assert.equal(generated.status,0,generated.stderr);
 git(root,'add','.');git(root,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','reviewed code baseline');
 return {root,base:git(root,'rev-parse','HEAD'),before:json(root,lockPath),path};
}

test('real method upgrade discards an older code-only approval while unchanged methods still require exact review',t=>{
 const {root,base,before,path}=reviewedCodeBaseline(t),owner='douyin_video_processing',ref=owner+'.dedup';
 refresh(root);assert.deepEqual(json(root,lockPath).activities[ref].code_compatibility,before.activities[ref].code_compatibility,'unchanged method retains its exact review');
 editFront(root,before.activities[ref].skill.path,f=>f.metadata.version='0.2.0');
 const cp='product-map/contracts/'+owner+'.yaml',c=parse(readFileSync(join(root,cp),'utf8'));
 c.activities.find(a=>a.key==='dedup').implementation_bindings.find(b=>b.kind==='skill').version='0.2.0';c.commander_skill.version='0.3.0';put(root,cp,stringify(c));
 const rp=skillRoot+'douyin-leadgen-102/references/activity-methods.json',deps=json(root,rp);deps.activities.find(a=>a.activity_ref===ref).skill_version='0.2.0';put(root,rp,deps);
 editFront(root,skillRoot+'douyin-leadgen-102/SKILL.md',f=>f.metadata.version='0.3.0');
 editFront(root,'services/phone-adb-controller/commander/skills/wf-'+owner+'/SKILL.md',f=>f.version='0.3.0');
 put(root,path,readFileSync(join(root,path),'utf8')+'\n// second isolated implementation change\n');
 const current=collectMethods(root),approvals={};
 for(const [key,a] of Object.entries(current.activities))if(key!==ref)approvals[key]={kind:'internal_compatible',reason:'Fixture independent review of second exact code-only change.',reviewed_by:'fixture-reviewer',previous_code_digest:before.activities[key].code_digest,current_code_digest:a.code_digest};
 put(root,'approved-code-fixture.json',approvals);let r=call(root,'--write','--compatibility','approved-code-fixture.json');assert.equal(r.status,0,r.stderr);
 approveFixtureMethod(root,before,ref);r=check(root,base);assert.equal(r.status,0,r.stderr);
 assert.equal(json(root,lockPath).activities[ref].code_compatibility,undefined,'method upgrade is not approval of compatibility with its old method');
 const lock=json(root,lockPath),other='douyin_lead_outreach.send_dm';delete lock.activities[other].code_compatibility;put(root,lockPath,lock);
 r=check(root,base);assert.notEqual(r.status,0);assert.match(r.stderr,/CODE_COMPATIBILITY_REQUIRED/);
});

test('an existing code-only review cannot bless a same-version method edit after regeneration',t=>{
 const {root,base,before}=reviewedCodeBaseline(t),ref='douyin_video_processing.dedup',path=before.activities[ref].skill.path;
 put(root,path,readFileSync(join(root,path),'utf8')+'\nUnversioned method behavior change.\n');refresh(root);
 const r=check(root,base);assert.notEqual(r.status,0);assert.match(r.stderr,/SKILL_VERSION_NOT_ADVANCED/);
});

test('fixed real-contract fixture has 12 methods and 14 exact ordered consumers',t=>{const {root,base}=fixture(t);const r=check(root,base);assert.equal(r.status,0,r.stderr);const m=json(root,lockPath);assert.equal(Object.keys(m.activities).length,12);assert.equal(Object.values(m.workflows).reduce((n,w)=>n+w.activities.length,0),14);});
test('refreshing hashes cannot bless same-version Activity Skill text drift',t=>{const {root,base}=fixture(t);const p=skillRoot+'douyin-leadgen-activity-101-collect-videos/SKILL.md';put(root,p,readFileSync(join(root,p),'utf8')+'\nChanged method.\n');refresh(root);const r=check(root,base);assert.notEqual(r.status,0);assert.match(r.stderr,/SKILL_VERSION_NOT_ADVANCED/);});
test('shared support policy changes require every affected method version to advance',t=>{const {root,base}=fixture(t);put(root,policy,'Changed shared safety method.\n');refresh(root);const r=check(root,base);assert.notEqual(r.status,0);assert.match(r.stderr,/SKILL_VERSION_NOT_ADVANCED/);});
test('code-only hash refresh needs explicit exact prior/current compatibility assessment',t=>{const {root,base}=fixture(t);const m=json(root,lockPath),p='services/phone-adb-controller/leadgen-foundation/checker-facts.mjs';put(root,p,readFileSync(join(root,p),'utf8')+'\n// fixture internal optimization\n');refresh(root);let r=check(root,base);assert.notEqual(r.status,0);assert.match(r.stderr,/CODE_COMPATIBILITY_REQUIRED/);
  const n=json(root,lockPath);const assessments={};for(const [ref,a] of Object.entries(n.activities))if(a.code_digest!==m.activities[ref].code_digest)assessments[ref]={kind:'internal_compatible',reason:'Fixture review: internal implementation only, same business and method contract.',reviewed_by:'fixture-reviewer',previous_code_digest:m.activities[ref].code_digest,current_code_digest:a.code_digest};
  put(root,'compatibility-fixture.json',assessments);r=call(root,'--write','--compatibility','compatibility-fixture.json');assert.equal(r.status,0,r.stderr);r=check(root,base);assert.equal(r.status,0,r.stderr);
  const l=json(root,lockPath),ref=Object.keys(assessments)[0];l.activities[ref].code_compatibility.previous_code_digest='*';put(root,lockPath,l);r=check(root,base);assert.notEqual(r.status,0);assert.match(r.stderr,/CODE_COMPATIBILITY/);
});
test('wrong Activity owner, I/O version, or missing code binding digest is rejected',t=>{const {root,base}=fixture(t);const p=skillRoot+'douyin-leadgen-activity-104-preflight/SKILL.md',originalVersion=parse(readFileSync(join(root,'product-map/contracts/douyin_lead_outreach.yaml'),'utf8')).activities.find(a=>a.key==='preflight').version;editFront(root,p,f=>f.metadata.activity_ref='douyin_video_processing.preflight');assert.notEqual(call(root,'--write').status,0);editFront(root,p,f=>{f.metadata.activity_ref='douyin_lead_outreach.preflight';f.metadata.activity_version='0.1.0';});assert.notEqual(call(root,'--write').status,0);editFront(root,p,f=>f.metadata.activity_version=originalVersion);refresh(root);const l=json(root,lockPath);l.activities['douyin_lead_outreach.preflight'].code_bindings.pop();put(root,lockPath,l);assert.notEqual(check(root,base).status,0);});
test('method upgrade rejects stale consumer then requires both Workflow and Commander version bumps',t=>{const {root,base}=fixture(t),before=json(root,lockPath);const owner='douyin_video_processing',ref=owner+'.preflight',p=skillRoot+'douyin-leadgen-activity-102-preflight/SKILL.md';editFront(root,p,f=>f.metadata.version='0.2.0');const cp='product-map/contracts/'+owner+'.yaml';const c=parse(readFileSync(join(root,cp),'utf8'));c.activities.find(a=>a.key==='preflight').implementation_bindings.find(b=>b.kind==='skill').version='0.2.0';put(root,cp,stringify(c));assert.notEqual(call(root,'--write').status,0,'both shared consumers remain stale');
  for(const number of [101,102]){const rp=skillRoot+'douyin-leadgen-'+number+'/references/activity-methods.json',d=json(root,rp);d.activities.find(a=>a.activity_ref===ref).skill_version='0.2.0';put(root,rp,d);}refresh(root);let r=check(root,base);assert.notEqual(r.status,0);assert.match(r.stderr,/WORKFLOW_SKILL_VERSION_NOT_ADVANCED/);
  for(const number of [101,102])editFront(root,skillRoot+'douyin-leadgen-'+number+'/SKILL.md',f=>f.metadata.version='0.3.0');refresh(root);r=check(root,base);assert.notEqual(r.status,0);assert.match(r.stderr,/COMMANDER_SKILL_VERSION_NOT_ADVANCED/);
  for(const flow of flows.slice(0,2)){editFront(root,'services/phone-adb-controller/commander/skills/wf-'+flow+'/SKILL.md',f=>f.version='0.3.0');const cp='product-map/contracts/'+flow+'.yaml',c=parse(readFileSync(join(root,cp),'utf8'));c.commander_skill.version='0.3.0';put(root,cp,stringify(c));}refresh(root);approveFixtureMethod(root,before,ref);r=check(root,base);assert.equal(r.status,0,r.stderr);
});
test('consumer omissions, reordered slots and 104 references to 102 cannot be generated',t=>{const {root}=fixture(t);const p=skillRoot+'douyin-leadgen-101/references/activity-methods.json',d=json(root,p);d.activities.reverse();put(root,p,d);assert.notEqual(call(root,'--write').status,0);d.activities.reverse();put(root,p,d);const cp='product-map/contracts/douyin_lead_outreach.yaml',c=parse(readFileSync(join(root,cp),'utf8'));c.activities[0]={ref:'douyin_video_processing.preflight'};put(root,cp,stringify(c));assert.notEqual(call(root,'--write').status,0);});
test('an unavailable Git baseline is rejected rather than treated as first adoption',t=>{const {root}=fixture(t);const r=check(root,'f'.repeat(40));assert.notEqual(r.status,0);assert.match(r.stderr,/BASE_COMMIT_UNAVAILABLE/);});
test('compatibility declarations cannot bless method text changes or malformed approvals',t=>{const {root,base}=fixture(t);const l=json(root,lockPath),ref='douyin_video_discovery.collect_videos';l.activities[ref].code_compatibility={kind:'internal_compatible',reason:'Unbound fixture claim',reviewed_by:'fixture',previous_code_digest:'*',current_code_digest:l.activities[ref].code_digest};put(root,lockPath,l);let r=check(root,base);assert.notEqual(r.status,0);assert.match(r.stderr,/CODE_COMPATIBILITY/);});
test('one ordinary method upgrade affects only its method and actual Workflow consumers',t=>{const {root,base}=fixture(t);const before=json(root,lockPath),owner='douyin_video_processing',ref=owner+'.dedup',a=before.activities[ref];editFront(root,a.skill.path,f=>f.metadata.version='0.2.0');const cp='product-map/contracts/'+owner+'.yaml',c=parse(readFileSync(join(root,cp),'utf8'));c.activities.find(x=>x.key==='dedup').implementation_bindings.find(b=>b.kind==='skill').version='0.2.0';c.commander_skill.version='0.3.0';put(root,cp,stringify(c));const rp=skillRoot+'douyin-leadgen-102/references/activity-methods.json',deps=json(root,rp);deps.activities.find(x=>x.activity_ref===ref).skill_version='0.2.0';put(root,rp,deps);editFront(root,skillRoot+'douyin-leadgen-102/SKILL.md',f=>f.metadata.version='0.3.0');editFront(root,'services/phone-adb-controller/commander/skills/wf-'+owner+'/SKILL.md',f=>f.version='0.3.0');refresh(root);let r=check(root,base);assert.notEqual(r.status,0,'a bumped Skill version is not a semantic compatibility review');assert.match(r.stderr,/METHOD_COMPATIBILITY_REQUIRED/);
 const current=json(root,lockPath).activities[ref],review={kind:'contract_preserving',previous_skill_digest:a.skill.content_digest,current_skill_digest:current.skill.content_digest,contract_digest:current.contract_digest,reason:'Independent fixture review: method wording only, I/O and DoD unchanged.',reviewed_by:'fixture-independent-reviewer'};
 put(root,'method-review.json',{[ref]:review});r=call(root,'--write','--method-compatibility','method-review.json');assert.equal(r.status,0,r.stderr);r=check(root,base);assert.equal(r.status,0,r.stderr);
 const approved=json(root,lockPath);for(const field of ['previous_skill_digest','current_skill_digest','contract_digest']){const bad=structuredClone(approved);bad.activities[ref].method_compatibility[field]='0'.repeat(64);put(root,lockPath,bad);r=check(root,base);assert.notEqual(r.status,0);assert.match(r.stderr,/METHOD_COMPATIBILITY/);}put(root,lockPath,approved);
 const after=json(root,lockPath);for(const [key,m] of Object.entries(before.activities))if(key!==ref)assert.equal(after.activities[key].method_version,m.method_version);});
test('support declarations reject duplicate, traversal, removal and symlink escape',t=>{const {root}=fixture(t);const p=skillRoot+'douyin-leadgen-activity-101-collect-videos/SKILL.md';for(const paths of [[policy,policy],['../outside.md'],[]]){editFront(root,p,f=>f.metadata.support_files=paths);assert.notEqual(call(root,'--write').status,0);}editFront(root,p,f=>f.metadata.support_files=[policy]);const external=mkdtempSync(join(tmpdir(),'method-outside-fixture-'));t.after(()=>rmSync(external,{recursive:true,force:true}));put(external,'outside.md','Fixture external file.');rmSync(join(root,policy));symlinkSync(join(external,'outside.md'),join(root,policy));const r=call(root,'--write');assert.notEqual(r.status,0);assert.match(r.stderr,/METHOD_SYMLINK_REJECTED/);});
test('business Activity contract drift cannot be passed by merely refreshing lock hashes',t=>{const {root,base}=fixture(t);const p='product-map/contracts/douyin_video_processing.yaml',c=parse(readFileSync(join(root,p),'utf8'));c.activities.find(a=>a.key==='dedup').postconditions.push({probe:'fixture_new_contract',asserts:'A changed business promise'});put(root,p,stringify(c));refresh(root);const r=check(root,base);assert.notEqual(r.status,0);assert.match(r.stderr,/ACTIVITY_CONTRACT_VERSION_NOT_ADVANCED/);});
test('explicit but missing or empty --base cannot silently disable history checks',t=>{const {root}=fixture(t);for(const args of [['--base'],['--base','']]){const r=call(root,...args);assert.notEqual(r.status,0);assert.match(r.stderr,/BASE_SHA_INVALID/);}});

// Historical migrated source is read from its pinned Git objects, never the hydrated checkout.
test('migrated baseline still validates every method against pinned central Skill bytes',t=>{
  const {root}=fixture(t),central=mkdtempSync(join(tmpdir(),'method-central-fixture-'));
  t.after(()=>rmSync(central,{recursive:true,force:true}));git(central,'init','-q');
  git(root,'remote','add','origin','https://github.com/perfectuser21/zenithjoy-workspace.git');
  const paths=git(root,'ls-files').split('\n').filter(p=>p.endsWith('/SKILL.md'));
  const saved=new Map(),files=[],loader='fixture loader; never executed\n';put(central,'distribution/catalog.json',{});
  put(central,'distribution/skills_source.py',loader);
  for(const [i,path] of paths.entries()){const body=readFileSync(join(root,path)),source='bodies/'+i+'.md';saved.set(path,body);put(central,source,body);files.push({path,source,sha256:createHash('sha256').update(body).digest('hex')});rmSync(join(root,path));}
  put(central,'distribution/catalog.json',{profiles:{zenithjoy:{files}}});git(central,'add','.');git(central,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','central pinned methods');
  put(root,'.skills-source.json',{version:1,repository:'perfectuser21/zenithjoy-skills',profile:'zenithjoy',revision:git(central,'rev-parse','HEAD'),loader_sha256:createHash('sha256').update(loader).digest('hex')});
  git(root,'add','.');git(root,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','migrated baseline');const base=git(root,'rev-parse','HEAD');
  for(const [path,body] of saved)put(root,path,body);
  assert.equal(checkMethods(root,{base,skillSource:central}).status,'PASS');
  const poisoned=structuredClone(json(root,lockPath));poisoned.activities[Object.keys(poisoned.activities)[0]].skill.sha256='0'.repeat(64);put(root,lockPath,poisoned);git(root,'add',lockPath);git(root,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','corrupt historical lock');const corrupt=git(root,'rev-parse','HEAD');refresh(root);
  assert.throws(()=>checkMethods(root,{base:corrupt,skillSource:central}),/BASE_METHOD_LOCK_DRIFT/);
});
test('first method-lock adoption still checks tracked historical Skills without requiring a source lock',t=>{
  const {root}=fixture(t);rmSync(join(root,lockPath));git(root,'add',lockPath);git(root,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','pre-method-lock baseline');const base=git(root,'rev-parse','HEAD');refresh(root);assert.equal(checkMethods(root,{base}).status,'PASS');
});
test('a Workflow Skill absent before first adoption is allowed only when no historical central lock exists',t=>{
  const {root}=fixture(t),path=skillRoot+'douyin-leadgen-101/SKILL.md',body=readFileSync(join(root,path));rmSync(join(root,lockPath));rmSync(join(root,path));git(root,'add','.');git(root,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','before first workflow skill');const base=git(root,'rev-parse','HEAD');put(root,path,body);refresh(root);assert.equal(checkMethods(root,{base}).status,'PASS');
});

// Historical c3de contracts keep their original byte-boundary regressions.
// These modules are not asserted to be current Agent package dependencies.
// The extracted implementation is business code, so every frozen method must
// change its code identity when those exact handler bytes change.
test('历史固定c3de闭包：real extracted handlers belong to every consumer method source closure',t=>{
 for(const name of ['leadgen-handlers.mjs','leadgen-scoring-handler.mjs','leadgen-policy-review.js']){
 const {root}=fixture(t,{legacy:true}),path='services/phone-adb-controller/'+name;
 put(root,path,readFileSync(join(source,path)));
 const before=collectMethods(root);
 put(root,path,readFileSync(join(root,path),'utf8')+'\n// isolated handler-byte mutation\n');
 const after=collectMethods(root);
 for(const [ref,method] of Object.entries(before.activities)){
  assert.notEqual(after.activities[ref].code_digest,method.code_digest,ref+' omitted actual '+name+' bytes');
  assert.equal(after.activities[ref].contract_digest,method.contract_digest);
  assert.equal(after.activities[ref].skill.content_digest,method.skill.content_digest);
 }
 }
});

test('历史固定c3de闭包：103 scoring method lock changes when its real judge-comment scorer changes',t=>{
 const {root}=fixture(t,{legacy:true}),path='services/phone-adb-controller/judge-comment.js';
 put(root,path,readFileSync(join(source,path)));
 const before=collectMethods(root);
 put(root,path,readFileSync(join(root,path),'utf8')+'\n// isolated scorer-byte mutation\n');
 const after=collectMethods(root);
 const ref='douyin_comment_scoring.scoring';
 assert.notEqual(after.activities[ref].code_digest,before.activities[ref].code_digest,
   'scoring method omitted its real judge-comment.js bytes');
 for(const other of Object.keys(before.activities).filter(key=>key!==ref))
   assert.equal(after.activities[other].code_digest,before.activities[other].code_digest,
     other+' should not own 103 scorer bytes');
});

test('历史固定c3de闭包：101l 原生观测校验真身只绑定视频发现及103两项消费者',t=>{
 const {root}=fixture(t,{legacy:true}),path='services/phone-adb-controller/discovery-metrics.js';
 const before=collectMethods(root);
 put(root,path,readFileSync(join(root,path),'utf8')+'\n// isolated observation-byte mutation\n');
 const after=collectMethods(root);
 const changed=Object.keys(before.activities).filter(ref=>after.activities[ref].code_digest!==before.activities[ref].code_digest);
 assert.deepEqual(changed,['douyin_video_discovery.collect_videos','douyin_comment_scoring.scoring','douyin_comment_scoring.mark_leads']);
});

test('历史固定c3de闭包：ADB route verifier bytes belong to every phone-touching leadgen Activity only',t=>{
 const {root}=fixture(t,{legacy:true}),path='services/phone-adb-controller/adb-existing-route.py';
 const expected=['douyin_video_discovery.collect_videos','douyin_video_processing.preflight',
  'douyin_video_processing.qualification','douyin_video_processing.collection','douyin_video_processing.cleanup',
  'douyin_lead_outreach.preflight','douyin_lead_outreach.send_dm','douyin_lead_outreach.cleanup'];
 const before=collectMethods(root);
 put(root,path,readFileSync(join(source,path),'utf8')+'\n# isolated route-verifier byte mutation\n');
 const after=collectMethods(root);
 const changed=Object.keys(before.activities).filter(ref=>after.activities[ref].code_digest!==before.activities[ref].code_digest);
 assert.deepEqual(changed,expected);
});

test('历史固定c3de闭包：native operation receipt bytes belong to every consumer method source closure',t=>{
 const {root}=fixture(t,{legacy:true}),path='services/phone-adb-controller/native-operation-receipt.mjs';
 put(root,path,readFileSync(join(source,path)));
 const before=collectMethods(root);
 put(root,path,readFileSync(join(root,path),'utf8')+'\n// isolated native receipt byte mutation\n');
 const after=collectMethods(root);
 for(const [ref,method] of Object.entries(before.activities)){
  assert.notEqual(after.activities[ref].code_digest,method.code_digest,ref+' omitted native stop receipt bytes');
  assert.equal(after.activities[ref].contract_digest,method.contract_digest);
  assert.equal(after.activities[ref].skill.content_digest,method.skill.content_digest);
 }
});

test('历史固定c3de闭包：verified runtime binding bytes belong to every consumer method source closure',t=>{
 const {root}=fixture(t,{legacy:true}),path='services/phone-adb-controller/runtime-binding.mjs';
 put(root,path,readFileSync(join(source,path)));
 const before=collectMethods(root);
 put(root,path,readFileSync(join(root,path),'utf8')+'\n// isolated verified binding byte mutation\n');
 const after=collectMethods(root);
 assert.equal(Object.keys(before.activities).length,12);
 for(const [ref,method] of Object.entries(before.activities)){
  assert.notEqual(after.activities[ref].code_digest,method.code_digest,ref+' omitted verified runtime binding bytes');
  assert.equal(after.activities[ref].contract_digest,method.contract_digest);
  assert.equal(after.activities[ref].skill.content_digest,method.skill.content_digest);
 }
});

for(const name of ['build-scrcpy-runtime.py','scrcpy-v3.3.4-log-flush.patch'])test('历史固定c3de闭包：SDK33 qualification tracks actual build source '+name,t=>{
 const {root}=fixture(t,{legacy:true}),path='services/phone-adb-controller/runtime/'+name;
 put(root,path,readFileSync(join(source,path)));
 const before=collectMethods(root);
 put(root,path,Buffer.concat([readFileSync(join(root,path)),Buffer.from('\n# isolated build-source mutation\n')]));
 const after=collectMethods(root);
 const changed=Object.keys(before.activities).filter(ref=>after.activities[ref].code_digest!==before.activities[ref].code_digest);
 assert.deepEqual(changed,['douyin_video_processing.qualification']);
 for(const ref of Object.keys(before.activities)){
  assert.equal(after.activities[ref].contract_digest,before.activities[ref].contract_digest);
  assert.equal(after.activities[ref].skill.content_digest,before.activities[ref].skill.content_digest);
 }
});

test('历史固定c3de闭包：collection phone issuer and real leaf producer belong to every consumer source closure',t=>{
 for(const name of ['collection-phone-scope.mjs','collection-leaf-producer.mjs']){
  const {root}=fixture(t,{legacy:true}),path='services/phone-adb-controller/'+name;put(root,path,readFileSync(join(source,path)));
  const before=collectMethods(root);put(root,path,readFileSync(join(root,path),'utf8')+'\n// isolated phone-authority byte mutation\n');const after=collectMethods(root);
  for(const [ref,method] of Object.entries(before.activities))assert.notEqual(after.activities[ref].code_digest,method.code_digest,ref+' omitted '+name);
 }
});

for(const name of ['commander-owner-state.mjs','commander-owner-lock.mjs','commander-owner-reconcile.mjs'])test('历史固定c3de闭包：owner reservation and maintenance bytes belong to every real Commander consumer '+name,t=>{
 const {root}=fixture(t,{legacy:true}),path='services/phone-adb-controller/'+name;
 put(root,path,'// isolated owner safety module bytes\n');const before=collectMethods(root);
 put(root,path,readFileSync(join(root,path),'utf8')+'\n// isolated owner safety byte mutation\n');const after=collectMethods(root);
 assert.equal(Object.keys(before.activities).length,12);
 for(const [ref,method] of Object.entries(before.activities)){
  assert.notEqual(after.activities[ref].code_digest,method.code_digest,ref+' omitted owner safety module '+name);
  assert.equal(after.activities[ref].contract_digest,method.contract_digest);assert.equal(after.activities[ref].skill.content_digest,method.skill.content_digest);
 }
});

for(const name of ['preflight-judge.mjs','preflight-local-leaves.mjs','preflight-local-step.py','preflight-metadata.mjs','preflight-native-domain.mjs','preflight-pg-stream.mjs','preflight-phone-driver.mjs','preflight-control-scope.mjs','preflight-phone-scope.mjs','config/preflight-control-hosts.json','preflight-pg-dependencies.mjs','preflight-pg-lock.json','phone-lock-root.py'])test('历史固定c3de闭包：preflight shared source byte pin includes '+name,t=>{
 const {root}=fixture(t,{legacy:true}),path='services/phone-adb-controller/'+name;put(root,path,readFileSync(join(source,path)));const before=collectMethods(root);put(root,path,Buffer.concat([readFileSync(join(root,path)),Buffer.from('\n')]));const after=collectMethods(root);
 for(const [ref,method] of Object.entries(before.activities)){assert.notEqual(after.activities[ref].code_digest,method.code_digest,ref+' omitted shared source '+name);assert.equal(after.activities[ref].contract_digest,method.contract_digest);assert.equal(after.activities[ref].skill.content_digest,method.skill.content_digest);}
});

test('固定1f81代码方法闭包精确覆盖四个历史profile的非Skill源；事实、评分与104写回源变异均改变绑定',t=>{
 const {root,revision}=fixture(t),before=collectMethods(root);
 for(const [i,flow] of flows.entries()){
  const profile=JSON.parse(archived(revision,`services/phone-adb-controller/leadgen-foundation/profiles/${101+i}.json`)).profile;
  const expected=Object.entries(profile.files).filter(([p])=>!p.includes('/skills/')).sort(([a],[b])=>a.localeCompare(b));
  for(const [ref,method]of Object.entries(before.activities).filter(([ref])=>ref.startsWith(flow+'.'))){
   assert.deepEqual(method.code_bindings.map(b=>[b.path,b.sha256]).sort(([a],[b])=>a.localeCompare(b)),expected,ref);
   assert.ok(!method.code_bindings.some(b=>/\/(?:checker-feedback|leadgen-workflow|leadgen-handlers)\.mjs$/.test(b.path)),'旧专用执行/反馈不得重新进入当前闭包');
  }
 }
 for(const name of ['leadgen-foundation/checker-facts.mjs','leadgen-foundation/checker-file-facts.mjs','leadgen-score-context.js','activity-104-state.mjs','activity-native-facts.mjs']){
  const path='services/phone-adb-controller/'+name,original=readFileSync(join(root,path));
  put(root,path,Buffer.concat([original,Buffer.from('\n// isolated current source mutation\n')]));
  const after=collectMethods(root);
  for(const [ref,method]of Object.entries(before.activities)){
   const owns=method.code_bindings.some(b=>b.path===path);
   assert.equal(after.activities[ref].code_digest!==method.code_digest,owns,ref+' exact source ownership '+name);
   assert.equal(after.activities[ref].contract_digest,method.contract_digest);
   assert.equal(after.activities[ref].skill.content_digest,method.skill.content_digest);
  }
  put(root,path,original);
 }
});

function verificationInstance(key,scope){
  const roles=['order','delivery','readback','review'];
  return {key,activity_key:'verification',after:scope.at(-1),scope,
    criteria:'逐项比对本单结果',evidence:'独立读取原单及回执',
    input_mapping:Object.fromEntries(roles.map(role=>[role,'$input.'+key+'_'+role]))};
}

test('显式核验实例进入依赖摘要，业务活动顺序、版本和数量保持独立',t=>{
  const {root}=fixture(t),before=collectMethods(root);
  const path=skillRoot+'douyin-leadgen-102/references/activity-methods.json',manifest=json(root,path);
  const scope=['preflight','dedup','qualification','collection','cleanup'];
  manifest.verification={key:'verification',skill:'workflow-verification',
    entry:'workflow-verification/scripts/local.mjs#runActivity',
    instances:[verificationInstance('verify_stage',scope.slice(0,3)),verificationInstance('verify_final',scope)]};
  put(root,path,manifest);
  const actual=collectMethods(root);
  assert.deepEqual(actual.activities,before.activities);
  assert.deepEqual(actual.workflows[flows[1]].activities,manifest.activities);
  assert.notEqual(actual.workflows[flows[1]].dependency_file.sha256,before.workflows[flows[1]].dependency_file.sha256);
  for(const edit of [
    m=>m.activities.reverse(),m=>m.activities[1].skill_version='9.9.9',m=>m.extra=true,
    m=>m.verification=null,m=>m.verification.entry='other#runActivity',
    m=>m.verification.steps=[],m=>m.verification.instances=[],
    m=>m.verification.instances.reverse(),m=>m.verification.instances.pop(),
    m=>m.verification.instances[0].after='other',m=>m.verification.instances[0].scope.shift(),
    m=>m.verification.instances[1].scope.pop(),m=>m.verification.instances[0].key='verify_final',
    m=>m.verification.instances[0].criteria=' ',m=>m.verification.instances[1].evidence=false,
    m=>m.verification.instances[1].input_mapping.order='$input.verify_stage_order',
    m=>m.verification.instances[1].activity_key='collection'
  ]){
    const invalid=structuredClone(manifest);
    edit(invalid);
    put(root,path,invalid);
    assert.throws(()=>collectMethods(root),/WORKFLOW_METHOD_DEPENDENCY_MISMATCH|WORKFLOW_VERIFICATION_INVALID/,String(edit));
  }
});
