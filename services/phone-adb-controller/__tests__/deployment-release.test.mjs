import {readLegacyHostFixture} from './fixtures/legacy-host-source.mjs';
import {test} from 'node:test';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,readdirSync,writeFileSync,mkdirSync,rmSync,existsSync,realpathSync} from 'node:fs';
import {prepareTransport} from './fixtures/m4-deploy-transport.mjs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {digest} from '../runtime-definition.mjs';
const path=new URL('../deployment-release.mjs',import.meta.url);
function fixture(){
 const manifest={source_repo:'fixture/repo',source_commit:'a'.repeat(40),files:[{path:'services/phone-adb-controller/run.sh',deployed_path:'run.sh',content_sha256:'b'.repeat(64)}]};
 const release={id:'release-1',environment:'production',target:'xian-m4',payload:{components:[{kind:'repo',repo:manifest.source_repo,revision:manifest.source_commit},{kind:'code',repo:manifest.source_repo,path:manifest.files[0].path,revision:manifest.source_commit,digest:'sha256:'+manifest.files[0].content_sha256}]}};
 release.manifest_sha256=digest({environment:release.environment,target:release.target,payload:release.payload});
 const options={manifest,releaseId:release.id,host:'xian-m4',environment:'production',collector:'trusted-fixture',attemptKey:'deploy-1',brainUrl:'http://brain.invalid',stateDir:mkdtempSync(join(tmpdir(),'release-observation-')),collect:async()=>({...manifest,observed_hostname:'m4-xian.local'})};
 const calls=[];let observation;
 options.request=async(endpoint,body)=>{calls.push({endpoint,body});if(body){assert.equal(readdirSync(options.stateDir).some(n=>n.endsWith('.request.json')),true,'网络前必须持久化');observation={id:'obs-1',release_id:release.id,payload:body};return {observation};}if(endpoint.endsWith('/observations/obs-1'))return {observation};if(endpoint.endsWith('/gate'))return {deployed:true,actual_matches:true,current_observation_id:'obs-1'};return {release};};
 return {options,release,calls};
}
test('真实采集→持久请求→观测精确回读→gate之后才发布manifest',async()=>{
 const {observeDeployment}=await import(path);const f=fixture();const result=await observeDeployment(f.options);
 assert.equal(result.release_id,'release-1');assert.equal(result.observation_id,'obs-1');assert.equal(result.target,'xian-m4');assert.deepEqual(f.calls.find(c=>c.body).body.components,f.release.payload.components);
 const stored=JSON.parse(readFileSync(join(f.options.stateDir,readdirSync(f.options.stateDir).find(n=>n.endsWith('.request.json'))),'utf8'));assert.equal(stored.body.collector,'trusted-fixture');assert.equal(stored.body.deployed,undefined);
});
test('候选观测为同路径的两个版本分别读回，并拒绝归档冒认当前版本或生产组件',async()=>{
 const {observeDeployment,candidateArchivePath}=await import(path);
 for(const scenario of ['candidate','wrong_archive_path','production']){
  const f=fixture(),{manifest}=f.options,revision='c'.repeat(40),[current]=manifest.files;
  const archived={...current,source_revision:revision,content_sha256:'d'.repeat(64),deployed_path:scenario==='wrong_archive_path'?'wrong.sh':candidateArchivePath(revision,current.path)};
  manifest.files.push(archived);
  f.options.environment=f.release.environment=scenario==='production'?'production':`staging:${manifest.source_commit}`;
  f.release.payload.components.push({kind:'repo',repo:manifest.source_repo,revision},
   {kind:'code',repo:manifest.source_repo,revision,path:current.path,digest:`sha256:${archived.content_sha256}`});
  f.release.manifest_sha256=digest({environment:f.release.environment,target:f.release.target,payload:f.release.payload});
  if(scenario==='candidate'){
   await observeDeployment(f.options);
   assert.deepEqual(f.calls.find(c=>c.body).body.components,f.release.payload.components);
  }else{
   await assert.rejects(observeDeployment(f.options),/归档|组件/);
   assert.equal(f.calls.some(c=>c.body),false);
  }
 }
});
test('独立依赖缺实际观测或摘要漂移时零中央部署ACK',async()=>{
 const {observeDeployment}=await import(path);
 for(const observed of [undefined,{preflight_pg:{manifest_sha256:'f'.repeat(64)}}]){
  const f=fixture();f.options.manifest.dependencies={preflight_pg:{manifest_sha256:'c'.repeat(64)}};
  f.options.collect=async()=>({...f.options.manifest,dependencies:observed,observed_hostname:'m4-xian.local'});
  await assert.rejects(observeDeployment(f.options),/依赖/);assert.equal(f.calls.some(c=>c.body),false);
 }
});
test('假target、未采集组件与漂移观测均禁止可运行manifest',async()=>{
 const {observeDeployment}=await import(path);
 const host=fixture();host.options.collect=async()=>({...host.options.manifest,observed_hostname:'unrelated-host'});await assert.rejects(observeDeployment(host.options),/机器/);assert.equal(host.calls.some(c=>c.body),false);
 const missing=fixture();missing.release.payload.components.push({kind:'skill',repo:'other/repo',path:'SKILL.md',revision:'a'.repeat(40),digest:'sha256:'+'c'.repeat(64)});missing.release.manifest_sha256=digest({environment:missing.release.environment,target:missing.release.target,payload:missing.release.payload});await assert.rejects(observeDeployment(missing.options),/组件/);assert.equal(missing.calls.some(c=>c.body),false);
 const gate=fixture();const request=gate.options.request;gate.options.request=(url,body)=>url.endsWith('/gate')?{deployed:false,actual_matches:false,current_observation_id:'other'}:request(url,body);await assert.rejects(observeDeployment(gate.options),/观测/);
});
test('观测网络重试持久同event与body；409固定blocked',async()=>{
 const {observeDeployment}=await import(path);const f=fixture();const request=f.options.request;const sent=[];let fail=true;
 f.options.request=async(url,body)=>{if(body){sent.push(body);if(fail){fail=false;throw Error('network');}}return request(url,body);};
 await assert.rejects(observeDeployment(f.options),/network/);await observeDeployment(f.options);assert.deepEqual(sent[0],sent[1]);
 const conflict=fixture();let posts=0;const original=conflict.options.request;conflict.options.request=async(url,body)=>{if(body){posts++;throw Object.assign(Error('conflict'),{status:409});}return original(url,body);};await assert.rejects(observeDeployment(conflict.options),/conflict/);await assert.rejects(observeDeployment(conflict.options),/blocked/);assert.equal(posts,1);
});
test('deploy入口发布新模块且必须在观测回读后才原子发布manifest',async()=>{
 const source=readFileSync(new URL('../deploy.sh',import.meta.url),'utf8');
 const files=source.match(/DEVICE_NODE_FILES=\(([^)]+)\)/s)[1];
 for(const name of ['runtime-binding.mjs','runtime-release.mjs','deployment-manifest.mjs'])assert.ok(files.includes(name),`部署漏发${name}`);
 assert.match(source,/deployment-unified-observe\.mjs/);
 const {observeUnified}=await import('../deployment-unified-observe.mjs');
 for(const version of [1,2]){
  const {options,calls,release}=fixture(),published=[];
  const plan={source_repo:options.manifest.source_repo,source_commit:options.manifest.source_commit,
   release_ids:{'xian-m4':release.id},releases:{mmv:release}};
  await assert.rejects(observeUnified({protocol:'phone-package-transaction-v'+version,plan,options,
   xianManifest:options.manifest,mmvManifest:options.manifest,collectXian:options.collect,publish:async(host,path,ack)=>{
    assert.equal(host,'xian-m4');assert.equal(path,'bin-harvest/deployment-manifest.json');
    assert.equal(ack.observation_id,'obs-1');
    assert.ok(calls.some(c=>c.endpoint.endsWith('/observations/obs-1')));
    assert.ok(calls.at(-1).endpoint.endsWith('/gate'));
    published.push(host);throw Error('fixture-stop-after-xian');
   }}),/fixture-stop-after-xian/);
  assert.deepEqual(published,['xian-m4']);
 }
});

