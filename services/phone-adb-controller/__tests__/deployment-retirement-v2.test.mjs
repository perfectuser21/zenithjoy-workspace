import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {buildWriteSet,parseDeployArrays} from '../deployment-write-set.mjs';
import {verifyTransactionProtocol} from '../deployment-protocol.mjs';
import {verifyRecoveryDescriptor} from '../deployment-backend.mjs';
import {readLegacyHostFixture} from './fixtures/legacy-host-source.mjs';

const service=fileURLToPath(new URL('..',import.meta.url));
const repo=fileURLToPath(new URL('../../..',import.meta.url));
const prefix='services/phone-adb-controller/';
const groups=parseDeployArrays(readFileSync(service+'/deploy.sh','utf8'));
const sha='b'.repeat(40);
const base={groups,sha,homes:{mmv:'/Users/mmv','xian-m4':'/Users/m4'},
 read:path=>path.startsWith(prefix)?readLegacyHostFixture(path.slice(prefix.length)):readFileSync(repo+'/'+path),
 mode:()=>0o644,commanderFiles:['wf-v2.py','AGENTS.md','skills/workflow-commander/SKILL.md'],
 commanderManifest:Buffer.from('{"protocol":"commander-v2"}')};

test('新版三处运行目录只保留固定技能，不下发要求调用旧网关的 Commander 指令',()=>{
 const instruction='commander/AGENTS.md';
 const skill='commander/skills/workflow-commander/SKILL.md';
 const prior=buildWriteSet(base);
 const current=buildWriteSet({...base,protocol:'phone-package-transaction-v2'});
 for(const [host,path] of [['mmv','bin-harvest'],['xian-m4','bin-harvest'],['mmv','.local/share/zenithjoy/leadgen-scripts']]){
  const old=path==='bin-harvest'?path:'.openclaw/leadgen-scripts';
  const entry=(set,dir,file)=>set[host].find(e=>e.path===dir+'/'+file);
  assert.ok(entry(prior,old,instruction));
  assert.ok(entry(prior,old,skill));
  assert.deepEqual(entry(current,path,skill)?.after,entry(prior,old,skill).after);
  assert.equal(entry(current,path,instruction),undefined,host+'/'+path);
 }
});

test('v2 新部署不写旧 OpenClaw 路径，保留独立发布技能入口及现役镜像脚本',()=>{
 const set=buildWriteSet({...base,protocol:'phone-package-transaction-v2'});
 for(const [host,entries] of Object.entries(set)) {
  const old=entries.map(({path})=>path).filter(path=>path.split('/').some(part=>part==='.openclaw'||part==='openclaw-root'||part==='openclaw'));
  assert.deepEqual(old,[],`${host} 的新事务仍会写入旧 OpenClaw 路径`);
 }
 assert.ok(set.mmv.some(({path})=>path==='.local/share/zenithjoy/leadgen-scripts/leadgen-notion-mirror.js'),
  '现役获客镜像必须进入新部署包');
 for(const f of groups.MMV_TOPLEVEL_FILES){
  assert.ok(buildWriteSet(base).mmv.some(e=>e.path==='.openclaw/'+f));
  assert.ok(!set.mmv.some(e=>e.path.endsWith('/'+f)),f);
 }
 for(const name of ['wf-run.sh','wf-run-lib.sh','harvest-cron.sh','harvest-fallback.sh']){
  assert.equal(groups.DEVICE_SH_FILES.includes(name),name!=='harvest-fallback.sh',name+' 应保留主线 #2761 的退役范围');
  for(const entries of Object.values(set))assert.ok(!entries.some(e=>e.path.endsWith('/'+name)),name);
 }
 for(const entries of Object.values(set))assert.ok(entries.some(e=>e.path==='bin-harvest/leadgen-run.sh'));
 const skill=set.mmv.find(({path})=>path==='.codex-team1/skills/multi-platform-publish');
 assert.equal(skill?.after.kind,'symlink','发布技能入口必须保留');
 assert.equal(skill.after.target,`/Users/mmv/.local/share/zenithjoy/publish-releases/${sha}/.agents/skills/multi-platform-publish`);
});

