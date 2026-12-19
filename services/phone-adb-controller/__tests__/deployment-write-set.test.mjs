import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync,mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {buildWriteSet,parseDeployArrays} from '../deployment-write-set.mjs';
import {readLegacyHostFixture} from './fixtures/legacy-host-source.mjs';
const root=fileURLToPath(new URL('../../..',import.meta.url));
const service=fileURLToPath(new URL('..',import.meta.url));
const groups=parseDeployArrays(readFileSync(service+'/deploy.sh','utf8'));
const prefix='services/phone-adb-controller/';
const readSource=path=>path.startsWith(prefix)?readLegacyHostFixture(path.slice(prefix.length)):readFileSync(root+'/'+path);
const build=()=>buildWriteSet({groups,sha:'b'.repeat(40),homes:{mmv:'/Users/mmv','xian-m4':'/Users/m4'},
 read:readSource,mode:()=>0o644,
 commanderFiles:['wf-v2.py','AGENTS.md','contracts/workflow-report.json','skills/workflow-commander/SKILL.md'],
 commanderManifest:Buffer.from('{"protocol":"commander-v2"}')});

test('frozen deployment write set includes every physical alias and all metadata',()=>{
 const result=build();
 for(const host of ['mmv','xian-m4']){
  assert.ok(result[host].length>150);
  assert.equal(new Set(result[host].map(e=>e.path)).size,result[host].length);
  assert.ok(result[host].some(e=>e.path==='bin-harvest/deployment-manifest.json'));
 }
 for(const path of ['bin-harvest/douyin-phone-adb','.local/bin/douyin-phone-adb','bin-harvest/text-input-focus.py','.local/bin/text-input-focus.py'])
  assert.equal(result['xian-m4'].find(e=>e.path===path)?.after.mode,0o755,path);
 for(const path of ['.openclaw/commander/runtime-manifest.json','.openclaw/commander/wf-v2.py',
 '.local/share/zenithjoy/commander/.agents/skills/workflow-commander/SKILL.md',
 '.local/share/zenithjoy/commander/AGENTS.md','.openclaw/cmdr-stream.txt',
 'bin/escort-claude-escalation.sh','.codex-team1/skills/multi-platform-publish'])
  assert.ok(result.mmv.some(e=>e.path===path),path);
 assert.ok(!result.mmv.some(e=>e.path.startsWith('.openclaw/skills/')||e.path.startsWith('openclaw-root/')));
 assert.ok(!result.mmv.some(e=>e.path.endsWith('/cmdr-escort.txt')));
 assert.equal(result.mmv.find(e=>e.path==='.codex-team1/skills/multi-platform-publish').after.kind,'symlink');
 assert.ok(result.mmv.some(e=>e.path.startsWith('.openclaw/leadgen-scripts/release-evidence/')));
 assert.ok(!result.mmv.some(e=>e.path.includes('credentials')||e.path.includes('node_modules')));
});

test('write set parser refuses missing arrays or executable shell fragments',()=>{
 const text=readFileSync(service+'/deploy.sh','utf8');
 assert.throws(()=>parseDeployArrays(text.replace('MMV_TOPLEVEL_FILES=(', 'OTHER_FILES=(')),/MMV_TOPLEVEL_FILES/);
 assert.throws(()=>parseDeployArrays(text.replace('MMV_TOPLEVEL_FILES=(cmdr-stream.txt','MMV_TOPLEVEL_FILES=($(touch /tmp/untrusted) cmdr-escort.txt')),/literal/);
});

test('write set preserves source modes and never includes directories or traversal',()=>{
 const bad=structuredClone(groups);bad.DEVICE_CTL_FILES.push('../outside');
 assert.throws(()=>buildWriteSet({groups:bad,sha:'b'.repeat(40),homes:{mmv:'/Users/mmv','xian-m4':'/Users/m4'},read:()=>Buffer.from('x'),mode:()=>0o644,commanderFiles:[],commanderManifest:Buffer.from('{}')}),/path/);
});