test('四流程正式部署覆盖 RPC 固定依赖、四新计划和 MMV 同 SHA 实测 manifest',async()=>{
 const {RPC_FILES}=await import('../leadgen-client.mjs');
 const source=readFileSync(new URL('../deploy.sh',import.meta.url),'utf8');
 const marker='# 在任何SSH前核验部署源字节';assert.ok(source.includes(marker));
 const prefix=source.slice(0,source.indexOf(marker));
 // Evaluate the real pre-network array expansion, including transitive probe files.
 const array=name=>execFileSync('/bin/bash',['-c',prefix+"\nprintf '%s\\0' \"${"+name+"[@]}\"",new URL('../deploy.sh',import.meta.url).pathname],{encoding:'utf8'}).split('\0').filter(Boolean);
 const rpc=array('RPC_FILES');assert.deepEqual([...rpc].sort(),[...RPC_FILES].sort());
 const mmv=array('MMV_RUNTIME_FILES');assert.equal(new Set(mmv).size,mmv.length,'MMV actual runtime has one target per file');
 const device=[...array('DEVICE_SH_FILES'),...array('DEVICE_NODE_FILES'),...array('DEVICE_RPC_PROBE_FILES'),...array('DEVICE_PLAN_FILES'),...array('DEVICE_CTL_FILES')];assert.equal(new Set(device).size,device.length,'M4 manifest arguments must not contain repeated installed paths');
 for(const name of RPC_FILES){assert.equal(mmv.filter(file=>file===name).length,1,`MMV实际运行包须恰好一份RPC依赖 ${name}`);assert.equal(device.filter(file=>file===name).length,1,`设备实际冻结须恰好一份RPC依赖 ${name}`);}
 for(const key of ['douyin_video_discovery','douyin_video_processing','douyin_comment_scoring','douyin_lead_outreach']){
  assert.ok(array('DEVICE_PLAN_FILES').includes(`plans/${key}.plan`));assert.ok(array('DEVICE_PLAN_FILES').includes(`plans/${key}.steps.json`));
 }
 for(const key of ['keyword_acquisition','benchmark_link_acquisition'])assert.ok(array('DEVICE_PLAN_FILES').includes(`plans/${key}.plan`),'退役入口需覆盖历史plan flag');
 assert.match(source,/deployment-manifest\.mjs.*MMV_RUNTIME_FILES/);
 assert.match(source,/MMV_RUNTIME_FILES=/);
 assert.match(source,/deployment-unified-observe\.mjs" "\$WF_DEPLOY_PLAN_FILE" "\$DEPLOY_MANIFEST" "\$MMV_MANIFEST"/,'MMV与device各自实读并共享目标内唯一ACK');
});

test('RPC 声明覆盖所有本地静态依赖，防远端部署漏传递依赖',async()=>{
 const {RPC_FILES}=await import('../leadgen-client.mjs');
 for(const file of RPC_FILES){
  const source=readLegacyHostFixture(file,'utf8');
  const imports=[...source.matchAll(/(?:require\(|import\(|from\s+)['"]\.\/([^'"]+)['"]/g)].map(m=>m[1]);
  for(const relative of imports){const dependency=new URL(relative,new URL('../'+file,import.meta.url)).pathname.split('/phone-adb-controller/')[1];assert.ok(RPC_FILES.includes(dependency),`${file} 的远端依赖未冻结: ${dependency}`);}
 }
});

test('MMV正式观测用真实中央机器hostname；device身份冒认MMV拒绝',async()=>{
 const {observeDeployment}=await import(path);
 for(const hostname of ['aad17-2.macminivault.com','m4-xian.local']){
  const f=fixture();f.release.target='mmv';f.release.manifest_sha256=digest({environment:f.release.environment,target:'mmv',payload:f.release.payload});f.options.host='mmv';f.options.collect=async()=>({...f.options.manifest,observed_hostname:hostname});
  if(hostname.startsWith('aad17-2')){const actual=await observeDeployment(f.options);assert.equal(actual.target,'mmv');assert.equal(f.calls.find(c=>c.body).body.target,'mmv');}
  else{await assert.rejects(observeDeployment(f.options),/实际机器身份/);assert.equal(f.calls.some(c=>c.body),false);}
 }
});


test('actual MMV and M4 copy loops preserve nested paths and atomic failure before ACK (isolated filesystem transport fixture)',()=>{
 const source=readFileSync(new URL('../deploy.sh',import.meta.url),'utf8');
 const prefix=source.slice(0,source.indexOf('# 在任何SSH前核验部署源字节'));
 for(const scenario of [{host:'mmv',root:'~/.local/share/zenithjoy/leadgen-scripts',version:2,array:'MMV_JS_FILES',start:'echo "=== [1/3]',end:'echo "=== [1b/3]'},{host:'mmv',root:'~/.openclaw/leadgen-scripts',array:'MMV_JS_FILES',start:'echo \"=== [1/3]',end:'echo \"=== [1b/3]'},{host:'xian-m4',root:'~/bin-harvest',array:'DEVICE_NODE_FILES',start:'  for f in \"${DEVICE_NODE_FILES[@]}\";',end:'  # 探针在设备也必须保留原嵌套路径'}]){
 const start=source.indexOf(scenario.host==='xian-m4'?'echo "=== [3/3]':scenario.start),end=source.indexOf(scenario.host==='xian-m4'?'echo "=== [4/4]':scenario.end,start);
 assert.ok(start>0&&end>start);const loop=source.slice(start,end);
 for(const failure of ['', 'mkdir', 'scp', 'mv']){
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'deploy-nested-fixture-')));
  try{
   const src=join(dir,'source'),remote=join(dir,'remote',...(scenario.host==='xian-m4'?['bin-harvest']:[])),bin=join(dir,'bin'),ack=join(dir,'ack');
   for(const d of [src,remote,bin,join(src,'commander'),join(src,'config')])mkdirSync(d,{recursive:true});
   const files=['top.mjs','commander/wf-agent-handoff.py','commander/wf-agent-lib.py','config/leadgen-outreach-rate-ramp.json'];
   for(const file of files){writeFileSync(join(src,file),file.endsWith('.py')?'x = 1\n':file.endsWith('.json')?'{}\n':'export const fixture = 1;\n');if(!file.includes('/'))writeFileSync(join(remote,file),'# old fixture bytes\n');}
   writeFileSync(join(bin,'ssh'),`#!/usr/bin/env python3
import os,sys,subprocess
assert sys.argv[1]==os.environ['FIXTURE_HOST']
command=' '.join(sys.argv[2:]).replace(os.environ['FIXTURE_ROOT'],os.environ['FIXTURE_REMOTE']).replace('/opt/homebrew/bin/node',os.environ['FIXTURE_NODE'])
assert os.environ['FIXTURE_REMOTE'] in command
fail=os.environ.get('FIXTURE_FAIL')
if fail=='mkdir' and command.startswith('mkdir '):sys.exit(72)
if fail=='mv' and 'mv -f ' in command:sys.exit(73)
sys.exit(subprocess.call(['/bin/bash','-c',command]))
`,{mode:0o755});
   writeFileSync(join(bin,'scp'),`#!/usr/bin/env python3
import os,sys,shutil,pathlib
if os.environ.get('FIXTURE_FAIL')=='scp':sys.exit(74)
source,destination=sys.argv[-2:]
prefix=os.environ['FIXTURE_HOST']+':'+os.environ['FIXTURE_ROOT']+'/'
assert destination.startswith(prefix)
relative=destination[len(prefix):]
assert '..' not in pathlib.Path(relative).parts
try:shutil.copy2(source,pathlib.Path(os.environ['FIXTURE_REMOTE'])/relative)
except OSError:sys.exit(75)
`,{mode:0o755});
   const transport=scenario.host==='xian-m4'?prepareTransport(dir):null;
   const script=prefix+'\nselect_deployment_layout phone-package-transaction-v'+(scenario.version??1)+'\nD="$FIXTURE_SOURCE"\nhost="$FIXTURE_HOST"\n'+(transport?'DEVICE_SH_FILES=(); DEVICE_RPC_PROBE_FILES=(); DEVICE_PLAN_FILES=(); FAILED=0\n':'')+scenario.array+'=(top.mjs commander/wf-agent-handoff.py commander/wf-agent-lib.py config/leadgen-outreach-rate-ramp.json)\n'+loop+'\ntouch "$FIXTURE_ACK"\n';
   let failed=false,detail='';try{execFileSync('/bin/bash',['-c',script,new URL('../deploy.sh',import.meta.url).pathname],{env:{...process.env,...transport?.env,PATH:bin+':'+process.env.PATH,FIXTURE_SOURCE:src,FIXTURE_REMOTE:remote,FIXTURE_ACK:ack,FIXTURE_FAIL:failure,FIXTURE_HOST:scenario.host,FIXTURE_ROOT:scenario.root,FIXTURE_NODE:process.execPath},stdio:'pipe'});}catch(error){failed=true;detail=error.stderr?.toString()||error.message;}
   assert.equal(failed,Boolean(failure),scenario.host+' actual script failure phase '+(failure||'successful nested copy')+' '+detail);
   assert.equal(existsSync(ack),!failure,'no completion/ACK after mkdir, scp or mv failure');
   if(failure)assert.equal(readFileSync(join(remote,files[0]),'utf8'),'# old fixture bytes\n','failed atomic replacement preserves previous final');
   else for(const file of files)assert.equal(readFileSync(join(remote,file),'utf8'),readFileSync(join(src,file),'utf8'));
  }finally{rmSync(dir,{recursive:true,force:true});}
 }
 }
});

