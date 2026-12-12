import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {parse} from 'yaml';
import {partitionFoundationBindings} from '../../../scripts/product-map/foundation-host-bindings.mjs';

const root=fileURLToPath(new URL('../../../',import.meta.url));
const flows=['douyin_video_discovery','douyin_video_processing','douyin_comment_scoring','douyin_lead_outreach'];
const numbers={douyin_video_discovery:'101',douyin_video_processing:'102',douyin_comment_scoring:'103',douyin_lead_outreach:'104'};
const sharedOwner='douyin_video_processing';
function document(key){return parse(readFileSync(root+'product-map/contracts/'+key+'.yaml','utf8'));}
function businessBindings(contract){
  return partitionFoundationBindings({document:contract,repoRoot:root,read:path=>readFileSync(root+path),resolveActivity:ref=>{
    const [owner,key]=ref.split('.');return document(owner).activities.find(a=>a.key===key);
  }});
}

test('四Workflow当前Skill身份精确绑定Agent与Foundation宿主，不回退旧CLI',()=>{
  for(const flow of flows){
    const current=document(flow),methods=businessBindings(current);
    const entry='services/phone-adb-controller/skills/douyin-leadgen-'+numbers[flow]+'/SKILL.md';
    assert.ok(readFileSync(root+entry,'utf8').includes('name: douyin-leadgen-'+numbers[flow]));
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
      assert.equal(binding.revision,'contract');
      assert.ok(binding.path.startsWith('services/phone-adb-controller/skills/'));
      const text=readFileSync(root+binding.path,'utf8');
      const front=parse(text.match(/^---\n([\s\S]*?)\n---/)[1]);
      assert.equal(binding.name,front.name);
      assert.equal(binding.version,front.metadata.version);
    }
  }
});

test('101共享102预检和收尾，各 Workflow 目录绑定自己的活动清单',()=>{
  const discovery=document(flows[0]);
  assert.equal(discovery.activities[0].ref,sharedOwner+'.preflight');
  assert.equal(discovery.activities.at(-1).ref,sharedOwner+'.cleanup');
  for(const flow of flows){
    const number=numbers[flow];
    const text=readFileSync(root+'services/phone-adb-controller/skills/douyin-leadgen-'+number+'/SKILL.md','utf8');
    const header=parse(text.match(/^---\n([\s\S]*?)\n---/)[1]);
    assert.equal(header.metadata.document_role,'workflow-index');
    const methods=JSON.parse(readFileSync(root+'services/phone-adb-controller/skills/douyin-leadgen-'+number+'/references/activity-methods.json','utf8'));
    assert.equal(methods.workflow_key,flow);
    assert.deepEqual(methods.activities.map(a=>a.activity_ref),document(flow).activities.map(a=>a.ref||flow+'.'+a.key));
  }
});

test('四条正式 profile 只固定当前 Skill 目录、各活动方法及受管资源说明',()=>{
  const lock=JSON.parse(readFileSync(root+'.skills-source.json','utf8'));
  for(const flow of flows){
    const profile=JSON.parse(readFileSync(root+'services/phone-adb-controller/registered-activity/profiles/'+flow+'.json','utf8')).profile;
    assert.equal(profile.skill_source.repository,lock.repository);assert.equal(profile.skill_source.revision,lock.revision);
    const expected=[profile.workflow_agent.workflow_skill,...profile.workflow_agent.support_files,...Object.values(profile.skill_runtime.activities).map(a=>a.skill)];
    assert.equal(new Set(expected).size,expected.length);
    for(const path of expected){
      const bytes=readFileSync(root+path);const actual=createHash('sha256').update(bytes).digest('hex');
      assert.equal(profile.files[path],actual,'Skill原始字节必须与正式固定摘要相等: '+path);
    }
    assert.ok(profile.workflow_agent.support_files.some(p=>p.endsWith('/foundation-managed-resources.md')));
    for(const a of Object.values(profile.skill_runtime.activities))assert.deepEqual(Object.keys(a),['skill']);
  }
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
    const dependency=JSON.parse(readFileSync(root+'services/phone-adb-controller/skills/douyin-leadgen-'+numbers[flow]+'/references/activity-methods.json','utf8'));
    assert.equal(dependency.workflow_key,flow);
    assert.deepEqual(dependency.activities.map(a=>a.activity_ref),contract.activities.map(a=>a.ref||flow+'.'+a.key));
  }
  assert.equal(references,14);assert.equal(unique.size,12);
});
