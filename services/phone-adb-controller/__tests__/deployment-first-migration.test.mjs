import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,realpathSync,readFileSync,writeFileSync,mkdirSync,rmSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {gunzipSync} from 'node:zlib';
import {createHash,randomUUID} from 'node:crypto';
import {buildWriteSet,parseDeployArrays} from '../deployment-write-set.mjs';
import {deploymentManifest,collectDeployment} from '../deployment-manifest.mjs';
import {frozenHelpers,restorationPlan,fixedPackageProtocol,V1,V2,mmvScriptRoot} from '../deployment-protocol.mjs';

const service=fileURLToPath(new URL('../',import.meta.url));
const prefix='services/phone-adb-controller/';
const hosts=['mmv','xian-m4'];
const hash=data=>createHash('sha256').update(data).digest('hex');
const skill='.agents/skills/multi-platform-publish/SKILL.md';
const handoff='commander/wf-agent-handoff.py';
// fa68c61c8a90b2414b0f4d74f7223d4dc742a5f7 的 Git 原件，只当快照字节，不加载执行。
const priorPin='8ccefc60249230640e43c206c45de972c345a300a6a5e9b763a91e5cf45f7955';
const names=['wf-run.sh','commander/AGENTS.md',...Object.keys(frozenHelpers),
 'log-stream-push.sh','leadgen-client.mjs','deployment-protocol.mjs'];
const read=name=>readFileSync(join(service,name));
const put=(path,bytes)=>{mkdirSync(dirname(path),{recursive:true});writeFileSync(path,bytes);};

// 两个本地 Git 夹具版本，只取跨协议涉及的文件。隔离目录不接收外部发布回执。
function fixture(top){
 const source=join(top,'source');
 mkdirSync(source);
 const git=(...args)=>execFileSync('git',['-C',source,'-c','core.hooksPath=/dev/null',
  '-c','user.name=fixture','-c','user.email=fixture@example.invalid',...args],
 {encoding:'utf8',env:{PATH:process.env.PATH,HOME:top,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null'}}).trim();
 git('init','-q','-b','cp-migration-fixture');
 const groups=parseDeployArrays(read('deploy.sh').toString());
 for(const key of Object.keys(groups))if(!['DEVICE_CTL_DIRS','MMV_BIN_FILES'].includes(key))
  groups[key]=groups[key].filter(name=>names.includes(name));
 const files=new Set([...names,...groups.MMV_BIN_FILES,'commander/wf-v2.py']);
 for(const name of files)put(join(source,prefix,name),read(name));
 put(join(source,skill),read('../../'+skill));
 const priorBytes=gunzipSync(read('__tests__/fixtures/wf-agent-handoff-fa68c61c.py.gz'));
 assert.equal(hash(priorBytes),priorPin);
 assert.notEqual(priorPin,frozenHelpers[handoff]);
 put(join(top,'previous-handoff'),priorBytes);
 const homes=Object.fromEntries(hosts.map(h=>[h,join(top,h)]));
 function freeze(protocol){
  put(join(source,prefix,handoff),protocol===V1?priorBytes:read(handoff));
  put(join(source,prefix,'deployment-protocol.json'),JSON.stringify({protocol}));
  git('add','--','.');
  const sha=git('commit-tree',git('write-tree'),'-m','isolated '+protocol);
  const commander={protocol:'commander-v2',files:{'wf-v2.py':hash(read('commander/wf-v2.py'))}};
  const writes=buildWriteSet({groups,sha,homes,protocol,read:path=>readFileSync(join(source,path)),
   mode:()=>0o644,commanderFiles:Object.keys(commander.files),commanderManifest:Buffer.from(JSON.stringify(commander))});
  const runtime=names.filter(name=>writes.mmv.some(row=>row.path==='bin-harvest/'+name));
  const manifest=deploymentManifest(source,runtime,{commit:sha});
  assert.equal(manifest.files.find(f=>f.deployed_path===handoff).content_sha256,
   protocol===V1?priorPin:frozenHelpers[handoff]);
  for(const host of hosts){
   const paths=writes[host].map(row=>row.path);
   for(const name of runtime)assert.ok(paths.includes('bin-harvest/'+name),host+' '+name);
   if(protocol===V2)assert.ok(paths.every(p=>!p.includes('.openclaw')));
  }
  for(const name of Object.keys(frozenHelpers))assert.ok(runtime.includes(name));
  assert.equal(runtime.includes('wf-run.sh'),protocol===V1);
  assert.equal(runtime.includes('commander/AGENTS.md'),protocol===V1);
  const manifests={},releases={};
  for(const target of hosts){
   const id=randomUUID();
   manifests[target]={...manifest,target,environment:'production',release_id:id,...(protocol===V2?{protocol}:{})};
   releases[target]={target,environment:'production',id,payload:{workflows:[],
    components:[{kind:'repo',repo:manifest.source_repo,revision:sha}]}};
  }
  return {sha,manifests,releases,writes,commander};
 }
 return {homes,source,old:freeze(V1),next:freeze(V2)};
}

test('隔离双机首次迁移：旧安装真字节、混版拒绝、逐阶段中断和双机回退',t=>{
 assert.equal(fixedPackageProtocol(read('deployment-protocol.json')),V1);
 const top=realpathSync(mkdtempSync(join('/tmp','first-migration-')));
 t.after(()=>rmSync(top,{recursive:true,force:true}));
 const f=fixture(top);
 const run=action=>JSON.parse(execFileSync('python3',['-I','-B',join(service,'__tests__/fixtures/first-migration.py'),action],
  {cwd:top,env:{HOME:top,PATH:process.env.PATH},input:JSON.stringify(f),encoding:'utf8',timeout:60000}));
 const prior=run('seed');
 const plan=restorationPlan(f.old.releases,prior);
 assert.equal(plan.source_commit,f.old.sha);
 assert.ok(plan.commander_releases);
 const mixed={...prior,'xian-m4':f.next.manifests['xian-m4']};
 assert.throws(()=>restorationPlan(f.old.releases,mixed),/previous protocol mismatch/);
 const drift=structuredClone(f.old.releases);
 drift.mmv.payload.components[0].revision=f.next.sha;
 assert.throws(()=>restorationPlan(drift,prior),/previous source/);
 function verify(edition){
  for(const target of hosts){
   const roots=target==='mmv'?['bin-harvest',mmvScriptRoot(edition)]:['bin-harvest'];
   for(const root of roots){
    const path=join(f.homes[target],root);
    const m=JSON.parse(readFileSync(join(path,'deployment-manifest.json')));
    assert.deepEqual(m,(edition===V1?f.old:f.next).manifests[target]);
    assert.deepEqual(collectDeployment(path,m).files,m.files);
   }
  }
 }
 verify(V1);
 const observed=run('exercise');
 assert.deepEqual(observed.stops,['mmv:sealed','xian-m4:sealed','mmv:prepared','xian-m4:prepared',
  'mmv:files','xian-m4:files','mmv:codex','mmv:manifest','xian-m4:manifest','mmv:committed','xian-m4:committed']);
 assert.deepEqual(observed.manifests,f.next.manifests);
 verify(V2);
 assert.deepEqual(run('rollback'),prior);
 verify(V1);
});
