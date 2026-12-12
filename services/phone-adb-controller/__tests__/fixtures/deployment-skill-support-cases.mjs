import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {deploymentAssertionPlan} from '../../deployment-preflight.mjs';
import {pinnedSkillSupportVerifier} from '../../deployment-fixed-source.mjs';
import {digest} from '../../runtime-definition.mjs';

function commit(root, message) {
 const git=(...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 git('init','-q');git('config','core.hooksPath','/dev/null');git('add','.');git('-c','user.name=QA','-c','user.email=qa@example.invalid','commit','-qm',message);
 return git('rev-parse','HEAD');
}

export function registerSkillSupportTests(centralPlanFixture) {
 test('固定声明和来源计划完整保留中央 Skill 支持文件',()=>{
  const {binding:parent,report,snapshot}=centralPlanFixture();
  const support=structuredClone(parent);
  support.path=parent.path.replace(/SKILL\.md$/,'references/example.json');
  support.resolved_source.path='business-skills/zenithjoy/'+support.path;
  support.purpose='foundation_host';
  support.content_sha256=digest(Buffer.from('example'));support.digest='sha256:'+support.content_sha256;
  delete support.name;delete support.version;
  support.raw=Object.fromEntries(['kind','path','repo','revision','purpose','digest','resolved_source'].map(k=>[k,structuredClone(support[k])]));
  snapshot.definitions.activities[0].payload.implementation_bindings.push(support);
  const row={...report.implementation_source_set[0],path:support.path,digest:support.digest,resolved_source:structuredClone(support.resolved_source)};
  report.implementation_source_set.push(row);report.implementation_source_set.sort((a,b)=>digest(a).localeCompare(digest(b)));
  const seen=[];const options={verifySupport:b=>seen.push(b.path)};
  const plan=deploymentAssertionPlan(report,snapshot,options);
  assert.deepEqual(plan.implementation_source_set,report.implementation_source_set);
  assert.deepEqual(seen,[support.path]);
  assert.throws(()=>deploymentAssertionPlan(report,snapshot,{verifySupport:()=>{throw Error('catalog mismatch');}}),/catalog mismatch/);
  support.raw.resolved_source.revision='a'.repeat(40);
  assert.throws(()=>deploymentAssertionPlan(report,snapshot,options));
 });
 test('核验支持文件读取固定 Workspace 锁与中央提交中的同一清单行',t=>{
  const root=mkdtempSync(join(tmpdir(),'fixed-skill-support-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
  const cache=join(root,'.skills-source');mkdirSync(join(cache,'distribution'),{recursive:true});
  const repo='perfectuser21/zenithjoy-workspace',central='perfectuser21/zenithjoy-skills',path='skills/example/references/schema.json';
  const row={path,source:'foundation-managed-resources/SKILL.md',sha256:digest(Buffer.from('example')),mode:'100644'};
  const catalog=join(cache,'distribution/catalog.json');
  writeFileSync(catalog,JSON.stringify({version:1,profiles:{zenithjoy:{origin:repo,files:[row]}}}));
  const pin=commit(cache,'catalog');writeFileSync(join(root,'.gitignore'),'.skills-source/\n');
  writeFileSync(join(root,'.skills-source.json'),JSON.stringify({profile:'zenithjoy',repository:central,revision:pin}));
  const revision=commit(root,'lock'),verify=pinnedSkillSupportVerifier(root);
  const binding={repo,revision,path,content_sha256:row.sha256,resolved_source:{repo:central,revision:pin,path:row.source}};
  writeFileSync(catalog,'{}'); // 本地未提交清单不能参与验真。
  verify(binding);
  for(const patch of [{path:'skills/example/free.json'},{content_sha256:'f'.repeat(64)},
    {resolved_source:{...binding.resolved_source,revision:'b'.repeat(40)}},{resolved_source:{...binding.resolved_source,repo:'other/repo'}},
    {resolved_source:{...binding.resolved_source,path:'other/file'}}]){
   assert.throws(()=>verify({...binding,...patch}));
  }
 });
}

export function registerAliasedSkillSupportTests(centralPlanFixture) {
 test('固定清单核验支持共享说明的中央真源，拒绝未验证映射',()=>{
  const {binding:parent,report,snapshot}=centralPlanFixture();
  const support=structuredClone(parent);
  support.path='services/phone-adb-controller/skills/douyin-leadgen-102/references/foundation-managed-resources.md';
  support.resolved_source.path='foundation-managed-resources/SKILL.md';
  support.purpose='foundation_host';
  support.content_sha256=digest(Buffer.from('shared'));support.digest='sha256:'+support.content_sha256;
  delete support.name;delete support.version;
  support.raw=Object.fromEntries(['kind','path','repo','revision','purpose','digest','resolved_source'].map(k=>[k,structuredClone(support[k])]));
  snapshot.definitions.activities[0].payload.implementation_bindings.push(support);
  const row={...report.implementation_source_set[0],path:support.path,digest:support.digest,resolved_source:structuredClone(support.resolved_source)};
  report.implementation_source_set.push(row);report.implementation_source_set.sort((a,b)=>digest(a).localeCompare(digest(b)));
  const seen=[];
  assert.doesNotThrow(()=>deploymentAssertionPlan(report,snapshot,{verifySupport:b=>{seen.push(b.path);assert.equal(b.resolved_source.path,'foundation-managed-resources/SKILL.md');}}));
  assert.deepEqual(seen,[support.path]);
  assert.throws(()=>deploymentAssertionPlan(report,snapshot),/中央Skill派生来源无效|固定中央Skill/);
  assert.throws(()=>deploymentAssertionPlan(report,snapshot,{verifySupport:()=>{throw Error('catalog mismatch');}}),/catalog mismatch/);
 });
}
