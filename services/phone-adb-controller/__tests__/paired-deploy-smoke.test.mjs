import {execFileSync,spawnSync} from 'node:child_process';
import {test} from 'node:test';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,rmSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {copyLegacyHostFixture} from './fixtures/legacy-host-source.mjs';
import {withDeploymentPrefixFixture} from './deployment-prefix-fixture.mjs';
import {prepare,transport,verify} from './fixtures/paired-deploy-smoke-transport.mjs';
const service=new URL('../',import.meta.url).pathname;
function fixture(t){
 const root=mkdtempSync(join(tmpdir(),'paired-smoke-'));t.after(()=>rmSync(root,{recursive:true,force:true}));prepare(root);
 const ssh=cmd=>transport(root,'ssh',['xian-m4',cmd]);
 const stage=ssh('mktemp -d /tmp/input-runtime-deploy.XXXXXX').stdout.trim();
 const scp=(...files)=>transport(root,'scp',['-q','-p',...files,`xian-m4:${stage}/`]);
 assert.equal(scp(join(service,'input-runtime-release.py')).status,0);
 const capture=()=>ssh(`python3 ${stage}/input-runtime-release.py capture ~/bin-harvest ~/.local/bin > ${stage}/expected.json`);
 const upload=()=>scp(join(service,'douyin-phone-adb'),join(service,'text-input-focus.py'));
 const install=(dirs='~/bin-harvest ~/.local/bin')=>ssh(`python3 ${stage}/input-runtime-release.py install ${stage}/douyin-phone-adb ${stage}/text-input-focus.py ${stage}/expected.json ~/.config/openclaw/douyin-phone-profiles.tsv ~/.local/share/zenithjoy/phone-locks ${dirs}`);
 return {root,stage,ssh,scp,capture,upload,install};
}
test('paired smoke executes real capture/install and reads both actual runtime pairs',t=>{
 const f=fixture(t);assert.equal(f.capture().status,0);assert.equal(f.upload().status,0);const r=f.install();assert.equal(r.status,0,r.stderr);
 const result=verify(f.root);assert.equal(result.status,'verified');assert.deepEqual(result.remote_dirs,['~/bin-harvest','~/.local/bin']);
});
test('a successful-looking upload without installation cannot satisfy smoke',t=>{
 const f=fixture(t);f.capture();f.upload();assert.throws(()=>verify(f.root),/not verified/);
});
test('wrong runtime destination is rejected, not accepted by a generic SSH stub',t=>{
 const f=fixture(t);f.capture();f.upload();assert.equal(f.install('~/bin-harvest ~/wrong').status,2);assert.throws(()=>verify(f.root),/not verified/);
});
test('missing helper rejects real installation and leaves both runtime paths empty',t=>{
 const f=fixture(t);f.capture();f.scp(join(service,'douyin-phone-adb'));assert.equal(f.install().status,2);assert.throws(()=>verify(f.root),/not verified/);
});
test('invalid staged source is rejected by real source guard before replacement',t=>{
 const f=fixture(t);f.capture();f.upload();writeFileSync(join(f.stage,'text-input-focus.py'),'INPUT_RUNTIME_REVISION = 99\n');const r=f.install();assert.equal(r.status,2);assert.match(r.stderr,/mismatch|incompatible/);assert.throws(()=>verify(f.root),/not verified/);
});
test('changed runtime after capture rejects CAS and preserves the changed original',t=>{
 const f=fixture(t);f.capture();f.upload();const target=join(f.root,'remote/bin-harvest/douyin-phone-adb');writeFileSync(target,'other writer\n');const r=f.install();assert.equal(r.status,2);assert.match(r.stderr,/CAS mismatch/);assert.equal(readFileSync(target,'utf8'),'other writer\n');assert.throws(()=>verify(f.root),/not verified/);
});
test('kernel owner prevents real install and never produces a verified receipt',t=>{
 const f=fixture(t);f.capture();f.upload();mkdirSync(join(f.root,'remote/locks/SER1.lock'));writeFileSync(join(f.root,'remote/locks/SER1.lock/owner'),'another-run\n');const r=f.install();assert.equal(r.status,2);assert.match(r.stderr,/owner exists/);assert.throws(()=>verify(f.root),/not verified/);
});
test('readback corruption after a real install invalidates the receipt',t=>{
 const f=fixture(t);f.capture();f.upload();assert.equal(f.install().status,0);writeFileSync(join(f.root,'remote/.local/bin/text-input-focus.py'),'changed\n');assert.throws(()=>verify(f.root),/readback/);
});
test('a later failed install cannot reuse an earlier successful receipt',t=>{
 const f=fixture(t);f.capture();f.upload();assert.equal(f.install().status,0);assert.equal(verify(f.root).status,'verified');
 assert.equal(f.install('~/bin-harvest ~/wrong').status,2);assert.throws(()=>verify(f.root),/not verified/);
});
test('unsafe source syntax fails before any runtime replacement',t=>{
 const f=fixture(t);f.capture();f.upload();writeFileSync(join(f.stage,'text-input-focus.py'),'INPUT_RUNTIME_REVISION = 1\nif broken:\n');
 const r=f.install();assert.equal(r.status,2);assert.throws(()=>verify(f.root),/not verified/);
});
test('unrelated deploy syntax/hash reads cannot invalidate a verified pair receipt',t=>{
 const f=fixture(t);f.capture();f.upload();assert.equal(f.install().status,0);
 assert.equal(f.ssh('md5 -q ~/bin-harvest/input-runtime-release.py ~/.local/bin/input-runtime-release.py 2>/dev/null | sort -u | wc -l').status,0);
 assert.equal(verify(f.root).status,'verified');
});