test('原事务身份漂移及未知协议均不能当作历史 v1 恢复',()=>{
 const tx='phone-retirement-fixture', previous='a'.repeat(40);
 const original={schema_version:1,transaction:tx,source_commit:sha,
  plan:{source_commit:sha,release_ids:{mmv:'m', 'xian-m4':'x'}},
  previous_plan:{source_commit:previous,release_ids:{mmv:'old-m', 'xian-m4':'old-x'}}};
 const snapshot=structuredClone(original);
 assert.deepEqual(verifyRecoveryDescriptor(original,sha,tx),snapshot);
 assert.deepEqual(original,snapshot,'读取历史事务不能改写其内容');
 assert.throws(()=>verifyRecoveryDescriptor(original,'c'.repeat(40),tx),/身份/);
 assert.throws(()=>verifyRecoveryDescriptor(original,sha,'other'),/身份/);
 for(const protocol of ['phone-package-transaction-v999','phone-package-transaction-v2','',null,undefined]) {
  assert.throws(()=>verifyRecoveryDescriptor({...original,protocol},sha,tx),/protocol|协议/i,
   '未知或不匹配协议不能被当作 v1 恢复');
 }
});

test('v1 原写集保持稳定，未知协议不得静默作为 v1 执行',()=>{
 const original=buildWriteSet(base);
 assert.deepEqual(buildWriteSet({...base,protocol:'phone-package-transaction-v1'}),original,
  '历史 v1 冻结写集不能由新协议重算为不同内容');
 assert.ok(original.mmv.some(({path})=>path==='.openclaw/commander/runtime-manifest.json'));
 assert.throws(()=>buildWriteSet({...base,protocol:'phone-package-transaction-v999'}),/protocol|协议/i,
  '未知协议不能回落到历史 v1');
 for(const protocol of ['',null,'phone-package-transaction-v2 '] )
  assert.throws(()=>buildWriteSet({...base,protocol}),/protocol|协议/i);
});

test('v2 禁止部署清单通过路径别名重新引入旧目录',()=>{
 const bad=structuredClone(groups);
 bad.DEVICE_CTL_DIRS.push('.openclaw');
 assert.throws(()=>buildWriteSet({...base,groups:bad,protocol:'phone-package-transaction-v2'}),/destination/);
});

test('历史 v1 协议验证器拒绝 v2、未知版本及额外字段',()=>{
 assert.equal(verifyTransactionProtocol(Buffer.from('{"protocol":"phone-package-transaction-v1"}')),true);
 for(const bytes of ['{"protocol":"phone-package-transaction-v2"}','{"protocol":"phone-package-transaction-v999"}',
  '{"protocol":"phone-package-transaction-v1","force":true}']) {
  assert.throws(()=>verifyTransactionProtocol(Buffer.from(bytes)),/protocol/i);
 }
});

