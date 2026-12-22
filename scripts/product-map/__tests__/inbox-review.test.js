import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parse} from 'yaml';
import Ajv from 'ajv';
import {createRegisteredProfile,verifyRegisteredProfile} from '../../../services/phone-adb-controller/registered-activity/profile-definition.mjs';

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