// 公司 readiness 的受控发行使用与生产相同的归档阅读器，但历史 Git 对象在本夹具内产生。
function companyReadinessFixture(run){
 return withDeploymentPrefixFixture((root,env)=>{
  const descriptor='services/phone-adb-controller/legacy-host-skill-archive.json';
  const pin=JSON.parse(readFileSync(join(root,descriptor),'utf8'));
  const git=(...args)=>execFileSync('git',['-C',root,'-c','user.name=fixture','-c','user.email=fixture@example.invalid',...args],{env,encoding:'utf8'}).trim();
  // 从还原并验过的中央原件建独立归档；保持候选的 Git 树只跟踪描述文件。
  for(const path of pin.paths){
   const target=join(root,path);mkdirSync(join(target,'..'),{recursive:true});
   copyLegacyHostFixture(path.split('/').slice(2).join('/'),target);
  }
  git('add','-f','--',...pin.paths);
  // a2764bf 归档早于工作流独立来源声明，只从临时归档索引移除声明。
  const sources='product-map/workflow-skill-sources.json';
  const candidateSources=git('rev-parse','HEAD:'+sources);
  git('rm','--cached','--',sources);
  pin.revision=git('commit-tree',git('write-tree'),'-p','HEAD','-m','fixture archived Skill files');
  assert.equal(git('ls-tree',pin.revision,'--',sources),'');
  git('reset','--mixed','--quiet','HEAD');
  for(const path of pin.paths)rmSync(join(root,path),{force:true});
  execFileSync('python3',['-I',join(root,'scripts/skills-source.py'),'install','--workspace',root],{env,stdio:'pipe',timeout:60000});
  writeFileSync(join(root,descriptor),JSON.stringify(pin)+'\n');
  git('add','--',descriptor);
  git('commit','--quiet','-m','fixture pinned readiness release');
  assert.equal(git('rev-parse','HEAD:'+sources),candidateSources);
  return run(join(root,'services/phone-adb-controller/deploy.sh'),env);
 });
}

