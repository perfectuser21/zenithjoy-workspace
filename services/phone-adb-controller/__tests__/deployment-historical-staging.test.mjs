import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,realpathSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {createHash} from 'node:crypto';
import {stageTools,TOOLS} from '../deployment-transport.mjs';
import {installHistoricalObjects} from './fixtures/phone-historical-git.mjs';

const sha='252225f13a47ed36e95c248e916373c4c462fffd';

test('真实固定252工具可通过原staging逻辑在双机隔离文件系统安装且拒绝漂移',t=>{
 const root=realpathSync(mkdtempSync(join(tmpdir(),'phone-v1-staging-'))),work=join(root,'source'),bin=join(root,'bin');
 const oldPath=process.env.PATH,oldFixture=process.env.PHONE_STAGE_FIXTURE;
 t.after(()=>{process.env.PATH=oldPath;if(oldFixture===undefined)delete process.env.PHONE_STAGE_FIXTURE;else process.env.PHONE_STAGE_FIXTURE=oldFixture;
  rmSync(root,{recursive:true,force:true});});
 installHistoricalObjects(work);
 // 从历史提交补齐原夹具未收录的协议 blob，保留原提交、树和所有工具字节。
 const protocol=Buffer.from('{"protocol":"phone-package-transaction-v1"}\n');
 assert.equal(execFileSync('git',['-C',work,'hash-object','-w','--stdin'],{input:protocol,encoding:'utf8'}).trim(),
  '20a154cba9bb3516dede9f6f97cf8c0c94244ec1');
 const source=name=>execFileSync('git',['-C',work,'show',`${sha}:services/phone-adb-controller/${name}`]);
 for(const name of [...TOOLS,'deployment-protocol.json']){const target=join(work,'services/phone-adb-controller',name);mkdirSync(dirname(target),{recursive:true});writeFileSync(target,source(name));}
 mkdirSync(bin);for(const host of ['mmv','xian-m4'])mkdirSync(join(root,host));
 const ssh=`#!/usr/bin/env python3\nimport os,shlex,subprocess,sys\nhost=sys.argv[-2]; command=shlex.split(sys.argv[-1])\nassert host in ('mmv','xian-m4') and command[:2]==['python3','-c']\nprefix="import os,pwd,types\\npwd.getpwuid=lambda uid:types.SimpleNamespace(pw_dir=os.path.join(os.environ['PHONE_STAGE_FIXTURE'],"+repr(host)+"))\\n"\nr=subprocess.run([sys.executable,'-c',prefix+command[2],*command[3:]],input=sys.stdin.buffer.read(),capture_output=True)\nsys.stdout.buffer.write(r.stdout);sys.stderr.buffer.write(r.stderr);sys.exit(r.returncode)\n`;
 writeFileSync(join(bin,'ssh'),ssh,{mode:0o755});process.env.PATH=bin+':'+oldPath;process.env.PHONE_STAGE_FIXTURE=root;
 const installed=stageTools(work,sha);
 for(const host of ['mmv','xian-m4']){
  const directory=join(root,host,'.local/share/zenithjoy/phone-deploy-tools',sha);
  assert.deepEqual(Object.keys(installed[host].files).sort(),[...TOOLS].sort());
  for(const name of TOOLS){const actual=readFileSync(join(directory,name));assert.deepEqual(actual,source(name));assert.equal(statSync(join(directory,name)).mode&0o777,0o600);
   assert.equal(installed[host].files[name],createHash('sha256').update(actual).digest('hex'));}
 }
 assert.deepEqual(stageTools(work,sha),installed);
 const changed=join(root,'xian-m4','.local/share/zenithjoy/phone-deploy-tools',sha,TOOLS[0]);writeFileSync(changed,'foreign bytes');
 assert.throws(()=>stageTools(work,sha));assert.equal(readFileSync(changed,'utf8'),'foreign bytes');
});
