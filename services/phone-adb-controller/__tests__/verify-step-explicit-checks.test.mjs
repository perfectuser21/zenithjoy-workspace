import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync,existsSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';
const entry=fileURLToPath(new URL('../verify-step.mjs',import.meta.url));
const benchmark=fileURLToPath(new URL('../checks/social-benchmark-leadgen.yaml',import.meta.url));
function cli(args){return spawnSync(process.execPath,[entry,...args],{encoding:'utf8',timeout:10000});}
test('未指定或指定不存在的检查文件时明确未知，不回退业务旧检查器',()=>{
 for(const args of [[],['--checks','/no/such/checks.yaml']]){
  const r=cli(['--stage','discovery',...args]);assert.equal(r.status,0,r.stderr);
  const result=JSON.parse(r.stdout.trim());assert.equal(result.gate.verdict,'unknown');assert.equal(result.gate.action,'fail_stage');
 }
});
test('显式检查文件损坏或不符合 schema 时不判成功',t=>{
 const dir=mkdtempSync(join(tmpdir(),'bad-checks-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 for(const [name,body] of [['malformed.yaml','probes: [not-valid'],['invalid.yaml','version: 1\nworkflow: fixture\nprobes: []\n']]){
  const file=join(dir,name);writeFileSync(file,body);const r=cli(['--stage','discovery','--checks',file]);
  assert.equal(r.status,0,r.stderr);const result=JSON.parse(r.stdout.trim());assert.equal(result.gate.verdict,'unknown');assert.equal(result.gate.action,'fail_stage');
 }
});
test('显式指定现有 benchmark 文件仍用通用检查器执行其 SQL',t=>{
 const dir=mkdtempSync(join(tmpdir(),'benchmark-checks-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const file=join(dir,'fake.mjs');writeFileSync(file,'export default {pool:{query:async()=>({rows:[{count:"2"}],fields:[{name:"count"}]})}};');
 const r=cli(['--stage','discovery','--checks',benchmark,'--run-tag','run-fixture','--metrics','{"candidates":2}','--deps',pathToFileURL(file).href]);
 assert.equal(r.status,0,r.stderr);const result=JSON.parse(r.stdout.trim());assert.equal(result.probes[0].key,'bench_candidates_persisted');assert.equal(result.probes[0].observed,2);assert.equal(result.gate.verdict,'pass');
});

test('旧获客检查文件已删除且不再随设备部署',()=>{
 assert.equal(existsSync(new URL('../checks/social-keyword-leadgen.yaml',import.meta.url)),false);
 assert.doesNotMatch(readFileSync(new URL('../deploy.sh',import.meta.url),'utf8'),/checks\/social-keyword-leadgen\.yaml/);
});