for(const mode of ['schema-ready','missing-schema','invalid-json','active-census'])test(`真实dry-run公司readiness ${mode} 在admission/安装前判定`,t=>{
 const root=mkdtempSync(join(tmpdir(),'paired-company-readiness-'));t.after(()=>rmSync(root,{recursive:true,force:true}));prepare(root);
 // Model an unrelated active worker on the caller host; the remote census must be isolated.
 writeFileSync(join(root,'pgrep'),'#!/bin/sh\nexit 0\n',{mode:0o700});
 const result=companyReadinessFixture((deploy,env)=>spawnSync(process.execPath,[join(service,'__tests__/fixtures/deploy-smoke-runner.mjs'),deploy],{encoding:'utf8',timeout:30000,env:{...env,PATH:root+':'+process.env.PATH,PAIR_COMPANY_READINESS_MODE:mode==='active-census'?'schema-ready':mode,...(['schema-ready','active-census'].includes(mode)?{PAIR_DEPLOY_STOP_AT_ADMISSION:'1',PAIR_DEPLOY_ACTIVE_CENSUS:mode==='active-census'?'1':'0'}:{})}}));
 const output=result.stdout+result.stderr;
 assert.doesNotThrow(()=>readFileSync(join(root,'ssh.log'),'utf8'),output);
 if(['schema-ready','active-census'].includes(mode)) {
  assert.match(output,/"business_runtime_status":"disabled"/);assert.match(output,/"schema_verified":true/);
  assert.equal(result.error,undefined,'正向readiness必须真正结束，不能靠超时后的旧receipt通过');
  assert.notEqual(result.status,0,'explicit unresolved proof must fail closed');
  assert.match(output,new RegExp('Commander deployment admission: '+(mode==='active-census'?'active Commander process':'bounded cleanup references')),'must be the exact modeled census/proof rejection, not an unrelated script error');
  const census=JSON.parse(readFileSync(join(root,'remote-census.log'),'utf8').trim());
  assert.deepEqual(census,{args:['-f','[w]f-agent-run.sh|[w]f-v2.py worker'],status:mode==='active-census'?0:1});
  assert.match(output,/Commander部署准入通道关闭|MMV部署锁通道丢失|Commander仍有在途执行/,'must stop through the real guarded admission failure path');
  const messages=readFileSync(join(root,'admission.log'),'utf8').trim().split('\n').map(x=>JSON.parse(x));
  assert.deepEqual(messages,[{action:'admit'}],'schema通过后真实进入持锁准入，原未决run在安装前拒绝');
  assert.throws(()=>verify(root),/not verified/,'仅readiness通过不生成配套安装receipt');
  let uploads='';try{uploads=readFileSync(join(root,'scp.log'),'utf8');}catch{}
  assert.equal(uploads,'','rejected admission must perform zero uploads/installations');
 } else {
  assert.notEqual(result.status,0);
  assert.match(output,new RegExp(mode==='missing-schema'?'COMPANY_SCHEMA_NOT_READY':'COMPANY_READINESS_RESPONSE_INVALID'));
  assert.throws(()=>verify(root),/not verified/);
  let admission='';try{admission=readFileSync(join(root,'admission.log'),'utf8');}catch{}
  assert.equal(admission,'','readiness失败不得发出实际准入请求');
  let uploads='';try{uploads=readFileSync(join(root,'scp.log'),'utf8');}catch{}
  assert.equal(uploads,'','readiness失败不得执行任何安装上传');
 }
});

test('部署smoke仍执行真实业务准入，失败候选在readiness和上传前拒绝',t=>{
 const root=mkdtempSync(join(tmpdir(),'paired-business-rejected-'));t.after(()=>rmSync(root,{recursive:true,force:true}));prepare(root);
 const result=spawnSync(process.execPath,[join(service,'__tests__/fixtures/deploy-smoke-runner.mjs'),join(service,'deploy.sh')],{encoding:'utf8',timeout:30000,env:{...process.env,PATH:root+':'+process.env.PATH,PAIR_BUSINESS_ADMISSION_MODE:'failed'}});
 assert.notEqual(result.status,0);
 assert.match(result.stdout+result.stderr,/业务验收未通过或证据不完整/);
 for(const file of ['ssh.log','scp.log','admission.log'])assert.throws(()=>readFileSync(join(root,file)),{code:'ENOENT'},'业务拒绝不能进入readiness、持锁准入或安装');
 assert.throws(()=>verify(root),/not verified/);
});

test('SQL附件transport真实存三份源字节、实际SHA读回并拒绝篡改/未知目标',t=>{
 const f=fixture(t),source=join(service,'../../apps/api/db/migrations/20261014_130000_leadgen_outreach_bridge.sql');
 const name='20261014_130000_leadgen_outreach_bridge.sql',bytes=readFileSync(source);
 const text=readFileSync(join(service,'deployment-functions.sh'),'utf8');const block=text.slice(text.indexOf('deploy_release_evidence() {'),text.indexOf('# Commander 入口'));
 const codes=[...block.matchAll(/python3 -c '([^']+)'/g)].map(m=>m[1].replaceAll('\\"','"'));assert.equal(codes.length,3);
 for(const [host,base,local] of [['xian-m4','~/bin-harvest','remote/bin-harvest'],['mmv','~/bin-harvest','remote-mmv/bin-harvest'],['mmv','~/.openclaw/leadgen-scripts','remote-mmv/.openclaw/leadgen-scripts']]){
  const directory=base+'/release-evidence',file=directory+'/'+name,stage=directory+'/.'+name+'.deploy-new';
  assert.equal(transport(f.root,'ssh',[host,`python3 -c '${codes[1]}' ${directory}`]).status,0);
  assert.equal(transport(f.root,'scp',['-q','-p',source,host+':'+stage]).status,0);
  assert.equal(transport(f.root,'ssh',[host,`chmod 600 ${stage} && mv -f ${stage} ${file}`]).status,0);
  const actual=join(f.root,local,'release-evidence',name);assert.deepEqual(readFileSync(actual),bytes);assert.equal(statSync(actual).mode&0o777,0o600);
  const read=()=>transport(f.root,'ssh',[host,`python3 -c '${codes[2]}' ${file}`]);
  const hash=read();assert.equal(hash.status,0);assert.match(hash.stdout,/^[0-9a-f]{64}\n$/);assert.equal(hash.stdout.trim(),createHash('sha256').update(bytes).digest('hex'));
  writeFileSync(actual,'changed after upload');const changed=read();assert.equal(changed.status,0);assert.notEqual(changed.stdout,hash.stdout,'不得回固定假hash');
  rmSync(actual);assert.notEqual(read().status,0,'缺文件不能伪造成功hash');
 }
 assert.equal(transport(f.root,'scp',['-q',source,'xian-m1:~/bin-harvest/release-evidence/.'+name+'.deploy-new']).status,2);
 assert.equal(transport(f.root,'ssh',['xian-m4','python3 -c "print(1)" ~/outside/release-evidence/'+name]).status,2);
});

