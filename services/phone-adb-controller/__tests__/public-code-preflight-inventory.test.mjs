import test from 'node:test';
import assert from 'node:assert/strict';
import {cpSync,mkdtempSync,readFileSync,readdirSync,realpathSync,rmSync,writeFileSync,mkdirSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,relative} from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {selectPreflightNativeSource} from '../native-phone-command-source.mjs';

test('account preflight selects a bounded native source even when the frozen runtime exceeds the protocol cap',t=>{
 const directory=realpathSync(mkdtempSync(join(tmpdir(),'preflight-inventory-'))),root=join(directory,'runtime');
 t.after(()=>rmSync(directory,{recursive:true,force:true}));
 const fixture=readFileSync(new URL('./fixtures/public-code-preflight-native.mjs',import.meta.url),'utf8');
 const copy=fixture.match(/ const sourceRoot=new URL\('\.\.\/\.\.\/',import.meta.url\),[\s\S]*?\n cpSync\([^\n]+\);/)[0];
 // Execute the actual fixture copy/filter, then its actual synthetic ROM review
 // addition. No phone, runtime import, provider or network is involved.
 const executable=copy.replace("new URL('../../',import.meta.url)",'sourceUrl');
 new Function('cpSync','relative','sourceUrl','root',executable)(cpSync,relative,new URL('../',import.meta.url),root);
 const review=fixture.match(/ const reviewPath='[^']+';writeFileSync\([^\n]+\);/)[0];
 new Function('writeFileSync','join','root',review)(writeFileSync,join,root);
 const files=[];function walk(base,prefix=''){for(const e of readdirSync(base,{withFileTypes:true})){const path=prefix+e.name;e.isDirectory()?walk(join(base,e.name),path+'/'):files.push(path);}}walk(root);
 assert.ok(files.includes('config/native-phone-reviews/fixture-public-code.md'));
 assert.ok(files.includes('comment-compose-rows.py'),'queued recipient import requires the shared parser');
 assert.ok(files.includes('leadgen-score-context.js'),'cleanup imports the queue and its real score-context dependency');
 for(const name of ['activity-103-tool-host.py','activity-103-checker-repair.mjs','standalone-scoring-tools.mjs','standalone-collection-tools.mjs','standalone-comment-observer.mjs','workflow-101-manifest-budget.mjs','activity-host-pg.mjs','activity-host-tools.py','activity-host-104.mjs','activity-104-context.mjs','activity-104-runtime.mjs','activity-104-transport.py','activity-104-state.mjs','activity-104-state-wiring.mjs','recording-progress.py','activity-native-facts.mjs','activity-native-identity.py','activity-tool-result.py'])assert.equal(files.includes(name),false,'account preflight must not freeze unused workflow assembly sources');
 const tracked=new Set(execFileSync('git',['ls-files','--','services/phone-adb-controller'],{cwd:fileURLToPath(new URL('../../../',import.meta.url)),encoding:'utf8'}).trim().split('\n').map(p=>p.replace(/^services\/phone-adb-controller\//,'')));
 assert.equal(files.includes('leadgen-authorization-intent.mjs'),false,'account preflight has no foundation authorization intent import');
 assert.equal(files.includes('activity-upstream-source.mjs'),false,'account preflight has no producer metrics readback import');
 assert.equal(files.some(name=>name.startsWith('leadgen-foundation/')),false,'account preflight does not import the offline foundation assembler or its source archives');
 assert.equal(files.some(name=>name.startsWith('commander/skills/')),false,'public Code does not execute Commander Agent skills');
 const sha256=value=>createHash('sha256').update(value).digest('hex');
 const policyPath='config/native-phone-command-sources.json';
 const row=JSON.parse(readFileSync(join(root,policyPath))).device_sources[0];
 const scope={runtimeRoot:root,profile:row.profile,serial:row.serial};
 const source={commit:'a'.repeat(40),files:files.map(path=>({path,sha256:sha256(readFileSync(join(root,path)))}))};
 for(let i=0;source.files.length<=512;i++)source.files.push({path:'other-runtime-'+i,sha256:sha256(String(i))});
 const selected=selectPreflightNativeSource({...scope,source});
 assert.deepEqual(new Set(selected.files.map(file=>file.path)),new Set([
  'native-phone-adb-read.mjs','native-phone-command-source.mjs','runtime-definition.mjs','adb-shell-v2.mjs',
  'adb-shell-v2-protocol.mjs',policyPath,row.review.path,row.pillow.path,
 ]));
 assert.ok(selected.files.every(file=>tracked.has(file.path)));
 const missing={...source,files:source.files.filter(file=>file.path!==row.pillow.path)};
 assert.throws(()=>selectPreflightNativeSource({...scope,source:missing}),/NATIVE_PHONE_COMMAND_SOURCE/);
 const changed={...source,files:source.files.map(file=>file.path===policyPath?{...file,sha256:sha256('different policy')}:file)};
 assert.throws(()=>selectPreflightNativeSource({...scope,source:changed}),/NATIVE_PHONE_COMMAND_SOURCE/);
});

test('actual fixture excludes only the generated commander mutex while retaining neighbouring source and locks',t=>{
 const directory=mkdtempSync(join(tmpdir(),'preflight-mutex-')),root=join(directory,'runtime'),source=join(directory,'source');t.after(()=>rmSync(directory,{recursive:true,force:true}));mkdirSync(join(source,'commander'),{recursive:true});
 for(const name of ['.admission.lock','.other.lock','wf-v2-io.py'])writeFileSync(join(source,'commander',name),'fixture');
 const fixture=readFileSync(new URL('./fixtures/public-code-preflight-native.mjs',import.meta.url),'utf8'),copy=fixture.match(/ const sourceRoot=new URL\('\.\.\/\.\.\/',import.meta.url\),[\s\S]*?\n cpSync\([^\n]+\);/)[0],executable=copy.replace("new URL('../../',import.meta.url)",'sourceUrl');
 new Function('cpSync','relative','sourceUrl','root',executable)(cpSync,relative,pathToFileURL(source+'/'),root);
 assert.equal(existsSync(join(root,'commander/.admission.lock')),false);for(const name of ['.other.lock','wf-v2-io.py'])assert.equal(readFileSync(join(root,'commander',name),'utf8'),'fixture');
});

// 离线103专用组装器与checker修复器不得重新进入仓库。
test('retired 103 checker assembler and repair stay absent',()=>{
 for(const name of ['activity-103-tool-host.py','activity-103-checker-repair.mjs'])
  assert.equal(existsSync(new URL('../'+name,import.meta.url)),false,name+' must stay absent');
});
