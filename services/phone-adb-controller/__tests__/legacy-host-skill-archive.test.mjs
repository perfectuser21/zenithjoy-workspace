import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {join,dirname,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {deploymentManifest} from '../deployment-manifest.mjs';
import {legacyHostSource,stageLegacyHostSkills} from '../deployment-legacy-host-skills.mjs';
import {readDeploymentSource} from '../deployment-fixed-source.mjs';
import {parseDeployArrays} from '../deployment-write-set.mjs';

const prefix='services/phone-adb-controller/', tool=resolve(import.meta.dirname,'..');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
test('旧宿主清单、事务读源、M4 载荷与 MMV 传输采用同一历史来源，当前原生源独立',t=>{
  const root=mkdtempSync(join(tmpdir(),'legacy-skill-source-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const repo=join(root,'repo'),stage=join(root,'stage'),base=join(repo,prefix);
  mkdirSync(repo);mkdirSync(stage,{mode:0o700});
  const git=(...args)=>execFileSync('git',['-C',repo,'-c','user.name=fixture','-c','user.email=fixture@localhost','-c','core.hooksPath=/dev/null',...args],{encoding:'utf8'}).trim();
  git('init','-q');
  const rel='skills/douyin-leadgen-activity-104-send-dm/SKILL.md',path=prefix+rel;
  mkdirSync(dirname(join(base,rel)),{recursive:true});
  const old='旧归档调用 dm_commit_once',fresh='现场读控件树，必要时看截图';
  writeFileSync(join(base,rel),old);
  writeFileSync(join(base,'live.js'),'old');
  git('add','.');git('commit','-qm','old');
  const revision=git('rev-parse','HEAD');
  writeFileSync(join(base,rel),fresh);
  writeFileSync(join(base,'live.js'),'current');
  writeFileSync(join(base,'legacy-host-skill-archive.json'),JSON.stringify({revision,paths:[path]}));
  git('add','.');git('commit','-qm','current');
  const head=git('rev-parse','HEAD');
  const reader=legacyHostSource(repo,head);
  assert.equal(reader.read(path).toString(),old);
  assert.equal(readDeploymentSource(repo,head,path).toString(),fresh);
  assert.equal(reader.read(prefix+'live.js').toString(),'current');
  const manifest=deploymentManifest(repo,[rel,'live.js'],{commit:head});
  assert.equal(manifest.files[0].content_sha256,sha(old));
  assert.equal(manifest.files[1].content_sha256,sha('current'));
  stageLegacyHostSkills(repo,head,stage,[manifest,manifest]);
  assert.equal(readFileSync(join(stage,rel),'utf8'),old);
  const archive=join(root,'m4.tar');
  execFileSync('python3',[join(tool,'deployment-m4-payload.py'),'pack',base,archive,'--overlay',stage,'--node',rel,'live.js']);
  const plan=JSON.parse(execFileSync('tar',['-xOf',archive,'plan.json']));
  assert.deepEqual(plan.map(x=>x.sha256),manifest.files.map(x=>x.content_sha256));
  const captured=join(root,'sent');
  execFileSync('bash',['-c',`source "$1"; D="$2"; LEGACY_HOST_PAYLOAD="$3"; scp(){ cat "$3" > "$CAPTURE"; }; ssh(){ :; }; push_atomic "$D/$4" mmv sample out`,
    'test',join(tool,'deployment-functions.sh'),base,stage,rel],{env:{...process.env,CAPTURE:captured}});
  assert.equal(readFileSync(captured,'utf8'),old);
  assert.equal(readFileSync(join(base,rel),'utf8'),fresh);
  const tampered=structuredClone(manifest);tampered.files[0].content_sha256=sha(fresh);
  assert.throws(()=>stageLegacyHostSkills(repo,head,stage,[tampered]),/LEGACY_HOST_SKILL_SOURCE/);
});
test('归档只涵盖旧宿主实际交付的获客 Skill 及引用，涵盖全部 12 个 Activity',()=>{
  const pin=JSON.parse(readFileSync(join(tool,'legacy-host-skill-archive.json')));
  const deploy=parseDeployArrays(readFileSync(join(tool,'deploy.sh'),'utf8'));
  const files=[...new Set(Object.values(deploy).flat().filter(x=>x.startsWith('skills/douyin-leadgen-')).map(x=>prefix+x))].sort();
  assert.deepEqual(pin.paths,files);
  assert.equal(files.filter(p=>p.includes('/douyin-leadgen-activity-')&&p.endsWith('/SKILL.md')).length,12);
});

test('两台宿主发布采集器时一并交付旧归档读取模块及其固定源依赖',()=>{
  const deploy=parseDeployArrays(readFileSync(join(tool,'deploy.sh'),'utf8'));
  for(const group of ['MMV_JS_FILES','DEVICE_NODE_FILES']){
    for(const name of ['deployment-manifest.mjs','deployment-legacy-host-skills.mjs','deployment-fixed-source.mjs','runtime-definition.mjs']){
      assert.ok(deploy[group].includes(name),group+' 缺少 '+name);
    }
  }
});