test('paired M4 batch adapter rejects wrong host, unknown command and unreviewed helper',t=>{
 const f=fixture(t),stage=join(f.root,'m4-payload-deploy.fixture');mkdirSync(stage);
 const install=`python3 ${stage}/deployment-m4-payload.py install ${stage}/payload.tar ${'a'.repeat(64)} before 0`;
 assert.equal(transport(f.root,'ssh',['unregistered-fixture-host',install]).status,2,'a batch command cannot fall back to generic record-only success');
 assert.equal(transport(f.root,'ssh',['xian-m4',install+' unexpected']).status,2);
 assert.equal(transport(f.root,'ssh',['xian-m4','mktemp -d /tmp/m4-payload-deploy.XXXXXX','unexpected-extra-arg']).status,2,'batch SSH cannot ignore additional argv');
 assert.equal(transport(f.root,'scp',['-q','-p',join(f.root,'payload.tar'),join(f.root,'unreviewed.py'),`xian-m4:${stage}/`]).status,2);
 assert.throws(()=>verify(f.root),/not verified/);
});


test('实际deploy.sh配套安装段在真实事务屏障下安装并读回两个消费者',t=>{
 const root=mkdtempSync(join(tmpdir(),'paired-transaction-fragment-'));t.after(()=>rmSync(root,{recursive:true,force:true}));prepare(root);
 const result=spawnSync(process.execPath,[join(service,'__tests__/fixtures/paired-deploy-install-fragment.mjs'),root,join(service,'deploy.sh')],{encoding:'utf8',timeout:30000,env:{...process.env,PATH:root+':'+process.env.PATH}});
 assert.equal(result.status,0,result.stdout+result.stderr);
 assert.equal(verify(root).status,'verified');
 const installs=readFileSync(join(root,'ssh.log'),'utf8');
 assert.match(installs,/install-maintenance smoke-paired-transaction/);
 for(const serial of ['SER1','SER2','SER3','SER4'])assert.equal(readFileSync(join(root,'remote/locks',serial+'.lock/owner'),'utf8').trim(),'phone-deploy-smoke-paired-transaction');
});


for(const kind of ['wrong-host','wrong-directory','disabled-loop'])test(`真实安装段变异 ${kind} 必须拒绝且没有配套receipt`,t=>{
 const root=mkdtempSync(join(tmpdir(),'paired-fragment-negative-'));t.after(()=>rmSync(root,{recursive:true,force:true}));prepare(root);
 const deploy=join(service,'deploy.sh'),original=readFileSync(deploy,'utf8'),start=original.indexOf('echo "=== [4/4]');
 let block=original.slice(start);
 if(kind==='wrong-host')block=block.replace('for host in xian-m4; do','for host in unregistered-host; do');
 if(kind==='wrong-directory')block=block.replace('install-maintenance $WF_PHONE_TRANSACTION $_input_stage/douyin-phone-adb $_input_stage/text-input-focus.py $_input_stage/expected.json ~/.config/openclaw/douyin-phone-profiles.tsv ~/.local/share/zenithjoy/phone-locks ~/bin-harvest ~/.local/bin','install-maintenance $WF_PHONE_TRANSACTION $_input_stage/douyin-phone-adb $_input_stage/text-input-focus.py $_input_stage/expected.json ~/.config/openclaw/douyin-phone-profiles.tsv ~/.local/share/zenithjoy/phone-locks ~/bin-harvest ~/wrong');
 if(kind==='disabled-loop')block=block.replace('for host in xian-m4; do','for host in; do');
 const mutation=join(root,'mutated-deploy.sh');writeFileSync(mutation,original.slice(0,start)+block);
 const result=spawnSync(process.execPath,[join(service,'__tests__/fixtures/paired-deploy-install-fragment.mjs'),root,deploy,mutation],{encoding:'utf8',timeout:30000,env:{...process.env,PATH:root+':'+process.env.PATH}});
 assert.notEqual(result.status,0,result.stdout+result.stderr);
 assert.throws(()=>verify(root),/not verified/);
});