test('宿主 PG 与固定源和实际观测一致时，不要求在 Activity 冒充代码',async()=>{
 const {observeDeployment}=await import(path);
 const {preflightPgLockIdentity}=await import('../preflight-pg-dependencies.mjs');
 const settled=preflightPgLockIdentity();
 for(const scenario of ['matching','absent','drift','foreign','archived']){
  const f=fixture(),{manifest}=f.options;
  const file={path:'services/phone-adb-controller/preflight-pg-lock.json',deployed_path:'preflight-pg-lock.json',content_sha256:settled.lock_sha256};
  if(scenario==='drift')file.content_sha256='f'.repeat(64);
  if(scenario==='archived')file.source_revision='d'.repeat(40);
  if(scenario!=='absent')manifest.files.push(file);
  manifest.dependencies={preflight_pg:{...settled,source_commit:scenario==='foreign'?'d'.repeat(40):manifest.source_commit}};
  if(scenario==='matching'){
   const observed=await observeDeployment(f.options);
   assert.equal(observed.observation_id,'obs-1');
   assert.deepEqual(f.calls.find(call=>call.body).body.components,f.release.payload.components);
  }else{
   await assert.rejects(observeDeployment(f.options),/依赖/);
   assert.ok(!f.calls.some(call=>call.body));
  }
 }
});