test('write set matches the actual dynamic MMV union including JS-only runtime files',()=>{
 const result=build();
 const runtime=new Set([...groups.DEVICE_SH_FILES,...groups.DEVICE_NODE_FILES,...groups.DEVICE_PLAN_FILES,
  ...groups.DEVICE_RPC_PROBE_FILES,...groups.DEVICE_CTL_FILES,...groups.MMV_JS_FILES,...groups.MMV_PROBE_FILES]);
 for(const file of runtime)for(const root of ['bin-harvest','.openclaw/leadgen-scripts'])
  assert.ok(result.mmv.some(entry=>entry.path===root+'/'+file),root+'/'+file);
});
test('受限维护公开入口及全部同namespace依赖实际进入双机包，不只存在开发树',()=>{
 const result=build();
 const files=readdirSync(service).filter(p=>/^qualification-maintenance(?:-[a-z-]+)?\.(?:mjs|py)$/.test(p));
 assert.ok(files.includes('qualification-maintenance.mjs'));
 for(const name of files) {
  const actual=readFileSync(service+'/'+name);
  for(const [host,root]of [['xian-m4','bin-harvest'],['mmv','bin-harvest'],['mmv','.openclaw/leadgen-scripts']]) {
   const entry=result[host].find(e=>e.path===root+'/'+name);
   assert.ok(entry,'部署包缺维护依赖 '+host+':'+name);
   assert.equal(entry.after.kind,'file');
   assert.equal(entry.after.sha256,createHash('sha256').update(actual).digest('hex'));
  }
 }
});
test('双机包在无开发树和node_modules的独立目录能冷导入维护runtime全部传递依赖',t=>{
 const dir=mkdtempSync(join(tmpdir(),'maintenance-runtime-package-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 for(const target of ['xian-m4','mmv']) {
  const root=join(dir,target),names=new Set([...groups.DEVICE_SH_FILES,...groups.DEVICE_NODE_FILES,...groups.DEVICE_PLAN_FILES,...groups.DEVICE_RPC_PROBE_FILES,...groups.DEVICE_CTL_FILES,...(target==='mmv'?[...groups.MMV_JS_FILES,...groups.MMV_PROBE_FILES]:[])]);
  for(const name of names){const out=join(root,name);mkdirSync(dirname(out),{recursive:true});writeFileSync(out,readSource('services/phone-adb-controller/'+name));}
  const script=join(root,'cold-import.mjs');writeFileSync(script,"await import('./qualification-maintenance-runtime.mjs');console.log('MAINTENANCE_RUNTIME_COLD_IMPORT_OK');");
  const child=spawnSync(process.execPath,[script],{encoding:'utf8',timeout:15000,cwd:root,env:{PATH:process.env.PATH}});
  assert.equal(child.status,0,target+': '+child.stderr);assert.match(child.stdout,/MAINTENANCE_RUNTIME_COLD_IMPORT_OK/);
 }
});

test('the Bilibili verification body and OCR asset are written only to the exact M4 host',()=>{
 const result=build();
 for(const [path,bytesFrom] of [
  ...groups.M4_BILIBILI_NODE_FILES.map(name=>[name,'services/phone-adb-controller/'+name]),
  ['_components/scripts/phone-account-patrol/ocr.swift','scripts/phone-account-patrol/ocr.swift'],
 ]){
  const found=result['xian-m4'].find(row=>row.path==='bin-harvest/'+path);
  assert.equal(found?.after.sha256,createHash('sha256').update(readFileSync(root+'/'+bytesFrom)).digest('hex'));
  assert.ok(!result.mmv.some(row=>row.path.endsWith('/'+path)),path);
 }
 assert.ok(result.mmv.some(row=>row.path==='bin-harvest/bilibili-verify-release.mjs'));
 const before=readFileSync(service+'/deploy.sh','utf8');
 assert.throws(()=>parseDeployArrays(before.replace(
  'M4_BILIBILI_NODE_FILES=(bilibili-verify-worker.mjs',
  'M4_BILIBILI_NODE_FILES=(unapproved.mjs'
 )),/非法只读B站M4包/);
});