test('新版双机完整写集可由实际事务模块冻结、读回、撤回，全程不创建旧目录',t=>{
 const protocol='phone-package-transaction-v2';
 const script=`
import importlib.util, json, sys, tempfile
from pathlib import Path
spec=importlib.util.spec_from_file_location('transaction',sys.argv[1])
tx=importlib.util.module_from_spec(spec)
spec.loader.exec_module(tx)
for target,entries in json.loads(Path(sys.argv[3]).read_text()).items():
 with tempfile.TemporaryDirectory() as folder:
  home=Path(folder).resolve()
  for entry in entries:
   if entry['after']['kind']=='symlink':
    entry['after']['target']=entry['after']['target'].replace('/Users/mmv/',str(home)+'/',1)
  identity=dict(protocol=sys.argv[2],target=target,source_commit='b'*40,previous_source_commit='a'*40,
                release_id='b'*36,previous_release_id='a'*36)
  tx.prepare(home,'fixture',entries,identity)
  frozen=tx.read_transaction(home,'fixture')
  assert [e['path'] for e in entries]==[e['path'] for e in frozen['entries']]
  tx.rollback(home,'fixture')
  tx.release(home,'fixture',identity['previous_release_id'])
  assert not (home/'.openclaw').exists() and not (home/'openclaw-root').exists()
`;
 const dir=mkdtempSync(join(tmpdir(),'phone-write-set-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const input=join(dir,'entries.json');
 writeFileSync(input,JSON.stringify(buildWriteSet({...base,protocol})));
 execFileSync('python3',['-B','-c',script,service+'/deployment-transaction.py',protocol,input],{timeout:30000});
});

test('业务入口不能再解析旧脚本目录、旧依赖或向已退役工作区复制回执',()=>{
 const files=['batch2.sh','company-config-readiness.mjs','harvest-keyword-lib.sh','harvest-keyword.sh',
 'leadgen-client.mjs','leadgen-notion-mirror.js','leadgen-run.sh','outreach-tick.sh',
 'qualification-maintenance-database.mjs','queued-video-lib.sh','wf-run-lib.sh','wf-run.sh','workflow-result.sh'];
 const old=files.filter(file=>/\.openclaw\/(leadgen-scripts|node_modules|package\.json)|openclaw-root\/workspaces-root/.test(readFileSync(join(service,file),'utf8')));
 assert.deepEqual(old,[]);
});

test('实际 Bash 按核验版本排除旧 SOP、启动发布且不触发旧 Commander',()=>{
 const deploy=readFileSync(join(service,'deploy.sh'),'utf8');
 const section=(from,to)=>{
  const start=deploy.indexOf(from),end=deploy.indexOf(to,start);
  assert.ok(start>=0&&end>start);
  return deploy.slice(start,end);
 };
 const body=`set -euo pipefail
source "$1/deployment-functions.sh"
cd "$1"
D=.
REPO_ROOT=/fixture
FAILED=0
LEGACY_HOST_PAYLOAD=''
ssh(){ echo "ssh $*"; if [[ "$*" == *deploy-stdin ]]; then cat; fi; }
scp(){ echo "scp $*"; }
git(){ printf '%040d' 1; }
select_deployment_layout "$2"
if [[ "$2" != phone-package-transaction-v1 ]]; then
  commander_admission
  deploy_commander
fi
MMV_TOPLEVEL_FILES=(cmdr-stream.txt cmdr-escort.txt)
${section('echo "=== [2/3]', 'echo "=== [2b/3]')}
${section('activate_publish_package() {',': "${WF_RELEASE_IDS')}
activate_publish_package`;
 const run=version=>execFileSync('bash',['-c',body,'test',service,version],{encoding:'utf8',stdio:'pipe',
  env:{PATH:process.env.PATH,MMV_SCRIPT_ROOT:'~/.openclaw',PACKAGE_PROTOCOL:'phone-package-transaction-v1'}});
 const legacy=run('phone-package-transaction-v1');
 for(const file of groups.MMV_TOPLEVEL_FILES)assert.ok(legacy.includes(' ~/.openclaw/'+file));
 const out=run('phone-package-transaction-v2');
 assert.doesNotMatch(out,/openclaw|commander\//i);
 for(const file of ['cmdr-stream.txt','cmdr-escort.txt'])assert.ok(!out.includes(file));
 assert.doesNotMatch(out,/leadgen-sops/);
 assert.ok(out.includes('~/.local/share/zenithjoy/leadgen-scripts/deployment-publish-release.mjs deploy-stdin'));
 assert.equal(JSON.parse(out.trim().split('\n').at(-1)).protocol,'phone-package-transaction-v2');
 for(const bad of ['unknown','','phone-package-transaction-v2 '])
  assert.throws(()=>run(bad),error=>!error.stdout&&/未知部署协议/.test(error.stderr));
});

test('每日对账的告警入口始终由两版正式写集覆盖，重新安装不再指回旧目录',()=>{
 const file=join(service,'launchd/com.zenithjoy.leadgen-drift-check.plist');
 const data=JSON.parse(execFileSync('python3',['-c','import json,sys,plistlib;print(json.dumps(plistlib.load(open(sys.argv[1],"rb"))))',file],{encoding:'utf8'}));
 assert.deepEqual(data.StartCalendarInterval,{Hour:18,Minute:30});
 assert.equal(data.RunAtLoad,false);
 const path='bin-harvest/notify-bark.js';
 assert.equal(data.EnvironmentVariables.DRIFT_NOTIFY_JS,data.EnvironmentVariables.HOME+'/'+path);
 for(const version of [1,2]){
  const set=buildWriteSet({...base,protocol:'phone-package-transaction-v'+version});
  assert.equal(set.mmv.filter(e=>e.path===path&&e.after.kind==='file').length,1);
 }
});

test('工具分发和执行只认固定提交的协议，新版不复制也不能调用旧授权脚本',async t=>{
 const {deploymentTransport,TOOLS}=await import('../deployment-transport.mjs');
 const {mkdirSync,chmodSync,existsSync}=await import('node:fs');
 const root=mkdtempSync(join(tmpdir(),'phone-tool-layout-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const dir=join(root,prefix),bin=join(root,'bin'),received=join(root,'received');
 mkdirSync(dir,{recursive:true});mkdirSync(bin);
 writeFileSync(join(bin,'ssh'),'#!/bin/sh\ncat > "$FIXTURE_RECEIVED"\necho "{}"\n');chmodSync(join(bin,'ssh'),0o700);
 const git=(...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8'}).trim();
 git('init','-q');
 for(const file of TOOLS)if(file!=='deployment-effects.py')writeFileSync(join(dir,file),'# fixture');
 const protocol=join(dir,'deployment-protocol.json');
 writeFileSync(protocol,'{"protocol":"phone-package-transaction-v2"}');
 git('add','-A');
 const revision=git('-c','user.email=test@example.invalid','-c','user.name=Fixture','commit-tree',git('write-tree'),'-m','fixture');
 const env={...process.env,FIXTURE_RECEIVED:received,PATH:bin+':'+process.env.PATH};
 const moduleURL=new URL('../deployment-transport.mjs',import.meta.url).href;
 execFileSync(process.execPath,['--input-type=module','-e',`import {stageTools} from ${JSON.stringify(moduleURL)};stageTools(process.argv[1],process.argv[2])`,root,revision],{env});
 assert.ok(existsSync(received));
 const {files}=JSON.parse(readFileSync(received));
 assert.deepEqual(Object.keys(files).sort(),TOOLS.filter(f=>f!=='deployment-effects.py').sort());
 execFileSync(process.execPath,['--input-type=module','-e',`import assert from 'node:assert/strict';
  import {deploymentTransport} from ${JSON.stringify(moduleURL)};
  const transport=deploymentTransport(process.argv[2],process.argv[1]);
  assert.throws(()=>transport.call('mmv','deployment-effects.py','prepare','tx',{}),/invalid deployment transport target/);`,root,revision],{env});
 writeFileSync(protocol,'{"protocol":"phone-package-transaction-v1"}');
 assert.throws(()=>deploymentTransport(revision,root),/漂移/);
 execFileSync(process.execPath,['--input-type=module','-e',`import assert from 'node:assert/strict';
  import {stageTools} from ${JSON.stringify(moduleURL)};
  assert.throws(()=>stageTools(process.argv[1],process.argv[2]),/漂移/);`,root,revision],{env});
});

test('新版恢复严格绑定固定协议、主机、正式前版和完整写集，拒绝历史授权字段',async()=>{
 const {verifyRecoveryJournal}=await import('../deployment-backend.mjs');
 const protocol='phone-package-transaction-v2',tx='phone-v2',previous='a'.repeat(40),repo='perfectuser21/zenithjoy-workspace';
 const plan=(source_commit,key)=>({protocol,source_repo:repo,source_commit,environment:'production',
  release_ids:{mmv:key+'-mmv','xian-m4':key+'-m4'},releases:{mmv:{payload:{components:[]}},'xian-m4':{payload:{components:[]}}}});
 const old=plan(previous,'prior'),current=plan(sha,'new');
 const manifest=source_commit=>({source_commit,source_repo:repo,files:[{deployed_path:'a.js'}]});
 const d={protocol,schema_version:2,transaction:tx,source_commit:sha,plan:current,previous_plan:old,
  xianManifest:manifest(sha),mmvManifest:manifest(sha),entries:buildWriteSet({...base,protocol}),previous:{}};
 for(const target of ['mmv','xian-m4'])d.previous[target]={manifest:{...manifest(previous),protocol,target,environment:'production',release_id:old.release_ids[target],observation_id:'obs-'+target}};
 const verify=value=>verifyRecoveryDescriptor(value,sha,tx,protocol);
 assert.throws(()=>verify(d),/独立依赖/,'部署声明了锁，恢复时不能缺依赖清单');
 // 单独验证不含数据库组件的事务，完整三份驱动在 preflight-pg-dependencies 中用真实包覆盖。
 const standalone=Object.fromEntries(Object.entries(groups).map(([name,files])=>[name,files.filter(f=>!f.startsWith('preflight-pg-'))]));
 d.entries=buildWriteSet({...base,groups:standalone,protocol});
 assert.equal(verify(d),d);
 assert.throws(()=>verifyRecoveryDescriptor(d,sha,tx));
 for(const change of [
  v=>delete v.protocol,v=>delete v.previous_plan.protocol,v=>v.schema_version=1,
  v=>v.previous.mmv.manifest.target='xian-m4',v=>v.previous.mmv.manifest.observation_id='',
  v=>v.previous.mmv.manifest.source_commit=sha,v=>v.previous_plan.release_ids.mmv='other',
  v=>v.plan.commander_releases={},v=>v.previous.mmv.commander_manifest={},v=>v.commanderFiles={},v=>v.skills=[],
  v=>v.mmvManifest.source_commit=previous,v=>v.xianManifest.source_repo='other',
  v=>v.entries.mmv[0].path='bin-harvest/official-agent-control.mjs',
  v=>v.xianManifest.files.push({deployed_path:'vendor/official-gateway-client.mjs'}),
  v=>v.entries.mmv[0].path='.openclaw/commander/job',v=>v.entries.mmv.pop()&&v.entries.mmv.push(v.entries.mmv[0]),
  v=>v.entries.mmv=v.entries.mmv.filter(e=>!e.path.endsWith('deployment-manifest.json'))
 ]){
  const altered=structuredClone(d);change(altered);assert.throws(()=>verify(altered),change.toString());
 }
 const journal={transaction:tx,identity:{protocol,target:'mmv',source_commit:sha,previous_source_commit:previous,
  release_id:current.release_ids.mmv,previous_release_id:old.release_ids.mmv},entries:structuredClone(d.entries.mmv)};
 assert.equal(verifyRecoveryJournal(d,'mmv',journal),journal);
 const ack=journal.entries.find(e=>e.path==='bin-harvest/deployment-manifest.json');
 ack.after={kind:'file',mode:0o600,sha256:'f'.repeat(64)};
 assert.equal(verifyRecoveryJournal(d,'mmv',journal),journal);
 journal.entries.find(e=>e.path.endsWith('/notify-bark.js')).after.sha256='0'.repeat(64);
 assert.throws(()=>verifyRecoveryJournal(d,'mmv',journal),/journal/);
});

test('新版部署、核对和回退均不执行旧授权命令，混入旧记录直接阻断',async()=>{
 const {packageEffects}=await import('../deployment-backend.mjs');
 const calls=[],invoke=(...args)=>calls.push(args);
 const run=(version,host,exists)=>packageEffects('phone-package-transaction-v'+version,host,invoke,()=>exists);
 for(const action of ['prepare','verify-installed','restore','verify-restored']){
  run(2,'mmv',false)(action);
  assert.throws(()=>run(2,'mmv',true)(action),/旧授权/);
 }
 assert.deepEqual(calls,[]);
 for(const action of ['verify-installed','restore','verify-restored']){
  run(2,'xian-m4',true)(action);run(1,'mmv',true)(action);
  assert.deepEqual(calls.splice(0),[['xian-m4','service',action],['mmv','effects',action]]);
 }
 assert.throws(()=>run(3,'mmv',false),/协议/);
 assert.throws(()=>run(2,'other',false),/主机/);
});

test('磁盘守卫只监控两块盘，网关退出或退役标记丢失均不调用容器命令',t=>{
 const dir=mkdtempSync(join(tmpdir(),'disk-monitor-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const source=readFileSync(join(service,'disk-gateway-guard.sh'),'utf8');
 assert.throws(()=>readFileSync(join(service,'cmdr-escort.txt')),{code:'ENOENT'});
 for(const name of ['COMMANDER.md','escort-claude-escalation.sh'])
  assert.match(readFileSync(join(service,name),'utf8'),/已退役的 OpenClaw 网关禁止拉起/,name);
 const script=source.replace('LOG=/var/log/disk-gateway-guard.log','LOG=$PWD/monitor.log')
  .replace('STATE=/tmp/dgg-alert-state','STATE=$PWD/state');
 const isolated=[
  'source(){ :; }',
  'docker(){ echo docker >> calls; echo exited; }',
  'sleep(){ :; }',
  'curl(){ echo notify >> calls; }',
  'date(){ echo 1700000000; }',
  'df(){ echo "$1" >> calls; case "$1" in /) echo "$ROOT_USE%";; /mnt/openclaw_data) echo "$DATA_USE%";; -h) echo "disk total used free";; esac; }'
 ].join('\n');
 const run=(root,data)=>execFileSync('bash',['--noprofile','--norc','-c',isolated+'\n'+script],{
  cwd:dir,env:{PATH:'/usr/bin:/bin',ROOT_USE:String(root),DATA_USE:String(data),BARK_TOKEN:'fixture'},timeout:3000});
 run(84,84);
 const calls=()=>readFileSync(join(dir,'calls'),'utf8').trim().split('\n').sort();
 assert.deepEqual(calls(),['/','/mnt/openclaw_data']);
 run(85,85);run(99,99);
 assert.equal(calls().filter(x=>x==='notify').length,2);
 const log=readFileSync(join(dir,'monitor.log'),'utf8');
 assert.match(log,/ALERT\[rootdisk\]/);assert.match(log,/ALERT\[datadisk\]/);
 assert.doesNotMatch(source,/\bdocker\b|openclaw-gateway|gwcnt|dgg-startedat/);
});

test('新版正式安装、远端请求和本机校验一致排除旧网关，旧版保持原依赖',async()=>{
 const {RPC_FILES,rpcSource}=await import('../leadgen-client.mjs');
 const {verifyRpcSource,handleRpc}=await import('../leadgen-rpc.mjs');
 const {createHash}=await import('node:crypto');
 const {retiredGatewayFiles}=await import('../deployment-protocol.mjs');
 const protocol='phone-package-transaction-v2';
 const removed=[
 "commander/AGENTS.md",
 "leadgen-skill-agent.mjs",
 "official-gateway-dependencies.mjs",
 "official-gateway-runtime.json",
 "official-gateway-runtime.mjs",
 "vendor/official-gateway-client.LICENSE.txt",
 "vendor/official-gateway-client.mjs",
 "vendor/official-gateway-sdk.json",
 "official-agent-control.mjs",
 "official-child-host.mjs",
 "official-commander-sdk.mjs",
 "official-model-turn.mjs",
 "official-owner-read-connection.mjs",
 "runner-official-commander.mjs"
];
 removed.push(...["single-video-recovery.js","single-video-recovery-authority.js","single-video-recovery-0353.js","single-video-recovery-0353-authority.js"]);
 removed.push('official-skill-owner.mjs','legacy-commander-cli.mjs','commander-owner-reconcile.mjs');
 const set=buildWriteSet({...base,protocol});
 const alreadyRetired=new Set(['official-gateway-dependencies.mjs', 'vendor/official-gateway-client.LICENSE.txt', 'vendor/official-gateway-client.mjs', 'vendor/official-gateway-sdk.json', 'legacy-commander-cli.mjs']);
 for(const name of removed){
  assert.equal(RPC_FILES.includes(name),!alreadyRetired.has(name),name);
  assert.ok(retiredGatewayFiles.includes(name),name);
  for(const [host,entries] of Object.entries(set))
   assert.ok(!entries.some(e=>e.path.endsWith('/'+name)),host+'/'+name);
 }
 const bytes=Buffer.from('frozen');
 const sha256=createHash('sha256').update(bytes).digest('hex');
 const helpers=['commander/wf-agent-handoff.py','commander/wf-agent-lib.py'];
 const sample=n=>helpers.includes(n)?readFileSync(join(service,n)):bytes;
 const frozen={deployment:{source_commit:sha,protocol},files:Object.fromEntries(RPC_FILES.filter(n=>!removed.includes(n)).map(n=>['runtime/'+n,createHash('sha256').update(sample(n)).digest('hex')]))};
 const source=rpcSource(frozen);
 assert.deepEqual(source.files.map(f=>f.path),RPC_FILES.filter(n=>!removed.includes(n)));
 const options={read:p=>p.endsWith('/deployment-manifest.json')?JSON.stringify(frozen.deployment):sample(helpers.find(n=>p.endsWith('/'+n)))};
 verifyRpcSource(source,options);
 assert.throws(()=>rpcSource({...frozen,deployment:{source_commit:sha}}),/缺远端依赖/);
 assert.throws(()=>rpcSource({...frozen,deployment:{source_commit:sha,protocol:'v3'}}),/protocol/);
 for(const path of removed)assert.throws(()=>verifyRpcSource({...source,files:[...source.files,{path,sha256}]},options),/RETIRED/);
 assert.throws(()=>verifyRpcSource({...source,files:source.files.filter(f=>f.path!=='step-judge.mjs')},options),/DEPENDENCY_MISSING/);
 for(const op of ['recover_single_video','recover_single_video_readback','recover_single_video_0353','recover_single_video_0353_readback'])
  await assert.rejects(handleRpc({kind:'queue',request:{op},source},{verify:s=>verifyRpcSource(s,options)}),/RPC_GATEWAY_RETIRED/);
 for(const kind of ['commander','commander_readback','activity_skill','activity_skill_authority','activity_skill_stop'])
  await assert.rejects(handleRpc({kind,source},{verify:s=>verifyRpcSource(s,options)}),/RPC_GATEWAY_RETIRED/);
});

test('新版实际 Bash 清单与事务一致，双机在无网关依赖的目录加载工作流和 RPC',async t=>{
 const {copyLegacyHostFixture}=await import('./fixtures/legacy-host-source.mjs');
 const {mkdirSync,symlinkSync}=await import('node:fs');
 const {dirname}=await import('node:path');
 const dir=mkdtempSync(join(tmpdir(),'retired-package-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const protocol='phone-package-transaction-v2';
 const deploy=readFileSync(join(service,'deploy.sh'),'utf8');
 writeFileSync(join(dir,'deployment-protocol.json'),JSON.stringify({protocol}));
 writeFileSync(join(dir,'deployment-protocol.mjs'),readFileSync(join(service,'deployment-protocol.mjs')));
 const script='set -eu\nsource "$1/deployment-functions.sh"\n'+deploy.slice(deploy.indexOf('V2_RETIRED_FILES=('),deploy.indexOf('RELEASE_EVIDENCE_FILES=('))+
  '\nprintf "mmv %s\n" "${MMV_RUNTIME_FILES[@]}";printf "xian-m4 %s\n" "${DEVICE_NODE_FILES[@]}" "${DEVICE_RPC_PROBE_FILES[@]}" "${DEVICE_PLAN_FILES[@]}" "${DEVICE_SH_FILES[@]}" "${DEVICE_CTL_FILES[@]}";printf "rpc %s\n" "${RPC_FILES[@]}"';
 const rows=execFileSync('/bin/bash',['-c',script,'test',service],{cwd:dir,encoding:'utf8',env:{PATH:process.env.PATH,manifest_protocol:'phone-package-transaction-v1'}}).trim().split('\n');
 const set=buildWriteSet({...base,protocol});
 const {retiredGatewayFiles}=await import('../deployment-protocol.mjs');
 for(const host of ['mmv','xian-m4','rpc']){
  const names=rows.filter(line=>line.startsWith(host+' ')).map(line=>line.split(' ')[1]);
  assert.equal(new Set(names).size,names.length,host);
  const runtime=join(dir,host);
  for(const name of names){
   assert.ok(!retiredGatewayFiles.includes(name),name);
   if(host!=='rpc')assert.ok(set[host].some(e=>e.path==='bin-harvest/'+name),host+':'+name);
   const target=join(runtime,name);mkdirSync(dirname(target),{recursive:true});copyLegacyHostFixture(name,target);
  }
  assert.doesNotMatch(readFileSync(join(runtime,'activity-commander.mjs'),'utf8'),/execute\(['"]openclaw/);
  assert.ok(!names.includes('commander-owner-reconcile.mjs'));
  for(const path of ["single-video-recovery.js","single-video-recovery-authority.js","single-video-recovery-0353.js","single-video-recovery-0353-authority.js","qualification-maintenance-commander.mjs"])assert.ok(!names.includes(path),host+':'+path);
  for(const name of names.filter(n=>/\.[cm]?js$/.test(n)))
   assert.doesNotMatch(readFileSync(join(runtime,name),'utf8'),/\b(?:execute|execInput|execFileSync|execFile|spawn|run)\(\s*['"]openclaw['"]/,host+':'+name);
  symlinkSync(join(repo,'node_modules'),join(runtime,'node_modules'),'dir');
  const entries=['leadgen-client.mjs','leadgen-rpc.mjs',...(host==='rpc'?[]:['leadgen-workflow.mjs'])];
  execFileSync(process.execPath,['--input-type=module','-e','for(const f of '+JSON.stringify(entries)+')await import("./"+f)'],{cwd:runtime,env:{PATH:process.env.PATH,HOME:dir},stdio:'pipe'});
  const probe=`
   import assert from 'node:assert/strict';
   import {openClawCommander,reconcileWorkflowCommanderTurn,reserveWorkflowCommanderTurn} from './activity-commander.mjs';
   let calls=0;
   const unexpected=()=>{calls++;throw Error('unexpected')};
   await assert.rejects(async()=>openClawCommander({execute:unexpected,reserveOwner:unexpected})({}),/COMMANDER_GATEWAY_RETIRED/);
   await assert.rejects(reconcileWorkflowCommanderTurn({}, {readOfficial:unexpected}),/COMMANDER_GATEWAY_RETIRED/);
   await assert.rejects(reserveWorkflowCommanderTurn({},{acquireLock:unexpected}),e=>e.code==='ERR_MODULE_NOT_FOUND'&&e.url.endsWith('/official-skill-owner.mjs'));
   assert.equal(calls,0);`;
  execFileSync(process.execPath,['--input-type=module','-e',probe],{cwd:runtime,env:{PATH:process.env.PATH,HOME:dir},stdio:'pipe'});
 }
});
