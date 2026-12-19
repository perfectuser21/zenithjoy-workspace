import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {foundationFixture} from './helpers/leadgen-foundation-fixture.mjs';
import {prepareLeadgenHost} from '../leadgen-foundation/adapter.mjs';
import {sourceArchive} from '../leadgen-foundation/assembly.mjs';
import {verifyBoundContract} from '../leadgen-foundation/profile-contract.mjs';

test('102 工具声明和冻结源码均无旧资格脚本入口',()=>{
 const {contract,profile}=JSON.parse(fs.readFileSync(new URL('../leadgen-foundation/profiles/102.json',import.meta.url)));
 verifyBoundContract(contract,profile);
 const qualification=contract.activities.find(activity=>activity.key==='qualification').acceptance.document;
 for(const kind of ['proof','qualify','qualify-prepare','qualify-submit']){
  assert.equal(qualification.required_host_tools.includes(kind),false);
  assert.equal(profile.skill_runtime.host_tools.kinds.includes(kind),false);
 }
 const sources=sourceArchive(new URL('../leadgen-foundation/sources/102.json',import.meta.url));
 assert.doesNotMatch(sources['tools.py'],/COS_SECRET_|qualification\/main\.mjs/);
 assert.equal(fs.existsSync(new URL('../leadgen-foundation/sources/asr.json',import.meta.url)),false);
});

test('102 新装配与恢复均不携带预制转写脚本，也不生成动作证据',async()=>{
 const f=await foundationFixture('102');
 try{
  for(let attempt=0;attempt<2;attempt++){
   const host=await prepareLeadgenHost(f);
   const root=host.profile.cwd;
   assert.equal(fs.existsSync(path.join(root,'asr-runtime')),false);
   assert.equal(fs.existsSync(path.join(root,'qualification/runtime-deps.mjs')),false);
   assert.doesNotMatch(fs.readFileSync(path.join(root,'tools.py'),'utf8'),/qualification\/main\.mjs/);
   for(const name of ['receipts','qualification-receipts']){
    assert.deepEqual(fs.readdirSync(path.join(root,name)),['.keep']);
   }
   await host.verifySource();
  }
 }finally{f.close();}
});

test('冻结源码只接受摘要一致的纯文本',()=>{
 const root=fs.mkdtempSync('/tmp/leadgen-source-'),file=path.join(root,'archive.json');
 const source='YWJj',sha256=createHash('sha256').update(source).digest('hex');
 const write=item=>fs.writeFileSync(file,JSON.stringify({schema:'leadgen-host-source/v1',files:{'entry.js':item}}));
 try{
  write({source,sha256});assert.equal(sourceArchive(file)['entry.js'],source);
  write({source,sha256,encoding:'base64'});assert.throws(()=>sourceArchive(file),/SOURCE_ENCODING/);
  write({source,sha256:'0'.repeat(64)});assert.throws(()=>sourceArchive(file),/SOURCE_DIGEST/);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
