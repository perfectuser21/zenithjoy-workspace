import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {createHash} from 'node:crypto';
import {deploymentManifest} from '../deployment-manifest.mjs';

test('部署清单从当前固定源码读取 Skill，不从旧归档恢复旧方法',t=>{
 const root=mkdtempSync(join(tmpdir(),'current-skill-source-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const git=(...args)=>execFileSync('git',['-C',root,'-c','core.hooksPath=/dev/null','-c','user.name=fixture','-c','user.email=fixture@example.invalid',...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 const put=(p,s)=>{const target=join(root,p);mkdirSync(dirname(target),{recursive:true});writeFileSync(target,s);};
 const path='services/phone-adb-controller/skills/douyin-leadgen-101/SKILL.md';
 git('init','-q');put(path,'旧方法');git('add','.');git('commit','-qm','old');const old=git('rev-parse','HEAD');
 put(path,'当前方法');put('services/phone-adb-controller/legacy-host-skill-archive.json',JSON.stringify({revision:old,paths:[path]}));
 git('add','.');git('commit','-qm','new');const sha=git('rev-parse','HEAD');
 const manifest=deploymentManifest(root,['skills/douyin-leadgen-101/SKILL.md'],{commit:sha});
 assert.equal(manifest.files[0].content_sha256,createHash('sha256').update('当前方法').digest('hex'));
});

test('设备安装清单不从旧业务 Skill 归档选取方法文件',()=>{
 const source=readFileSync(new URL('../deploy.sh',import.meta.url),'utf8');
 const arrays=source.slice(source.indexOf('MMV_JS_FILES=('),source.indexOf('# 在任何SSH前'));
 const files=execFileSync('/bin/bash',['-c',arrays+'\nprintf "%s\\n" "${MMV_RUNTIME_FILES[@]}" "${DEVICE_RPC_PROBE_FILES[@]}"'],{encoding:'utf8'}).split('\n');
 assert.ok(!files.some(f=>/^skills\/douyin-leadgen-(?:10[1-4]|activity-10[1-4]-)/.test(f)));
 assert.ok(files.includes('adb-existing-route.py'));
});
