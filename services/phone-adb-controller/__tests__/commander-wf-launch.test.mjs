import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,mkdirSync,existsSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';

const HERE=dirname(fileURLToPath(import.meta.url));
const LAUNCH=join(HERE,'..','commander','wf-launch.sh');
const STATUS=join(HERE,'..','commander','wf-status.sh');
function fixture(t){
 const home=mkdtempSync(join(tmpdir(),'wflaunch-retired-'));t.after(()=>rmSync(home,{recursive:true,force:true}));
 const bin=join(home,'bin');mkdirSync(bin);
 for(const cmd of ['ssh','openclaw','curl','adb','wfr'])writeFileSync(join(bin,cmd),'#!/bin/sh\nprintf "%s\\n" "$0 $*" >> "$HOME/external-actions.log"\nexit 0\n',{mode:0o755});
 const old=join(home,'old-run','runtime');mkdirSync(old,{recursive:true});writeFileSync(join(old,'wf-run.sh'),'#!/bin/sh\necho old >> "$HOME/external-actions.log"\n',{mode:0o755});
 return {home,env:{...process.env,HOME:home,PATH:bin+':'+process.env.PATH,WF_FROZEN_ROOT:join(home,'old-run')}};
}
const call=(args,env)=>spawnSync('bash',[LAUNCH,...args],{encoding:'utf8',env,timeout:10000});
const base=cap=>[cap,'xian-m4','legacy','SER1','business'];

test('参数校验拒绝非法 host 和能力名，不执行远程操作',t=>{
 const {home,env}=fixture(t);
 assert.equal(call(['keyword_acquisition','us-vps','legacy','S1','biz'],env).status,2);
 assert.equal(call(['Bad-Cap;rm','xian-m4','legacy','S1','biz'],env).status,2);
 assert.equal(existsSync(join(home,'external-actions.log')),false);
});
for(const capability of ['keyword_acquisition','benchmark_link_acquisition'])
 for(const options of [[],['--allow-missing'],['--dry-run']])
  test(`旧业务入口 ${capability} ${options.join(' ')} 无远程操作且拒绝`,t=>{
   const {home,env}=fixture(t);const r=call([...base(capability),...options],env);
   assert.equal(r.status,4,r.stderr);assert.match(r.stderr,/LEGACY_HARVEST_RETIRED/);
   assert.doesNotMatch(r.stdout,/WF_LAUNCHED/);assert.equal(existsSync(join(home,'external-actions.log')),false);
  });

test('wf-status 拒绝非法 host 和 TAG',t=>{
 const {env}=fixture(t);
 assert.equal(spawnSync('bash',[STATUS,'us-vps','cmd09292315'],{env}).status,2);
 assert.equal(spawnSync('bash',[STATUS,'xian-m4','cmd1;rm -rf ~'],{env}).status,2);
});
