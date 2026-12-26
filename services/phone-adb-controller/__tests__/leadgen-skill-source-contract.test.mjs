import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {parse} from 'yaml';
import {readLegacyHostFixture} from './fixtures/legacy-host-source.mjs';
import {withDeploymentPrefixFixture} from './deployment-prefix-fixture.mjs';
import {partitionFoundationBindings,workflowSources} from '../../../scripts/product-map/foundation-host-bindings.mjs';

const root=fileURLToPath(new URL('../../../',import.meta.url));
const {read: readPinned,pins}=workflowSources(root,path=>readFileSync(root+path));
const rootRevision=JSON.parse(readFileSync(root+'.skills-source.json')).revision;
const flows=['douyin_video_discovery','douyin_video_processing','douyin_comment_scoring','douyin_lead_outreach'];
const numbers={douyin_video_discovery:'101',douyin_video_processing:'102',douyin_comment_scoring:'103',douyin_lead_outreach:'104'};
const workflowName=flow=>'douyin-leadgen-'+(flow==='douyin_lead_outreach'?'104-readonly':numbers[flow]);
const sharedOwner='douyin_video_processing';
function document(key){return parse(readFileSync(root+'product-map/contracts/'+key+'.yaml','utf8'));}
function businessBindings(contract){
  return partitionFoundationBindings({document:contract,repoRoot:root,read:path=>readFileSync(root+path),resolveDocument:document});
}

test('四Workflow当前Skill身份精确绑定Agent与Foundation宿主，不回退旧CLI',()=>{
  for(const flow of flows){
    const current=document(flow),methods=businessBindings(current);
    const entry='services/phone-adb-controller/skills/'+workflowName(flow)+'/SKILL.md';
    assert.equal(current.implementation.foundation_registration.workflow_agent.workflow_skill,entry);
    assert.equal(parse(readPinned(entry).toString().split('---\n')[1]).name,workflowName(flow));
    for(const activity of current.activities.filter(a=>!a.ref)){
      const code=methods.get(activity.key).filter(b=>b.kind==='code');
      assert.deepEqual(code,[],'Activity 方法仅绑定一个 Skill');
      assert.equal(code.some(b=>b.path==='services/phone-adb-controller/leadgen-workflow.mjs'),false,'旧CLI不再是当前Activity执行入口');
      assert.equal(activity.execution.primary_kind,'agent');
      assert.equal(activity.runtime.entry,'host.mjs');
      const bindings=methods.get(activity.key).filter(b=>b.kind==='skill');
      assert.equal(bindings.length,1);
      const binding=bindings[0];
      assert.equal(binding.repo,'perfectuser21/zenithjoy-workspace');
      assert.equal(binding.revision,pins[flow]===rootRevision?'contract':current.runtime.profile_ref.revision);
      assert.ok(binding.path.startsWith('services/phone-adb-controller/skills/'));
      const text=readPinned(binding.path).toString();
      const front=parse(text.match(/^---\n([\s\S]*?)\n---/)[1]);
      assert.equal(binding.name,front.name);
      assert.equal(binding.version,front.metadata.version);
    }
  }
});

test('101共享102预检/收尾，接手文档明确Activity范围与原部署门禁',()=>{
  const discovery=document(flows[0]);
  assert.equal(discovery.activities[0].ref,sharedOwner+'.preflight');
  assert.equal(discovery.activities.at(-1).ref,sharedOwner+'.cleanup');
  for(const flow of flows){
    const text=readPinned('services/phone-adb-controller/skills/'+workflowName(flow)+'/SKILL.md').toString();
    const header=parse(text.match(/^---\n([\s\S]*?)\n---/)[1]);
    assert.equal(header.metadata.document_role,'workflow-index','Workflow目录组织Activity，不替代独立方法');
    const map=JSON.parse(readLegacyHostFixture('skills/douyin-leadgen-'+numbers[flow]+'/references/runtime-calls.json','utf8'));
    assert.equal(map.workflow_key,flow);
    assert.equal(map.full_flow_entry,'leadgen-run.sh');
    assert.equal(map.single_activity_public_entry_available,true);
    assert.equal(map.single_activity_entry.protocol,'leadgen-activity-v1');
    assert.equal(map.single_activity_entry.validation,'source_ready_awaiting_real_handoff_acceptance');
    assert.ok(map.single_activity_entry.scope.includes('原进程'));
    assert.ok(map.single_activity_entry.outward_unknown.includes('不可resume'));
    assert.equal(map.raw_queue_cli_authorized,false);
  }
});

test('Skill和引用文件进入设备及MMV的实际发布清单，103不要求手机锁',()=>{
 return withDeploymentPrefixFixture((directory,env)=>{
  const root=directory+'/';
  const path=root+'services/phone-adb-controller/deploy.sh';
  const source=readFileSync(path,'utf8');
  const prefix=source.slice(0,source.indexOf('# 在任何SSH前核验部署源字节'));
  const names=execFileSync('/bin/bash',['-c',prefix+'\nprintf "%s\\n" "${DEVICE_RPC_PROBE_FILES[@]}" "${MMV_RUNTIME_FILES[@]}"',path],{encoding:'utf8',env}).trim().split('\n');
  for(const number of Object.values(numbers))for(const suffix of ['SKILL.md','references/runtime-calls.json','references/activity-methods.json']){
    const name='skills/douyin-leadgen-'+number+'/'+suffix;
    assert.equal(names.filter(x=>x===name).length,2,'设备与MMV必须各自发布 '+name);
    assert.ok(readLegacyHostFixture(name).length);
  }
  assert.equal(names.some(x=>x.endsWith('/references/reuse-map.json')),false,'已退役旧Skill依赖不得重新进入部署清单');
  const scoring=JSON.parse(readLegacyHostFixture('skills/douyin-leadgen-103/references/runtime-calls.json','utf8'));
  assert.ok(scoring.guards[0].includes('不取手机'),'103不得锁serial=none或占真实手机');
 });
});


test('每个独立Activity有独立方法Skill，四Workflow消费完整且精确的Activity方法版本',()=>{
  const unique=new Set();let references=0;
  for(const flow of flows){
    const contract=document(flow),methods=businessBindings(contract);
    for(const activity of contract.activities){
      references++;
      if(activity.ref)continue;
      const binding=methods.get(activity.key).find(b=>b.kind==='skill');
      const expected='douyin-leadgen-activity-'+numbers[flow]+'-'+activity.key.replaceAll('_','-');
      assert.equal(binding?.name,expected,'原整流程Skill不能冒作独立Activity方法：'+flow+'.'+activity.key);
      unique.add(binding.name);
    }
    const dependency=JSON.parse(readPinned('services/phone-adb-controller/skills/'+workflowName(flow)+'/references/activity-methods.json').toString());
    assert.equal(dependency.workflow_key,flow);
    assert.deepEqual(dependency.activities.map(a=>a.activity_ref),contract.activities.map(a=>a.ref||flow+'.'+a.key));
  }
  assert.equal(references,12);assert.equal(unique.size,10);
});
