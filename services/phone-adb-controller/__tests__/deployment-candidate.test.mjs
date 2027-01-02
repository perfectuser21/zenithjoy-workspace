import {test} from 'node:test';
import assert from 'node:assert/strict';
import {realpathSync,mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {materializeCandidate} from '../deployment-candidate.mjs';
import {collectDeployment} from '../deployment-manifest.mjs';
import {createHash} from 'node:crypto';
test('真实Git候选物化保持生产文件不动，逐字节manifest能读回，污染版本拒绝重写',t=>{
 const temp=mkdtempSync(join(tmpdir(),'phone-candidate-test-'));t.after(()=>rmSync(temp,{recursive:true,force:true}));
 const root=join(temp,'repo'),cache=join(root,'.skills-source'),destination=join(temp,'candidate'),production=join(temp,'production');
 mkdirSync(join(cache,'distribution'),{recursive:true});mkdirSync(join(root,'services/phone-adb-controller'),{recursive:true});
 const git=(dir,...args)=>execFileSync('git',['-C',dir,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 const commit=dir=>{git(dir,'init','-q');git(dir,'config','core.hooksPath','/dev/null');git(dir,'add','.');git(dir,'-c','user.name=fixture','-c','user.email=fixture@example.invalid','commit','-qm','fixture');return git(dir,'rev-parse','HEAD');};
 writeFileSync(join(cache,'distribution/catalog.json'),JSON.stringify({profiles:{zenithjoy:{files:[]}}}));const skillSha=commit(cache);
 writeFileSync(join(root,'.gitignore'),'.skills-source\n');
 writeFileSync(join(root,'.skills-source.json'),JSON.stringify({version:1,repository:'perfectuser21/zenithjoy-skills',revision:skillSha,profile:'zenithjoy'}));
 for(const name of ['leadgen-run.sh','leadgen-rpc.mjs'])writeFileSync(join(root,'services/phone-adb-controller',name),'fixed candidate '+name);
 const progress=readFileSync(new URL('../recording-progress.py',import.meta.url));writeFileSync(join(root,'services/phone-adb-controller/recording-progress.py'),progress);
 writeFileSync(production,'original V1');const sha=commit(root),release={environment:`staging:${sha}`,payload:{components:[]}};
 const manifest=materializeCandidate({root,sha,destination,release});
 assert.equal(collectDeployment(destination,manifest).files.length,3);
 assert.equal(manifest.files.find(f=>f.deployed_path==='recording-progress.py').content_sha256,createHash('sha256').update(progress).digest('hex'));
 assert.deepEqual(readFileSync(join(destination,'recording-progress.py')),progress);
 assert.equal(readFileSync(production,'utf8'),'original V1');
 assert.equal(readFileSync(join(destination,'leadgen-run.sh'),'utf8'),'fixed candidate leadgen-run.sh');
 assert.throws(()=>materializeCandidate({root,sha,destination,release}));
 assert.equal(existsSync(join(destination,'deployment-manifest.json')),false,'观测ACK前不能宣称候选已安装');
});

test('候选保留只在历史宿主归档中的资源，并保持当前 Skill 发布组件字节', t => {
 const root=mkdtempSync(join(tmpdir(),'phone-candidate-archive-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const prefix='services/phone-adb-controller/';
 const source=join(root,'repo'),cache=join(source,'.skills-source'),destination=join(root,'runtime');
 const historicalPath=prefix+'skills/douyin-leadgen-103/references/runtime-calls.json';
 const currentPath=prefix+'skills/douyin-leadgen-103/SKILL.md';
 const archived=Buffer.from('{"historical":true}'), current=Buffer.from('当前 Activity Skill');
 const git=(directory,...args)=>execFileSync('git',['-C',directory,'-c','core.hooksPath=/dev/null','-c','user.name=fixture','-c','user.email=fixture@example.invalid',...args],{encoding:'utf8'}).trim();
 function commit(directory) {
  git(directory,'add','.');git(directory,'commit','-qm','fixture');
  return git(directory,'rev-parse','HEAD');
 }
 function write(path,bytes) {
  mkdirSync(join(path,'..'),{recursive:true});writeFileSync(path,bytes);
 }
 mkdirSync(cache,{recursive:true});
 git(cache,'init','-q');git(source,'init','-q');
 write(join(cache,'distribution/catalog.json'),JSON.stringify({profiles:{zenithjoy:{files:[]}}}));
 write(join(source,'.gitignore'),'.skills-source\n');
 write(join(source,'.skills-source.json'),JSON.stringify({repository:'perfectuser21/zenithjoy-skills',revision:commit(cache),profile:'zenithjoy'}));
 write(join(source,historicalPath),archived);
 write(join(source,currentPath),'历史 Activity Skill');
 const revision=commit(source);
 rmSync(join(source,historicalPath));
 write(join(source,currentPath),current);
 write(join(source,prefix,'legacy-host-skill-archive.json'),JSON.stringify({revision,paths:[historicalPath,currentPath]}));
 for(const file of ['leadgen-run.sh','leadgen-rpc.mjs'])write(join(source,prefix,file),file);
 const sha=commit(source);
 const digest=createHash('sha256').update(current).digest('hex');
 const release={environment:`staging:${sha}`,payload:{components:[{kind:'skill',revision:sha,path:currentPath,digest:'sha256:'+digest}]}};
 const materialized=materializeCandidate({root:source,sha,destination,release});
 const archiveEntry=materialized.files.find(file=>file.path===historicalPath);
 assert.ok(archiveEntry,'物理候选缺少归档中的历史宿主资源');
 assert.deepEqual(readFileSync(join(destination,archiveEntry.deployed_path)),archived);
 assert.deepEqual(readFileSync(join(destination,currentPath.slice(prefix.length))),current);
 assert.equal(collectDeployment(destination,materialized).files.length,materialized.files.length);
 assert.equal(existsSync(join(source,historicalPath)),false);
});

test('新版候选保留技能原文，固定源码与远端读回都拒绝旧启动器及授权工具',async t=>{
 const {deflateSync}=await import('node:zlib');
 const {spawnSync}=await import('node:child_process');
 const {fileURLToPath}=await import('node:url');
 const {stageCandidate}=await import('../deployment-candidate.mjs');
 const protocol='phone-package-transaction-v2',prefix='services/phone-adb-controller/';
 const temp=realpathSync(mkdtempSync(join(tmpdir(),'candidate-v2-')));t.after(()=>rmSync(temp,{recursive:true,force:true}));
 const root=join(temp,'source'),cache=join(root,'.skills-source');
 const write=(p,value)=>{mkdirSync(join(p,'..'),{recursive:true});writeFileSync(p,value,{mode:0o600});};
 const commit=dir=>{
  const git=(...args)=>execFileSync('git',['-C',dir,...args],{encoding:'utf8'}).trim();
  git('init','-q');git('add','-A');
  git('-c','user.name=Test','-c','user.email=fixture@example.invalid','-c','core.hooksPath=/dev/null','commit','-qm','fixture');
  return git('rev-parse','HEAD');
 };
 write(join(cache,'distribution/catalog.json'),JSON.stringify({profiles:{zenithjoy:{files:[]}}}));
 write(join(root,'.gitignore'),'.skills-source\n');
 write(join(root,'.skills-source.json'),JSON.stringify({repository:'perfectuser21/zenithjoy-skills',revision:commit(cache),profile:'zenithjoy'}));
 const retired=['commander/AGENTS.md','commander/wf-launch.sh','commander/wf-v2-io.py','deployment-effects.py',
 'official-agent-control.mjs',
 'official-child-host.mjs',
 'single-video-recovery.js',
 'single-video-recovery-authority.js',
 'single-video-recovery-0353.js',
 'single-video-recovery-0353-authority.js',
 'qualification-maintenance-commander.mjs', 'official-skill-owner.mjs',
 'official-commander-sdk.mjs', 'legacy-commander-cli.mjs', 'commander-owner-reconcile.mjs',
 'official-model-turn.mjs',
 'official-owner-read-connection.mjs',
 'runner-official-commander.mjs',
 'leadgen-skill-agent.mjs',
 'official-gateway-dependencies.mjs',
 'official-gateway-runtime.json',
 'official-gateway-runtime.mjs',
 'vendor/official-gateway-client.LICENSE.txt',
 'vendor/official-gateway-client.mjs',
 'vendor/official-gateway-sdk.json',
 'scripts/build-official-gateway-sdk.mjs',
 'scripts/official-gateway-sdk-inputs.json',
 'wf-run.sh','wf-run-lib.sh','harvest-cron.sh','harvest-fallback.sh',
 'cmdr-escort.txt',
 'cmdr-stream.txt'];
 const keep=['leadgen-run.sh','leadgen-rpc.mjs','commander/skills/workflow-commander/SKILL.md'];
 for(const name of [...retired,...keep])write(join(root,prefix,name),'fixture '+name);
 write(join(root,prefix,'deployment-protocol.json'),JSON.stringify({protocol}));
 const helpers=['commander/wf-agent-handoff.py','commander/wf-agent-lib.py'];
 for(const file of helpers)write(join(root,prefix,file),readFileSync(new URL('../'+file,import.meta.url)));
 const sha=commit(root),release={environment:'staging:'+sha,payload:{components:[]}};
 const folder=join(temp,'.local/share/zenithjoy/phone-candidates',sha),destination=join(folder,'runtime');
 const manifest=materializeCandidate({root,sha,destination,release});
 for(const file of helpers)assert.deepEqual(readFileSync(join(destination,file)),readFileSync(new URL('../'+file,import.meta.url)));
 for(const file of retired)assert.equal(existsSync(join(destination,file)),false,file);
 for(const file of keep)assert.equal(readFileSync(join(destination,file),'utf8'),'fixture '+file);
 assert.equal(manifest.protocol,protocol);
 await assert.rejects(stageCandidate({root,sha,plan:{environment:release.environment}}),/协议/);
 for(const path of retired)assert.throws(()=>materializeCandidate({root,sha,destination:join(temp,'bad'),release:{
  ...release,payload:{components:[{kind:'code',path:prefix+path,revision:sha}]}
 }}),/旧 Commander/);
 const identity={source_commit:sha,release_id:'fixture',manifest_sha256:'a'.repeat(64)};
 write(join(folder,'candidate-identity.json'),JSON.stringify(identity));write(join(folder,'run.sh'),'test');
 const spec={sha,protocol,identity,files:manifest.files,wrapper_sha256:createHash('sha256').update('test').digest('hex')};
 const probe=()=>spawnSync('python3',['-I',fileURLToPath(new URL('../deployment-candidate-remote.py',import.meta.url)),
   'presence',deflateSync(Buffer.from(JSON.stringify(spec))).toString('base64')],{env:{...process.env,HOME:temp},encoding:'utf8'});
 const ok=probe();assert.equal(ok.status,0,ok.stderr);assert.equal(JSON.parse(ok.stdout).state,'present');
 for(const file of [...retired,'commander/runtime-manifest.json']){
  const path=join(destination,file);write(path,'stale');
  const bad=probe();assert.notEqual(bad.status,0,file);assert.match(bad.stderr,/retired/);
  rmSync(path);
 }
});

test('新版实际候选经隔离双机安装和回读，禁止再发布旧入口或复用被污染的目录',async t=>{
 const {transportFixture}=await import('./candidate-transport-fixture.mjs');
 const protocol='phone-package-transaction-v2',fixture=transportFixture(t,{protocol});
 const outcome=fixture.run('normal');
 assert.ok(outcome.ok,JSON.stringify(outcome));assert.equal(outcome.result.protocol,protocol);
 for(const key of ['commander_entry','commander_runtime_snapshot_sha256'])assert.ok(!Object.hasOwn(outcome.result,key));
 for(const host of ['mmv','xian-m4']){
  const root=join(fixture.top,'remote-'+host,'.local/share/zenithjoy/phone-candidates',fixture.revision,'runtime');
  const installed=JSON.parse(readFileSync(join(root,'deployment-manifest.json')));
  assert.equal(installed.protocol,protocol);
  assert.equal(installed.target,host);
  assert.equal(installed.observation_id,'obs-'+host);
  for(const file of ['commander/AGENTS.md','commander/wf-launch.sh','commander/runtime-manifest.json','deployment-effects.py'])
   assert.equal(existsSync(join(root,file)),false);
  assert.equal(readFileSync(join(root,'commander/skills/workflow-commander/SKILL.md'),'utf8'),'# fixed fixture commander\n');
  if(host==='mmv')writeFileSync(join(root,'commander/wf-launch.sh'),'unexpected');
 }
 const before=readFileSync(join(fixture.top,'brain.jsonl'),'utf8');
 const retry=fixture.run('normal');assert.equal(retry.ok,false);assert.match(retry.error,/mmv\/presence/);
 assert.equal(readFileSync(join(fixture.top,'brain.jsonl'),'utf8'),before);
});

test('双机预发按归档索引的独立固定版本安装共享核验依赖并逐文件读回',async t=>{
 const temp=mkdtempSync(join(tmpdir(),'candidate-verification-'));
 t.after(()=>rmSync(temp,{recursive:true,force:true}));
 const root=join(temp,'repo'),cache=join(root,'.skills-source');
 const git=(dir,...args)=>execFileSync('git',['-C',dir,'-c','core.hooksPath=/dev/null','-c','user.name=test','-c','user.email=test@example.invalid',...args],{encoding:'utf8'}).trim();
 const commit=dir=>{git(dir,'add','.');git(dir,'commit','-qm','fixture');return git(dir,'rev-parse','HEAD');};
 const put=(dir,file,bytes)=>{mkdirSync(join(dir,file,'..'),{recursive:true});writeFileSync(join(dir,file),bytes);};
 const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
 mkdirSync(cache,{recursive:true});git(root,'init','-q');git(cache,'init','-q');
 const prefix='services/phone-adb-controller/',key='douyin_inbox_review';
 const index=prefix+'skills/douyin-leadgen-105/references/activity-methods.json';
 const entry='workflow-verification/scripts/local.mjs';
 const sources={
  [entry]:"export {runActivity} from './originals.mjs';",
  'workflow-verification/scripts/originals.mjs':"export {runActivity} from '../../activity-authoring/scripts/definition.mjs';",
  'activity-authoring/scripts/definition.mjs':"export {runActivity} from './activity.mjs';",
  'activity-authoring/scripts/activity.mjs':"export const runActivity=()=>42;",
 };
 const manifest=JSON.stringify({workflow_key:key,activities:[{activity_ref:key+'.review'}],
  verification:{key:'verification',skill:'workflow-verification',entry:entry+'#runActivity',instances:[
   {key:'verify_final',activity_key:'verification',after:'review',scope:['review'],criteria:'范围',evidence:'原件',
    input_mapping:Object.fromEntries(['order','delivery','readback','review'].map(role=>[role,'$input.verify_final_'+role]))}]}});
 const source='business-skills/zenithjoy/'+index;
 const central='perfectuser21/zenithjoy-skills';
 for(const [file,bytes] of Object.entries(sources))put(cache,file,bytes);
 const verificationRevision=commit(cache);
 const files=Object.fromEntries(Object.entries(sources).map(([file,bytes])=>[file,hash(bytes)]));
 put(cache,'distribution/verification-source.json',JSON.stringify({revision:verificationRevision,files}));
 put(cache,entry,"export const runActivity=()=>99;");
 put(cache,source,manifest);
 put(cache,'distribution/skills_source.py','fixed');
 put(cache,'distribution/catalog.json',JSON.stringify({version:1,profiles:{zenithjoy:{origin:'perfectuser21/zenithjoy-workspace',
  files:[{path:index,source,sha256:hash(manifest),mode:'100644'}]}}}));
 const pin=commit(cache);
 put(root,'.gitignore','.skills-source/\n');
 put(root,'.skills-source.json',JSON.stringify({version:1,repository:central,revision:pin,profile:'zenithjoy',loader_sha256:hash('fixed')}));
 put(root,'product-map/workflow-skill-sources.json',JSON.stringify({[key]:pin}));
 const revision=commit(root);
 for(const file of ['leadgen-run.sh','leadgen-rpc.mjs'])put(root,prefix+file,file);
 const sha=commit(root);
 put(cache,entry,'uncommitted');
 const release={environment:'staging:'+sha,payload:{components:[{kind:'skill',path:index,revision,digest:'sha256:'+hash(manifest)}]}};
 for(const host of ['mmv','xian-m4']){
  const destination=join(temp,host),result=materializeCandidate({root,sha,destination,release});
  const observed=collectDeployment(destination,result);
  for(const [file,bytes] of Object.entries(sources)){
   const matches=observed.files.filter(f=>f.deployed_path==='_foundation_sources/'+revision+'/'+file);
   assert.equal(matches.length,1,host+' 缺少固定核验文件 '+file);
   assert.equal(matches[0].content_sha256,hash(bytes));
   assert.deepEqual(matches[0].resolved_source,{repo:central,revision:verificationRevision,path:file});
  }
  const module=join(destination,'_foundation_sources',revision,entry);
  assert.equal((await import(module)).runActivity(),42);
  writeFileSync(module,'changed');
  assert.throws(()=>collectDeployment(destination,result),/digest/);
 }
 for(const [name,verification] of Object.entries({
  missing:{revision:'0'.repeat(40),files},
  drift:{revision:verificationRevision,files:{...files,[entry]:hash('wrong')}},
  partial:{revision:verificationRevision,files:{[entry]:files[entry]}},
 })){
  put(cache,'distribution/verification-source.json',JSON.stringify(verification));
  const next=commit(cache);
  put(root,'.skills-source.json',JSON.stringify({version:1,repository:central,revision:next,profile:'zenithjoy',loader_sha256:hash('fixed')}));
  put(root,'product-map/workflow-skill-sources.json',JSON.stringify({[key]:next}));
  const archive=commit(root);
  release.payload.components[0].revision=archive;
  put(root,prefix+'leadgen-run.sh',name);
  const candidate=commit(root);
  release.environment='staging:'+candidate;
  assert.throws(()=>materializeCandidate({root,sha:candidate,destination:join(temp,name),release}),/VERIFICATION_SOURCE/);
 }
});
