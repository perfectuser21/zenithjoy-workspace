import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parse} from 'yaml';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import Ajv from 'ajv';
import {partitionFoundationBindings} from '../foundation-host-bindings.mjs';
import {createRegisteredProfile,verifyRegisteredProfile} from '../../../services/phone-adb-controller/registered-activity/profile-definition.mjs';
import {loadContractsFromDisk} from '../contracts-lib.mjs';
import {planFor} from '../wf-plan.mjs';

const read = f => readFileSync(new URL('../../../'+f,import.meta.url));
const workflow = 'douyin_inbox_review';
const contract = () => parse(read('product-map/contracts/'+workflow+'.yaml').toString());

test('105 只冻结回访技能和索引，执行入口是通用 Agent',()=>{
  const doc=contract(), documents={[workflow]:doc};
  const actual=createRegisteredProfile({documents,workflow,lock:JSON.parse(read('.skills-source.json')),read});
  verifyRegisteredProfile(actual,{documents,workflow});
  assert.deepEqual(actual.contract.activities.map(a=>[a.key,a.runtime.executor_kind]),[['review','agent']]);
  const dir='services/phone-adb-controller/skills/';
  assert.deepEqual(Object.keys(actual.profile.files).sort(),[
    dir+'douyin-leadgen-105/SKILL.md', dir+'douyin-leadgen-105/references/activity-methods.json',
    dir+'douyin-leadgen-activity-105-review/SKILL.md']);
  assert.deepEqual(actual,JSON.parse(read(doc.implementation.foundation_registration.profile)));
  assert.deepEqual(doc.activities[0].outputs.map(o=>o.type),['Run']);
  assert.match(doc.activities[0].postconditions.map(p=>p.asserts).join(''),/断档/);
});

test('105 拒绝没有会话、授权起点、原单或夹带发送指令的输入',()=>{
  const doc=contract();
  assert.deepEqual(doc.runtime.input_schema,JSON.parse(read(doc.input_schema.$ref)));
  const valid=new Ajv().compile(doc.runtime.input_schema);
  const scope={conversation_ids:['thread_1'],order_ids:['order_1'],from_ms:1,until_ms:2};
  const sample={binding_key:'team',business:{scope}};
  assert.ok(valid(sample));
  for(const change of [{conversation_ids:[]},{order_ids:[]},{from_ms:null},{until_ms:0},{send:true},{message:'x'},{order_ids:['*']}]){
    assert.equal(valid({...sample,business:{scope:{...scope,...change}}}),false);
  }
});

test('105 只允许通用运行入口，归档内容与合同固定摘要一致',()=>{
  const plan=planFor(loadContractsFromDisk(),workflow,{allowMissing:true});
  assert.equal(plan.ok,false);
  assert.match(plan.errors.join(' '),/FOUNDATION_API_ONLY/);
  const document=contract(), ref=document.runtime.profile_ref;
  const repoRoot=fileURLToPath(new URL('../../../',import.meta.url));
  const methods=partitionFoundationBindings({document,repoRoot,read:f=>read(f).toString()});
  assert.deepEqual(methods.get('review').map(b=>[b.kind,b.name]),[['skill','douyin-leadgen-activity-105-review']]);
  assert.equal(ref.digest,'sha256:'+createHash('sha256').update(read(ref.path)).digest('hex'));
});
