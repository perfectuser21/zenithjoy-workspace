import {fixtureAdb} from './adb-existing-route.test.mjs';
import {phoneLockFixtureEnv} from './helpers/phone-lock-fixture.mjs';
import {randomUUID} from 'node:crypto';
import {acquirePhoneLease,requirePhoneLease,releasePhoneLease} from '../registered-phone-lease.mjs';
import {runRoot} from '../registered-phone-evidence.mjs';
// 297d7f32：真实控制器 + 隔离锁目录/fakeADB，人工会话退出必须收尾，不操作手机。
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { spawnSync, spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, existsSync, rmSync, realpathSync, readdirSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const script = new URL('../douyin-phone-adb', import.meta.url).pathname;
const rootScript = new URL('../phone-lock-root.py', import.meta.url).pathname;
const python = spawnSync('sh', ['-c', 'command -v python3'], {encoding:'utf8'}).stdout.trim();
test('受控测试夹具拒绝仓库路径或非测试目录冒充手机锁根',()=>{
 assert.throws(()=>phoneLockFixtureEnv('/Users/jinnuoshengyuan/profiles.tsv','/tmp/fixture-phone'),/PHONE_LOCK_FIXTURE_UNSAFE/);
 assert.throws(()=>phoneLockFixtureEnv('/tmp/fixture-profiles.tsv','/Users/jinnuoshengyuan/.local/share/zenithjoy/phone-locks'),/PHONE_LOCK_FIXTURE_UNSAFE/);
});
test('生产锁根验证只返回状态并拒绝伪造路径，不输出系统账户 home',t=>{
 const dir=mkdtempSync(join(tmpdir(),'phone-root-verify-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const home=realpathSync(dir),otherHome=join(home,'other-account'),root=join(home,'.local','share','zenithjoy','phone-locks');
 mkdirSync(otherHome);
 mkdirSync(root,{recursive:true,mode:0o700});
 writeFileSync(join(root,'.migration-complete.json'),JSON.stringify({schema_version:1,state:'complete',source_sha256:'a'.repeat(64),legacy_root:'/private/tmp/openclaw-phone/locks'}));
 const probe=`import importlib.util, runpy, sys, types\nspec=importlib.util.spec_from_file_location('phone_lock_root',${JSON.stringify(rootScript)})\nmod=importlib.util.module_from_spec(spec);spec.loader.exec_module(mod)\nmod.pwd.getpwuid=lambda uid:types.SimpleNamespace(pw_dir=${JSON.stringify(home)})\nmod.verify_root(${JSON.stringify(root)})\ntry: mod.verify_root(${JSON.stringify(join(home,'forged-locks'))})\nexcept ValueError: pass\nelse: raise AssertionError('forged root admitted')\nmod.pwd.getpwuid=lambda uid:types.SimpleNamespace(pw_dir=${JSON.stringify(otherHome)})\ntry: mod.verify_root(${JSON.stringify(root)})\nexcept ValueError: pass\nelse: raise AssertionError('wrong system account admitted')\nmod.pwd.getpwuid=lambda uid:types.SimpleNamespace(pw_dir=${JSON.stringify(home)})\nsys.argv=[${JSON.stringify(rootScript)},'verify-root',${JSON.stringify(root)}]\nrunpy.run_path(${JSON.stringify(rootScript)},run_name='__main__')\n`;
 const result=spawnSync(python,['-c',probe],{encoding:'utf8'});
 assert.equal(result.status,0,result.stderr);assert.equal(result.stdout,'');
 const legacy=spawnSync(python,[rootScript,'trusted-root'],{encoding:'utf8'});
 assert.notEqual(legacy.status,0,'旧命令不得输出系统账户 home');assert.equal(legacy.stdout,'');
});
function setup(t) {
  const dir=mkdtempSync(join(tmpdir(),'phone-lock-')); t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const reg=join(dir,'registry.tsv'), adb=join(dir,'adb'), ssh=join(dir,'ssh'), pgrep=join(dir,'pgrep');
  writeFileSync(pgrep,'#!/bin/sh\n[ -f "$TEST_DIR/local-running" ] && exit 0\nexit 1\n',{mode:0o755});
  writeFileSync(reg,'p1\tSER1\tMODEL\t1199\t2663\n');
  writeFileSync(adb,`#!/bin/sh\nprintf '%s\\n' "$*" >> "$TEST_DIR/adb.log"\ncase "$*" in\n *get-state*) echo device;;\n *'getprop ro.product.model'*) echo MODEL;;\n *'dumpsys window'*) echo 'mCurrentFocus=Window{abc u0 com.android.launcher/.Launcher}';;\n *' pull '*) for last; do :; done; printf fake > "$last";;\nesac\nexit 0\n`,{mode:0o755});
  writeFileSync(ssh,`#!/bin/sh\nprintf '%s\\n' "$*" >> "$TEST_DIR/ssh.log"\n[ -f "$TEST_DIR/ssh-fail" ] && exit 255\nfor last; do :; done\nexec /bin/sh -c "$last"\n`,{mode:0o755});
  writeFileSync(join(dir,'curl'),'#!/bin/sh\ncat "$TEST_DIR/tasks.json"\n',{mode:0o755});
  writeFileSync(join(dir,'tasks.json'),'[]');
  const env={...process.env,PATH:dir+':'+process.env.PATH,TEST_DIR:dir,...phoneLockFixtureEnv(reg,join(dir,'tmp')),DOUYIN_ADB_BIN:fixtureAdb(adb),DOUYIN_PYTHON_BIN:python,DOUYIN_LOCK_SSH_BIN:ssh,DOUYIN_LOCK_PGREP_BIN:pgrep};
  const policy=join(dir,'adb-service.json');
  writeFileSync(policy,JSON.stringify({schema_version:1,host_id:'xian-m4',transport:'usb',endpoint:env.ADB_SERVER_SOCKET,forbidden_ports:[],adb_bin:env.DOUYIN_ADB_BIN}),{mode:0o600});
  env.ZJ_ADB_HOST_CONFIG=policy;
  const lock=join(dir,'tmp','locks','SER1.lock');
  const run=(...args)=>spawnSync('zsh',[script,'--profile','p1',...args],{env,encoding:'utf8',timeout:20000});
  const stale=(owner='probe-btr-budget')=>{mkdirSync(lock,{recursive:true});writeFileSync(join(lock,'owner'),owner+'\n');writeFileSync(join(lock,'acquired_at'),String(Math.floor(Date.now()/1000)-1900));};
  const actions=()=>existsSync(join(dir,'adb.log'))?readFileSync(join(dir,'adb.log'),'utf8'):'';
  return {dir,env,lock,run,stale,actions};
}
test('注册 Worker 识别真实 lock-acquire-new 三行回执及真实 lock-refresh，不做 ADB',async t=>{
 const fixture=setup(t), task_id=randomUUID(), run_id=randomUUID(), owner='registered-'+run_id;
 const token=join(realpathSync(fixture.dir),'brain.env');
 writeFileSync(token,'BRAIN_INTERNAL_TOKEN=fixture',{mode:0o600});
 const binding={task_id,run_id,cleanup_deadline_ms:Date.now()+120000,resource:{context:{serial:'SER1',profile:'p1',credentials:{brain:token}}}};
 const root=runRoot(binding);t.after(()=>rmSync(root,{recursive:true,force:true}));
 const host={owner,context:binding.resource.context,evidenceRoot:join(fixture.env.DOUYIN_PHONE_TMP_ROOT,'evidence','p1'),
   call:async args=>{
     const command=fixture.run(...args);
     assert.equal(command.status,0,command.stderr);
     const stdout=command.stdout.trim();
     if(args[0]==='lock-acquire-new'){
       const lines=stdout.split('\n');
       assert.equal(lines[0],'run_claim=recorded owner='+owner);
       assert.equal(lines[1],'lock=acquired owner='+owner);
       assert.equal(lines[2],'lock_evidence_id='+owner+'-lock-acquire lock_evidence='+join(host.evidenceRoot,owner+'-lock-acquire.json')+' readback_state=held');
     }
     if(args[0]==='lock-refresh')assert.match(stdout,new RegExp('^lock=refreshed owner='+owner+' ttl=[1-9][0-9]*s$'));
     return stdout;
   }
 };
 let lockedBy=null;
 const row=()=>({device_name:'SER1',locked_by:lockedBy,lease_version:'1',expires_at:new Date(Date.now()+90000).toISOString()});
 t.mock.method(globalThis,'fetch',async (url,{method})=>{
  if(url.endsWith('/acquire')){assert.equal(method,'POST');lockedBy=task_id;return {ok:true,json:async()=>({acquired:true,lock:row()})};}
  if(url.endsWith('/release')){assert.equal(method,'POST');lockedBy=null;return {ok:true,json:async()=>({success:true,released:row()})};}
  assert.equal(method,'GET');
  return {ok:true,json:async()=>({success:true,locks:[row()]})};
 });
 await acquirePhoneLease(binding,host);
 const raw=JSON.parse(readFileSync(join(host.evidenceRoot,owner+'-lock-acquire.json')));
 assert.equal(raw.latest.readback_owner,owner);
 assert.equal(raw.latest.readback_state,'held');
 const stamp=join(root,'local-refresh.json');
 writeFileSync(stamp,JSON.stringify({owner,time:Date.now()-301000}));
 await requirePhoneLease(binding,host);
 assert.ok(JSON.parse(readFileSync(stamp)).time>Date.now()-1000);
 await releasePhoneLease(binding,host);
 assert.equal(lockedBy,null);
 assert.equal(fixture.actions(),'');
});
test('临时根被重启清空时，未完成持久迁移的手机不能被判空闲或重新领锁',t=>{
 const c=setup(t);
 const durable=join(c.dir,'durable-phone-locks');
 mkdirSync(c.lock,{recursive:true});
 writeFileSync(join(c.lock,'owner'),'unknown-native-run\n');
 writeFileSync(join(c.lock,'standalone_review_required'),'unknown-native-run\n');
 rmSync(join(c.dir,'tmp'),{recursive:true,force:true});
 const env={...c.env,DOUYIN_PHONE_LOCK_ROOT:durable,DOUYIN_PHONE_LOCK_TEST_MODE:''};
 const invoke=(...args)=>spawnSync('zsh',[script,'--profile','p1',...args],{env,encoding:'utf8',timeout:20000});
 const status=invoke('lock-status');
 assert.notEqual(status.status,0,'未迁移持久根不能返回 lock=free');
 assert.doesNotMatch(status.stdout,/lock=free/);
 assert.notEqual(invoke('lock-acquire-new','another-run').status,0);
 assert.equal(c.actions(),'');
});
test('外部环境不能把正式锁根指向伪造的空持久目录',t=>{
 const c=setup(t),fake=join(realpathSync(c.dir),'fake-lock-root');
 mkdirSync(fake,{mode:0o700});
 writeFileSync(join(fake,'.migration-complete.json'),JSON.stringify({schema_version:1,state:'complete',source_sha256:'a'.repeat(64),legacy_root:join(c.dir,'missing-old')}));
 const env={...c.env,DOUYIN_PHONE_LOCK_ROOT:fake,DOUYIN_PHONE_LOCK_TEST_MODE:''};
 const r=spawnSync('zsh',[script,'--profile','p1','lock-status'],{env,encoding:'utf8',timeout:20000});
 assert.notEqual(r.status,0,'正式锁根必须精确绑定 HOME 的持久路径');
 assert.doesNotMatch(r.stdout,/lock=free/);assert.equal(c.actions(),'');
 const forgedHome=spawnSync('zsh',[script,'--profile','p1','lock-status'],{env:{...env,HOME:realpathSync(c.dir)},encoding:'utf8',timeout:20000});
 assert.notEqual(forgedHome.status,0,'同时伪造 HOME 和锁根也不能替换系统账户 home');
 assert.doesNotMatch(forgedHome.stdout,/lock=free/);
 const forgedFixture=spawnSync('zsh',[script,'--profile','p1','lock-status'],{env:{...env,DOUYIN_PHONE_LOCK_TEST_MODE:'1',NODE_TEST_CONTEXT:''},encoding:'utf8',timeout:20000});
 assert.notEqual(forgedFixture.status,0,'生产调用不能只设测试模式绕过持久根');
});
test('受控迁移完整保留 review、一次性 claim 和 orphan 历史；重启后仍拒重领',t=>{
 const c=setup(t),old=join(c.dir,'tmp','locks'),durable=join(realpathSync(c.dir),'durable-phone-locks');
 mkdirSync(c.lock,{recursive:true});
 writeFileSync(join(c.lock,'owner'),'original-run\n');
 writeFileSync(join(c.lock,'standalone_review_required'),'original-run\n');
 writeFileSync(join(c.lock,'acquired_at'),'1\n');
 writeFileSync(join(old,'SER1.guard'),'');
 mkdirSync(join(old,'standalone-claims','SER1'),{recursive:true});
 writeFileSync(join(old,'standalone-claims','SER1','original-run'),'original-run\n');
 mkdirSync(join(old,'.orphan-quarantine-old'),{recursive:true});
 writeFileSync(join(old,'.orphan-quarantine-old','owner'),'earlier-run\n');
 const migrated=spawnSync(python,[new URL('../phone-lock-root.py',import.meta.url).pathname,'migrate',old,durable],{encoding:'utf8'});
 assert.equal(migrated.status,0,migrated.stderr);
 assert.equal(JSON.parse(migrated.stdout).review_owners,1);
 assert.equal(readFileSync(join(durable,'standalone-claims','SER1','original-run'),'utf8'),'original-run\n');
 assert.equal(readFileSync(join(durable,'.orphan-quarantine-old','owner'),'utf8'),'earlier-run\n');
 rmSync(join(c.dir,'tmp'),{recursive:true,force:true});
 const env={...c.env,DOUYIN_PHONE_LOCK_ROOT:durable};
 const invoke=(...args)=>spawnSync('zsh',[script,'--profile','p1',...args],{env,encoding:'utf8',timeout:20000});
 const status=invoke('lock-status');
 assert.equal(status.status,0,status.stderr);assert.match(status.stdout,/owner=original-run.*reclaimable=false/);
 const preflight=spawnSync(python,[new URL('../phone-lock-root.py',import.meta.url).pathname,'check-serial',durable,'SER1'],{encoding:'utf8'});
 assert.notEqual(preflight.status,0,'正式启动前必须挡住持久 review');
 assert.match(preflight.stderr,/review|owner|held/);
 assert.notEqual(invoke('lock-acquire-new','another-run').status,0);
 assert.equal(c.actions(),'');
});
test('代码安装准入逐字复核旧根与持久根，旧 claim 或 review 漂移即拒绝',t=>{
 const c=setup(t),old=join(c.dir,'tmp','locks'),durable=join(realpathSync(c.dir),'durable-phone-locks');
 mkdirSync(c.lock,{recursive:true});
 for(const name of ['owner','standalone_review_required'])writeFileSync(join(c.lock,name),'frozen-run\n');
 writeFileSync(join(c.lock,'acquired_at'),'1\n');
 writeFileSync(join(old,'SER1.guard'),'');
 mkdirSync(join(old,'standalone-claims','SER1'),{recursive:true});
 writeFileSync(join(old,'standalone-claims','SER1','frozen-run'),'frozen-run\n');
 mkdirSync(join(old,'.orphan-quarantine-old'));
 writeFileSync(join(old,'.orphan-quarantine-old','owner'),'earlier-run\n');
 const run=(...args)=>spawnSync(python,[rootScript,...args],{encoding:'utf8'});
 assert.equal(run('migrate',old,durable).status,0);
 assert.equal(run('verify-review',old,durable).status,0,'精确原件应可准入代码安装');
 writeFileSync(join(old,'standalone-claims','SER1','frozen-run'),'changed\n');
 assert.notEqual(run('verify-review',old,durable).status,0,'claim 漂移必须阻断');
 writeFileSync(join(old,'standalone-claims','SER1','frozen-run'),'frozen-run\n');
 writeFileSync(join(durable,'SER1.lock','standalone_review_required'),'wrong-owner\n');
 assert.notEqual(run('verify-review',old,durable).status,0,'持久 review 漂移必须阻断');
 assert.equal(readFileSync(join(old,'SER1.lock','owner'),'utf8'),'frozen-run\n');
 assert.equal(c.actions(),'');
});
test('迁移拒绝活锁、缺 review 或持有中的旧 guard，不发布半成品持久根',t=>{
 const c=setup(t),old=join(c.dir,'tmp','locks'),durable=join(realpathSync(c.dir),'durable-phone-locks');
 mkdirSync(c.lock,{recursive:true});writeFileSync(join(c.lock,'owner'),'active-run\n');
 writeFileSync(join(old,'SER1.guard'),'');
 const migrate=()=>spawnSync(python,[new URL('../phone-lock-root.py',import.meta.url).pathname,'migrate',old,durable],{encoding:'utf8'});
 let result=migrate();assert.notEqual(result.status,0);assert.match(result.stderr,/review/);assert.ok(!existsSync(durable));
 writeFileSync(join(c.lock,'standalone_review_required'),'active-run\n');
 const code=`import fcntl,subprocess,sys\nf=open(sys.argv[1],'r+');fcntl.flock(f,fcntl.LOCK_EX)\nr=subprocess.run(sys.argv[2:],capture_output=True,text=True);print(r.stderr,file=sys.stderr);sys.exit(r.returncode)`;
 result=spawnSync(python,['-c',code,join(old,'SER1.guard'),python,new URL('../phone-lock-root.py',import.meta.url).pathname,'migrate',old,durable],{encoding:'utf8'});
 assert.notEqual(result.status,0);assert.match(result.stderr,/guard busy/);assert.ok(!existsSync(durable));
 writeFileSync(join(c.lock,'acquired_at'),'1\n');
 rmSync(join(old,'SER1.guard'));
 writeFileSync(join(old,'OTHER.guard'),'');
 result=migrate();assert.notEqual(result.status,0);assert.match(result.stderr,/owner guard missing/);assert.ok(!existsSync(durable));
});
test('with-lock 正常退出：命令先持锁，关App在释放之前，锁最后free',t=>{
 const c=setup(t); const r=c.run('with-lock','probe','--','sh','-c','test "$(cat "$TEST_DIR/tmp/locks/SER1.lock/owner")" = probe');
 assert.equal(r.status,0,r.stderr); assert.match(c.actions(),/am force-stop/); assert.ok(!existsSync(c.lock));
 assert.match(r.stdout,/lock=released owner=probe/);
});
test('with-lock 失败仍收尾并保留子命令退出码',t=>{
 const c=setup(t); const r=c.run('with-lock','probe','--','sh','-c','exit 37');
 assert.equal(r.status,37,r.stderr); assert.match(c.actions(),/am force-stop/); assert.ok(!existsSync(c.lock));
});
test('with-lock 拿不到别人的锁，不执行命令、不清场',t=>{
 const c=setup(t); assert.equal(c.run('lock-acquire','other').status,0);
 const r=c.run('with-lock','probe','--','sh','-c','touch "$TEST_DIR/ran"');
 assert.notEqual(r.status,0); assert.ok(!existsSync(join(c.dir,'ran')));assert.equal(c.actions(),'');
 assert.equal(readFileSync(join(c.lock,'owner'),'utf8').trim(),'other');
});
test('with-lock 锁已易主不关App也不释放后来者',t=>{
 const c=setup(t); const r=c.run('with-lock','probe','--','sh','-c','printf other > "$TEST_DIR/tmp/locks/SER1.lock/owner"');
 assert.equal(r.status,0,r.stderr);assert.equal(c.actions(),'');assert.equal(readFileSync(join(c.lock,'owner'),'utf8'),'other');
});
test('with-lock TERM：终止子进程，收尾一次且退出143',async t=>{
 const c=setup(t); const p=spawn('zsh',[script,'--profile','p1','with-lock','probe','--','sh','-c','touch "$TEST_DIR/ready"; exec sleep 30'],{env:c.env,stdio:['ignore','pipe','pipe']});
 let output='';p.stdout.on('data',x=>output+=x);p.stderr.on('data',x=>output+=x);
 t.after(()=>p.kill('SIGKILL'));
 await new Promise((resolve,reject)=>{const deadline=Date.now()+4000;const tick=()=>existsSync(join(c.dir,'ready'))?resolve():Date.now()>deadline?reject(Error('子命令未启动')):setTimeout(tick,20);tick();});
 const exited=new Promise(resolve=>p.once('exit',(code,signal)=>resolve({code,signal}))); p.kill('SIGTERM');
 const r=await exited;assert.equal(r.code,143);assert.equal((c.actions().match(/am force-stop/g)||[]).length,1,output);assert.ok(!existsSync(c.lock));
});
test('lock-status 过期可接管，损坏时间戳不崩溃',t=>{
 const c=setup(t);c.stale();writeFileSync(join(c.lock,'acquired_at'),'bad');const r=c.run('lock-status');
 assert.equal(r.status,0,r.stderr);assert.match(r.stdout,/lock=stale.*reclaimable=true/);assert.ok(existsSync(c.lock));assert.equal(c.actions(),'');
});
test('lock-reap：过期无在跑任务，清场回收并记原持有者',t=>{
 const c=setup(t);c.stale();const r=c.run('lock-reap');assert.equal(r.status,0,r.stderr);
 assert.match(r.stdout,/lock=reaped.*owner=probe-btr-budget/);assert.match(c.actions(),/am force-stop/);assert.ok(!existsSync(c.lock));
});
for (const [name,tasks] of [
 ['owner对应任务',[{id:'probe-btr-budget',status:'in_progress',task_type:'dev',payload:{}}]],
 ['同设备任务',[{id:'other',status:'in_progress',task_type:'qiumi_task',payload:{phone:{serial:'SER1'}}}]],
 ['设备不明',[{id:'other',status:'in_progress',task_type:'qiumi_task',payload:{}}]],
 ['API数据异常',{error:'unavailable'}],
]) test(`lock-reap ${name}保留锁与现场`,t=>{
 const c=setup(t);c.stale();writeFileSync(join(c.dir,'tasks.json'),JSON.stringify(tasks));const r=c.run('lock-reap');
 assert.equal(r.status,0,r.stderr);assert.match(r.stdout,/lock=preserved/);assert.ok(existsSync(c.lock));assert.equal(c.actions(),'');
});
test('lock-reap Brain请求失败保留',t=>{
 const c=setup(t);c.stale();writeFileSync(join(c.dir,'ssh-fail'),'1');const r=c.run('lock-reap');
 assert.equal(r.status,0,r.stderr);assert.ok(existsSync(c.lock));assert.equal(c.actions(),'');
});
test('lock-reap 本地活PID保留',t=>{
 const c=setup(t);c.stale();writeFileSync(join(c.lock,'pid'),String(process.pid));const r=c.run('lock-reap');
 assert.equal(r.status,0,r.stderr);assert.match(r.stdout,/lock=preserved/);assert.ok(existsSync(c.lock));assert.equal(c.actions(),'');
});
test('lock-reap 超过200行时扩大读取，后段owner任务阻止回收',t=>{
 const c=setup(t);c.stale();const tasks=Array.from({length:201},(_,i)=>({id:`task-${i}`,status:'in_progress',task_type:'dev',payload:{}}));tasks[200].id='probe-btr-budget';
 writeFileSync(join(c.dir,'tasks.json'),JSON.stringify(tasks));const r=c.run('lock-reap');assert.equal(r.status,0,r.stderr);
 assert.ok(existsSync(c.lock));assert.equal(c.actions(),'');assert.match(readFileSync(join(c.dir,'ssh.log'),'utf8'),/limit=400/);
});
test('lock-reap 满12800行拒绝把截断列表当空闲',t=>{
 const c=setup(t);c.stale();const tasks=Array.from({length:12800},(_,i)=>({id:`task-${i}`,status:'in_progress',task_type:'dev',payload:{}}));
 writeFileSync(join(c.dir,'tasks.json'),JSON.stringify(tasks));const r=c.run('lock-reap');assert.equal(r.status,0,r.stderr);
 assert.match(r.stdout,/lock=preserved/);assert.ok(existsSync(c.lock));assert.equal(c.actions(),'');
});
test('lock-acquire 不抢wrapper活PID的过期锁；释放后可正常重新拿锁',t=>{
 const c=setup(t);c.stale('first');writeFileSync(join(c.lock,'pid'),String(process.pid));const busy=c.run('lock-acquire','second');assert.notEqual(busy.status,0);
 assert.equal(readFileSync(join(c.lock,'owner'),'utf8').trim(),'first');assert.equal(c.run('lock-release','first').status,0);
 assert.equal(c.run('lock-acquire','second').status,0);assert.equal(readFileSync(join(c.lock,'owner'),'utf8').trim(),'second');
});
test('with-lock close-app失败也释放且保留原命令错误',t=>{
 const c=setup(t);writeFileSync(join(c.dir,'adb'),'#!/bin/sh\nexit 1\n',{mode:0o755});const r=c.run('with-lock','probe','--','sh','-c','exit 37');
 assert.equal(r.status,37,r.stderr);assert.ok(!existsSync(c.lock));assert.match(r.stderr,/cleanup failed/);
});
test('lock-reap fresh锁不查询Brain也不操作设备',t=>{
 const c=setup(t);assert.equal(c.run('lock-acquire','other').status,0);const r=c.run('lock-reap');assert.equal(r.status,0,r.stderr);
 assert.ok(existsSync(c.lock));assert.equal(c.actions(),'');assert.ok(!existsSync(join(c.dir,'ssh.log')));
});
test('巡检接入每分钟claimer且helper与控制器一起部署两处',()=>{
 const base=new URL('../',import.meta.url);const claimer=readFileSync(new URL('device-job-claimer.sh',base),'utf8');
 assert.match(claimer,/lock-reap/);assert.match(claimer,/lock-status/);
 const deploy=readFileSync(new URL('deploy.sh',base),'utf8');assert.match(deploy,/DEVICE_CTL_FILES=\([\s\S]*phone-lock-lib\.sh[\s\S]*phone-lock-helper\.py[\s\S]*?\)/);
});
test('正式部署先核持久迁移，再使用持久锁根；启动器先于运行冻结拒绝 review',()=>{
 const base=new URL('../',import.meta.url);
 const deploy=readFileSync(new URL('deploy.sh',base),'utf8');
 const runner=readFileSync(new URL('leadgen-run.sh',base),'utf8');
 const controller=readFileSync(new URL('douyin-phone-adb',base),'utf8');
 assert.ok(deploy.indexOf('PHONE_LOCK_MIGRATION_PREFLIGHT')>=0);
 assert.ok(deploy.indexOf('PHONE_LOCK_MIGRATION_PREFLIGHT')<deploy.indexOf('deploy_m4_payload "$host"'));
 assert.match(deploy,/input-runtime-release\.py install-maintenance[^\n]*phone-locks/);
 assert.match(deploy,/DEVICE_CTL_FILES=\([\s\S]*phone-lock-root\.py[\s\S]*?\)/);
 assert.ok(runner.includes('phone-lock-root.py" verify-root'));
 assert.ok(runner.indexOf('phone-lock-root.py" verify-root')<runner.indexOf('phone-lock-root.py" check-serial'));
 assert.ok(runner.indexOf('phone-lock-root.py" check-serial')<runner.indexOf('runtime-receipts.mjs" prepare'));
 assert.match(controller,/phone-lock-root\.py" verify-root/);
});
test('lock-reap 已明确属于另一手机的任务不阻止本机回收（短profile不误匹配priority P1）',t=>{
 const c=setup(t);c.stale();writeFileSync(join(c.dir,'tasks.json'),JSON.stringify([{id:'other',status:'in_progress',task_type:'qiumi_task',priority:'P1',payload:{phone:{serial:'OTHER',profile:'other-profile'}}}]));
 const r=c.run('lock-reap');assert.equal(r.status,0,r.stderr);assert.match(r.stdout,/lock=reaped/);assert.ok(!existsSync(c.lock));
});
test('lock-reap 清场期间互斥guard阻止并发拿锁，清场结束后可再拿',async t=>{
 const c=setup(t), adb=join(c.dir,'adb');c.stale();const original=readFileSync(adb,'utf8');
 writeFileSync(adb,original.replace('case "$*" in','case "$*" in\n *"am force-stop"*) touch "$TEST_DIR/cleaning"; tries=0; while [ ! -f "$TEST_DIR/proceed" ]; do tries=$((tries+1)); [ "$tries" -lt 600 ] || exit 1; sleep 0.02; done; exit 0;;'),{mode:0o755});
 const p=spawn('zsh',[script,'--profile','p1','lock-reap'],{env:c.env,stdio:'ignore'});t.after(()=>p.kill('SIGKILL'));
 const ended=new Promise(resolve=>p.once('exit',code=>resolve(code)));
 await new Promise((resolve,reject)=>{const deadline=Date.now()+4000;const tick=()=>existsSync(join(c.dir,'cleaning'))?resolve():Date.now()>deadline?reject(Error('未开始清场')):setTimeout(tick,20);tick();});
 const r=c.run('lock-acquire','new-owner'), owner=readFileSync(join(c.lock,'owner'),'utf8').trim();
 writeFileSync(join(c.dir,'proceed'),'1');const code=await ended;
 assert.notEqual(r.status,0);assert.match(r.stderr,/lock operation busy/);assert.match(r.stderr,/lock is held by another run/);
 assert.equal(owner,'probe-btr-budget');assert.equal(code,0);assert.equal(c.run('lock-acquire','new-owner').status,0);
});

test('lock-reap 本地旧执行链活进程保留',t=>{
 const c=setup(t);c.stale();writeFileSync(join(c.dir,'local-running'),'1');const r=c.run('lock-reap');
 assert.equal(r.status,0,r.stderr);assert.match(r.stdout,/lock=preserved.*local-process/);assert.ok(existsSync(c.lock));assert.equal(c.actions(),'');
});
test('lock-reap device_job缺设备字段保留原锁与现场',t=>{
 const c=setup(t);c.stale();writeFileSync(join(c.dir,'tasks.json'),JSON.stringify([{id:'device-job',status:'in_progress',task_type:'device_job',payload:{}}]));
 const r=c.run('lock-reap');assert.equal(r.status,0,r.stderr);assert.match(r.stdout,/lock=preserved.*device-uncertain/);assert.ok(existsSync(c.lock));assert.equal(c.actions(),'');
});
for (const ignoreTerm of [false,true]) test(`with-lock 子进程建组前TERM必须及时退出且不执行业务命令（屏蔽TERM=${ignoreTerm}）`,async t=>{
 const c=setup(t), launcher=join(c.dir,'slow-python');
 writeFileSync(launcher,`#!${python}\nimport os,sys,time,signal\nif len(sys.argv)>2 and sys.argv[2]=='run':\n if ${ignoreTerm ? 'True' : 'False'}: signal.signal(signal.SIGTERM,signal.SIG_IGN)\n open(os.environ['TEST_DIR']+'/pre-session','w').write(str(os.getpid()))\n time.sleep(8)\nos.execv(${JSON.stringify(python)},[${JSON.stringify(python)},*sys.argv[1:]])\n`,{mode:0o755});
 const p=spawn('zsh',[script,'--profile','p1','with-lock','probe','--','sh','-c','touch "$TEST_DIR/business-started"; exec sleep 30'],{env:{...c.env,DOUYIN_PYTHON_BIN:launcher},stdio:'ignore'});
 let child=0;t.after(()=>{for(const pid of [child,-child]){if(pid)try{process.kill(pid,'SIGKILL');}catch{}}p.kill('SIGKILL');});
 const exited=new Promise(resolve=>p.once('exit',(code,signal)=>resolve({code,signal})));
 await new Promise((resolve,reject)=>{const deadline=Date.now()+4000;const tick=()=>existsSync(join(c.dir,'pre-session'))?resolve():Date.now()>deadline?reject(Error('未进入建组窗口')):setTimeout(tick,20);tick();});
 child=Number(readFileSync(join(c.dir,'pre-session'),'utf8'));p.kill('SIGTERM');
 const r=await Promise.race([exited,new Promise(resolve=>setTimeout(()=>resolve({timeout:true}),3000))]);
 assert.equal(r.timeout,undefined,'TERM未在建组前结束launcher');assert.equal(r.code,143);assert.ok(!existsSync(join(c.dir,'business-started')));assert.ok(!existsSync(c.lock));
});
test('lock-reap device_job明确属于别机则允许回收',t=>{
 const c=setup(t);c.stale();writeFileSync(join(c.dir,'tasks.json'),JSON.stringify([{id:'other-job',status:'in_progress',task_type:'device_job',payload:{device_serial:'OTHER'}}]));
 const r=c.run('lock-reap');assert.equal(r.status,0,r.stderr);assert.match(r.stdout,/lock=reaped/);assert.ok(!existsSync(c.lock));
});


test('qiumi合法a开头任务号不被当成attempt裁剪，完整原run保留', t => {
  const c=setup(t), run='qiumi-a1234567-1791427263848';
  const r=c.run('lock-acquire',run);
  assert.equal(r.status,0,r.stderr);
  assert.equal(readFileSync(join(c.lock,'owner'),'utf8').trim(),run);
  assert.equal(c.run('lock-release',run+':a2').status,0);
});
test('不同运行不能以短前缀认领或释放别人的锁', t => {
  const c=setup(t), run='qiumi-e1234567-1791427263848';
  assert.equal(c.run('lock-acquire',run).status,0);
  assert.notEqual(c.run('lock-acquire','qiumi').status,0);
  assert.notEqual(c.run('lock-release','qiumi').status,0);
  assert.equal(readFileSync(join(c.lock,'owner'),'utf8').trim(),run);
});
test('同原run的明确attempt阶段变体仍共享同一锁', t => {
  const c=setup(t), run='qiumi-a1234567-1791427263848';
  assert.equal(c.run('lock-acquire',run).status,0);
  const second=c.run('lock-acquire',run+'-a2-cleanup-1');
  assert.equal(second.status,0,second.stderr);
  assert.match(second.stdout,/idempotent=true/);
  assert.equal(readFileSync(join(c.lock,'owner'),'utf8').trim(),run);
  assert.equal(c.run('lock-release',run+'-a3-cleanup-1').status,0);
});
// 10-08 回归(任务 9a8784b7 试跑 auto10081559): 同 run 判定收紧后,批次预检锁 owner=TAG,
// 每个词 harvest-keyword/batch2 用 TAG-wN 拿锁、续锁、放锁全部被判「别的 run」——词 1 起等锁 8 分钟后放弃,整批零采收。
// 批次词序后缀 -w<数字> 必须与批次根互认;任意短前缀仍然不能认领。
test('采收批次 TAG 与词级 TAG-wN 共享同一锁(拿/续/放)', t => {
  const c=setup(t), run='auto10081559';
  assert.equal(c.run('lock-acquire',run).status,0);
  const w=c.run('lock-acquire',run+'-w1');
  assert.equal(w.status,0,w.stderr);
  assert.match(w.stdout,/idempotent=true/);
  const rf=c.run('lock-refresh',run+'-w12');
  assert.equal(rf.status,0,rf.stderr);
  assert.equal(readFileSync(join(c.lock,'owner'),'utf8').trim(),run);
  assert.equal(c.run('lock-release',run+'-w3').status,0);
  assert.ok(!existsSync(c.lock));
});
// 对标采收(benchmark_link_acquisition)与 Commander 发起的批次(cmdMMDDHHMM)同走 wf-run → batch2 → harvest-keyword,
// 每个对标源/词都以 <批次TAG>-w<N> 拿锁;这里钉住 batch2 的后缀格式,改后缀必须同步改 normalize_run_id。
test('对标/Commander 批次 cmdTAG 与 cmdTAG-wN 共享锁;batch2 词级锁标识格式就是 <TAG>-w<N>', t => {
  const c=setup(t), run='cmd10082215';
  assert.equal(c.run('lock-acquire',run).status,0);
  const w=c.run('lock-acquire',run+'-w2');
  assert.equal(w.status,0,w.stderr);
  assert.equal(c.run('lock-release',run+'-w2').status,0);
  const b2=readFileSync(new URL('../batch2.sh', import.meta.url),'utf8');
  assert.match(b2,/clear_lock_acquire "\$TAG-w\$n"/);
  assert.match(b2,/harvest-keyword\.sh\}" "\$P" "\$ENC" "\$MAXV" "\$TAG-w\$n"/);
  const wr=readFileSync(new URL('../wf-run.sh', import.meta.url),'utf8');
  assert.match(wr,/\/bin\/zsh "\$BATCH2" "\$P" "\$WF" "\$TAG"/, '对标与关键词同走 batch2');
});
test('词级后缀不放宽短前缀: auto1008-w1 / 相邻批次不能认领别批的锁', t => {
  const c=setup(t);
  assert.equal(c.run('lock-acquire','auto10081559').status,0);
  assert.notEqual(c.run('lock-acquire','auto1008-w1').status,0);
  assert.notEqual(c.run('lock-acquire','auto10081558-w1').status,0);
  assert.equal(readFileSync(join(c.lock,'owner'),'utf8').trim(),'auto10081559');
});

test('独立清理用原子精确释放：回读后owner变化不能释放新锁', t => {
  const c=setup(t), run='qiumi-e1234567-1791427263848';
  assert.equal(c.run('lock-acquire',run).status,0);
  writeFileSync(join(c.lock,'owner'),run+'-a2-preflight-1\n');
  assert.notEqual(c.run('lock-release-exact',run).status,0);
  assert.equal(readFileSync(join(c.lock,'owner'),'utf8').trim(),run+'-a2-preflight-1');
  writeFileSync(join(c.lock,'owner'),run+'\n');
  const r=c.run('lock-release-exact',run);
  assert.equal(r.status,0,r.stderr);
  assert.match(r.stdout,new RegExp('lock=released owner='+run));
  assert.ok(!existsSync(c.lock));
});

for (const condition of ['other','expired','free']) test(`带精确owner的前台命令拒绝${condition}锁，零手机动作`,t=>{
 const c=setup(t), run='qiumi-a1234567-1791427263848';
 if(condition==='other')c.run('lock-acquire','qiumi-b1234567-1791427263848');
 if(condition==='expired')c.stale(run);
 const r=c.run('--lock-owner',run,'close-app');
 assert.notEqual(r.status,0);assert.match(r.stderr,/required lock owner|lock lease budget/);assert.equal(c.actions(),'');
});
test('带精确owner的有效前台命令可执行',t=>{
 const c=setup(t), run='qiumi-a1234567-1791427263848';assert.equal(c.run('lock-acquire',run).status,0);
 const r=c.run('--lock-owner',run,'close-app');assert.equal(r.status,0,r.stderr);assert.match(c.actions(),/am force-stop/);
 assert.equal(readFileSync(join(c.lock,'owner'),'utf8').trim(),run);
});
test('前台动作整个期间guard阻止并发释放或易主',async t=>{
 const c=setup(t), run='qiumi-a1234567-1791427263848';c.run('lock-acquire',run);
 const adb=join(c.dir,'adb'),original=readFileSync(adb,'utf8');
 writeFileSync(adb,original.replace('case "$*" in','case "$*" in\n *"am force-stop"*) touch "$TEST_DIR/acting"; tries=0; while [ ! -f "$TEST_DIR/proceed" ]; do tries=$((tries+1)); [ "$tries" -lt 200 ] || exit 1; sleep 0.02; done; exit 0;;'),{mode:0o755});
 const p=spawn('zsh',[script,'--profile','p1','--lock-owner',run,'close-app'],{env:c.env,stdio:'ignore'});t.after(()=>p.kill('SIGKILL'));
 const ended=new Promise(resolve=>p.once('exit',code=>resolve(code)));
 await new Promise(resolve=>{const deadline=Date.now()+1000;const tick=()=>existsSync(join(c.dir,'acting'))||Date.now()>deadline?resolve():setTimeout(tick,20);tick();});
 assert.ok(existsSync(join(c.dir,'acting')),'有效前台动作未开始');
 const r=c.run('lock-release-exact',run);assert.notEqual(r.status,0);assert.match(r.stderr,/lock operation busy/);
 writeFileSync(join(c.dir,'proceed'),'1');assert.equal(await ended,0);assert.equal(c.run('lock-release-exact',run).status,0);
});

for(const command of ['close-app','lock-release-exact']) test(`环境guard字符串不能伪造${command}的真实互斥`,t=>{
 const c=setup(t),run='qiumi-a1234567-1791427263848';c.run('lock-acquire',run);
 const label=command==='close-app'?'--lock-owner':command;
 const args=command==='close-app'?['--lock-owner',run,command]:[command,run];
 const r=spawnSync('zsh',[script,'--profile','p1',...args],{env:{...c.env,DOUYIN_LOCK_GUARDED:'SER1:'+label},encoding:'utf8'});
 assert.notEqual(r.status,0);assert.match(r.stderr,/guard.*descriptor|guard.*ownership/);
 assert.equal(c.actions(),'');assert.equal(readFileSync(join(c.lock,'owner'),'utf8').trim(),run);
});

test('独立前台复合命令有整条硬截止并终止子进程，保留原锁',t=>{
 const c=setup(t), run='qiumi-a1234567-1791427263848';c.run('lock-acquire',run);
 const adb=join(c.dir,'adb'),original=readFileSync(adb,'utf8');
 writeFileSync(adb,original.replace('case "$*" in','case "$*" in\n *"am force-stop"*) touch "$TEST_DIR/acting"; sleep 2; touch "$TEST_DIR/late-ui"; exit 0;;'),{mode:0o755});
 const unknownFile=join(c.dir,'native-inner.unknown');
 const r=spawnSync('zsh',[script,'--profile','p1','--lock-owner',run,'close-app'],{env:{...c.env,DOUYIN_GUARDED_COMMAND_TIMEOUT_SECONDS:'1',WFR_NATIVE_UNKNOWN_FILE:unknownFile},encoding:'utf8',timeout:10000});
 assert.match(readFileSync(unknownFile,'utf8'),/guard_canceled_or_timeout/);
 assert.equal(r.status,124,r.stderr);assert.match(r.stderr,/guarded command timeout/);assert.ok(!existsSync(join(c.dir,'late-ui')));
 assert.equal(readFileSync(join(c.lock,'owner'),'utf8').trim(),run);assert.equal(c.run('lock-release-exact',run).status,0);
});

test('取消独立前台命令终止整个原进程组，不留下继续动手机的孩子',async t=>{
 const c=setup(t),run='qiumi-a1234567-1791427263848';c.run('lock-acquire',run);
 const adb=join(c.dir,'adb'),original=readFileSync(adb,'utf8');
 writeFileSync(adb,original.replace('case "$*" in','case "$*" in\n *"am force-stop"*) touch "$TEST_DIR/acting"; sleep 2; touch "$TEST_DIR/late-ui"; exit 0;;'),{mode:0o755});
 const p=spawn('zsh',[script,'--profile','p1','--lock-owner',run,'close-app'],{env:c.env,stdio:'ignore'});t.after(()=>p.kill('SIGKILL'));
 const ended=new Promise(resolve=>p.once('exit',code=>resolve(code)));
 await new Promise((resolve,reject)=>{const deadline=Date.now()+4000;const tick=()=>existsSync(join(c.dir,'acting'))?resolve():Date.now()>deadline?reject(Error('未开始动作')):setTimeout(tick,20);tick();});
 p.kill('SIGTERM');assert.equal(await ended,143);
 await new Promise(resolve=>setTimeout(resolve,2100));assert.ok(!existsSync(join(c.dir,'late-ui')));
 assert.equal(readFileSync(join(c.lock,'owner'),'utf8').trim(),run);assert.equal(c.run('lock-release-exact',run).status,0);
});

test('父命令在启动许可前已取消时，不再创建手机命令孩子',()=>{
 const helper=new URL('../phone-lock-helper.py',import.meta.url).pathname;
 const program=`import importlib.util,sys
s=importlib.util.spec_from_file_location('lock_helper',sys.argv[1]); m=importlib.util.module_from_spec(s);s.loader.exec_module(m)
def register(sig, handler):
 if sig==m.signal.SIGTERM: handler(sig,None)
m.signal.signal=register
def forbidden(*args,**kwargs): raise AssertionError('spawned after cancel')
m.subprocess.Popen=forbidden
try: m.bounded_command([],9)
except SystemExit as e: assert e.code==143
else: raise AssertionError('not canceled')
`;
 const r=spawnSync(python,['-c',program,helper],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);
});

test('取消与根进程正常退出重叠时不能返回成功',t=>{
 const c=setup(t),helper=new URL('../phone-lock-helper.py',import.meta.url).pathname,owner=join(c.dir,'owner');writeFileSync(owner,'run\n');
 const program=`import importlib.util,sys,types
s=importlib.util.spec_from_file_location('lock_helper',sys.argv[1]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m)
handlers={}
m.signal.signal=lambda sig,h:handlers.update({sig:h})
class Child:
 pid=123456789
 def wait(self,timeout):
  if timeout==0.1: handlers[m.signal.SIGTERM](m.signal.SIGTERM,None)
  return 0
m.subprocess.Popen=lambda *a,**k:Child()
m.os.killpg=lambda *a:None
m.subprocess.run=lambda *a,**k:types.SimpleNamespace(stdout='')
try: m.bounded_command([],9,sys.argv[2],'run')
except SystemExit as e: assert e.code==143,e.code
else: raise AssertionError('not canceled')
`;
 const r=spawnSync(python,['-c',program,helper,owner],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);
});
test('超时owner首尾空格变化不能被吞掉当作原owner保留',t=>{
 const c=setup(t),run='qiumi-a1234567-1791427263848';c.run('lock-acquire',run);
 const adb=join(c.dir,'adb'),original=readFileSync(adb,'utf8');
 writeFileSync(adb,original.replace('case "$*" in',`case "$*" in\n *"am force-stop"*) printf ' ${run} ' > "$TEST_DIR/tmp/locks/SER1.lock/owner"; sleep 2; exit 0;;`),{mode:0o755});
 const r=spawnSync('zsh',[script,'--profile','p1','--lock-owner',run,'close-app'],{env:{...c.env,DOUYIN_GUARDED_COMMAND_TIMEOUT_SECONDS:'1'},encoding:'utf8',timeout:10000});
 assert.notEqual(r.status,124);assert.match(r.stderr,/owner preservation unproven/);assert.equal(readFileSync(join(c.lock,'owner'),'utf8'),' '+run+' ');
});


for(const existing of ['same','other','stale']) test(`独立新认领${existing}已有锁一律拒绝且不续接`,t=>{
 const c=setup(t),run='qiumi-a1234567-1791427263848';
 if(existing==='stale') c.stale('other');else c.run('lock-acquire',existing==='same'?run:'other');
 const owner=readFileSync(join(c.lock,'owner'),'utf8'),stamp=readFileSync(join(c.lock,'acquired_at'),'utf8');
 const r=c.run('lock-acquire-new',run);assert.notEqual(r.status,0);assert.match(r.stderr,/fresh acquisition.*existing lock/);
 assert.equal(readFileSync(join(c.lock,'owner'),'utf8'),owner);assert.equal(readFileSync(join(c.lock,'acquired_at'),'utf8'),stamp);assert.equal(c.actions(),'');
});
test('独立新认领只有原子空锁取得者拿到acquired回执',t=>{
 const c=setup(t),run='qiumi-a1234567-1791427263848';const first=c.run('lock-acquire-new',run);
 assert.equal(first.status,0,first.stderr);assert.match(first.stdout,/lock=acquired/);
 assert.notEqual(c.run('lock-acquire-new',run).status,0);assert.equal(c.actions(),'');
});

test('取消收尾owner的CRLF不能被文本换行转换冒认单LF',t=>{
 const c=setup(t),helper=new URL('../phone-lock-helper.py',import.meta.url).pathname,owner=join(c.dir,'owner');writeFileSync(owner,'run\r\n');
 const program=`import importlib.util,sys,types
s=importlib.util.spec_from_file_location('lock_helper',sys.argv[1]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m)
handlers={}
m.signal.signal=lambda sig,h:handlers.update({sig:h})
class Child:
 pid=123456789
 def wait(self,timeout):
  if timeout==0.1: handlers[m.signal.SIGTERM](m.signal.SIGTERM,None)
  return 0
m.subprocess.Popen=lambda *a,**k:Child()
m.os.killpg=lambda *a:None
m.subprocess.run=lambda *a,**k:types.SimpleNamespace(stdout='')
try: m.bounded_command([],9,sys.argv[2],'run')
except RuntimeError as e: assert 'owner preservation unproven' in str(e)
else: raise AssertionError('CRLF owner was accepted')
`;
 const r=spawnSync(python,['-c',program,helper,owner],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);
});


test('独立锁的人工核查标记阻止过期巡检擅自清场',t=>{
 const c=setup(t),run='qiumi-a1234567-1791427263848';assert.equal(c.run('lock-acquire-new',run).status,0);
 writeFileSync(join(c.lock,'acquired_at'),String(Math.floor(Date.now()/1000)-1900));
 const r=c.run('lock-reap');assert.equal(r.status,0,r.stderr);assert.match(r.stdout,/lock=preserved.*standalone-review-required/);
 assert.equal(readFileSync(join(c.lock,'owner'),'utf8').trim(),run);assert.equal(c.actions(),'');assert.ok(!existsSync(join(c.dir,'ssh.log')));
});
for(const suffix of ['','-a1']) test(`通用获取不能认领独立任务遗留锁${suffix}`,t=>{
 const c=setup(t),run='qiumi-a1234567-1791427263848';assert.equal(c.run('lock-acquire-new',run).status,0);
 writeFileSync(join(c.lock,'acquired_at'),String(Math.floor(Date.now()/1000)-1900));
 const r=c.run('lock-acquire',run+suffix);assert.notEqual(r.status,0);assert.match(r.stderr,/standalone lock requires verified cleanup/);
 assert.equal(readFileSync(join(c.lock,'owner'),'utf8').trim(),run);assert.equal(c.actions(),'');
});


for(const cmd of ['lock-release','lock-cleanup']) test(`通用${cmd}不能删除独立核查锁`,t=>{
 const c=setup(t),run='qiumi-a1234567-1791427263848';assert.equal(c.run('lock-acquire-new',run).status,0);
 writeFileSync(join(c.lock,'pid'),String(process.pid));
 const args=cmd==='lock-cleanup'?[cmd,run,String(process.pid)]:[cmd,run];
 assert.notEqual(c.run(...args).status,0);
 assert.equal(readFileSync(join(c.lock,'owner'),'utf8').trim(),run);assert.equal(c.actions(),'');
 assert.equal(c.run('lock-release-exact',run).status,0);assert.ok(!existsSync(c.lock));
});


for(const tail of ['\r\n','\n\n']) for(const command of ['lock-release-exact','close-app']) test(`原owner换行异常${JSON.stringify(tail)}拒绝${command}`,t=>{
 const c=setup(t),run='qiumi-a1234567-1791427263848';c.run('lock-acquire',run);writeFileSync(join(c.lock,'owner'),run+tail);
 const r=command==='close-app'?spawnSync('zsh',[script,'--profile','p1','--lock-owner',run,command],{env:c.env,encoding:'utf8'}):c.run(command,run);
 assert.notEqual(r.status,0);assert.equal(readFileSync(join(c.lock,'owner'),'utf8'),run+tail);assert.equal(c.actions(),'');
});


test('根正常退出但仍有活子进程时不能给出可信成功终态',t=>{
 const c=setup(t),helper=new URL('../phone-lock-helper.py',import.meta.url).pathname,owner=join(c.dir,'owner');writeFileSync(owner,'run\n');
 const program=`import importlib.util,sys,types
s=importlib.util.spec_from_file_location('lock_helper',sys.argv[1]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m)
m.signal.signal=lambda *a:None
class Child:
 pid=123456789
 def wait(self,timeout):return 0
m.subprocess.Popen=lambda *a,**k:Child()
m.subprocess.run=lambda *a,**k:types.SimpleNamespace(stdout='123456789 S\\n')
try:m.bounded_command([],9,sys.argv[2],'run')
except RuntimeError as e:assert 'live process group' in str(e)
except SystemExit as e:raise AssertionError('live child accepted termination '+str(e.code))
else:raise AssertionError('live child accepted as success')
`;
 const r=spawnSync(python,['-c',program,helper,owner],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);assert.equal(readFileSync(owner,'utf8'),'run\n');
});
test('标记独立锁的续租也必须原owner精确相等，不认attempt变体',t=>{
 const c=setup(t),run='qiumi-a1234567-1791427263848';c.run('lock-acquire-new',run);
 writeFileSync(join(c.lock,'owner'),run+'-a1-cleanup-1\n');const stamp=readFileSync(join(c.lock,'acquired_at'),'utf8');
 const r=c.run('lock-refresh',run);assert.notEqual(r.status,0);assert.equal(readFileSync(join(c.lock,'owner'),'utf8'),run+'-a1-cleanup-1\n');assert.equal(readFileSync(join(c.lock,'acquired_at'),'utf8'),stamp);assert.equal(c.actions(),'');
});

test('根正常退出后的ps查询超时立即失败，不进入重试等待',t=>{
 const c=setup(t),helper=new URL('../phone-lock-helper.py',import.meta.url).pathname,owner=join(c.dir,'owner');writeFileSync(owner,'run\n');
 const program=`import importlib.util,sys,types
s=importlib.util.spec_from_file_location('lock_helper',sys.argv[1]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m)
m.signal.signal=lambda *a:None
class Child:
 pid=123456789
 calls=0
 def wait(self,timeout):
  self.calls+=1
  if self.calls>1:raise AssertionError('query timeout swallowed')
  return 0
m.subprocess.Popen=lambda *a,**k:Child()
def unavailable(*a,**k):raise m.subprocess.TimeoutExpired('ps',2)
m.subprocess.run=unavailable
try:m.bounded_command([],9,sys.argv[2],'run')
except m.subprocess.TimeoutExpired:pass
except SystemExit as e:raise AssertionError('live child accepted termination '+str(e.code))
else:raise AssertionError('live child accepted as success')
`;
 const r=spawnSync(python,['-c',program,helper,owner],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);assert.equal(readFileSync(owner,'utf8'),'run\n');
});


test('运行合同预检读取安装目录全部三个文件哈希，不操作手机或锁',t=>{
 const c=setup(t),r=c.run('runtime-contract');assert.equal(r.status,0,r.stderr);const value=JSON.parse(r.stdout);
 assert.equal(value.contract_version,'standalone_account_read_v1');
 for(const name of ['douyin-phone-adb','phone-lock-lib.sh','phone-lock-helper.py']){
  const path=new URL('../'+name,import.meta.url).pathname;assert.equal(value.files[name].sha256,createHash('sha256').update(readFileSync(path)).digest('hex'));assert.equal(value.files[name].path,path);
 }
 assert.equal(c.actions(),'');assert.ok(!existsSync(c.lock));
});


test('独立运行释放锁后也不能再用同run认领或重做UI',t=>{
 const c=setup(t),run='qiumi-a1234567-1791427263848';assert.equal(c.run('lock-acquire-new',run).status,0);assert.equal(c.run('lock-release-exact',run).status,0);
 const second=c.run('lock-acquire-new',run);assert.notEqual(second.status,0);assert.match(second.stderr,/run already claimed/);assert.equal(c.actions(),'');assert.ok(!existsSync(c.lock));
});
test('旧无owner清理不能触碰独立核查锁或其前台',t=>{
 const c=setup(t),run='qiumi-a1234567-1791427263848';c.run('lock-acquire-new',run);const r=c.run('close-app');
 assert.notEqual(r.status,0);assert.match(r.stderr,/standalone lock requires explicit owner/);assert.equal(c.actions(),'');assert.equal(readFileSync(join(c.lock,'owner'),'utf8').trim(),run);
});
test('旧close-app全过程与新独立认领互斥，不能在旧动作未结束时认领',async t=>{
 const c=setup(t),run='qiumi-a1234567-1791427263848',adb=join(c.dir,'adb'),original=readFileSync(adb,'utf8');
 writeFileSync(adb,original.replace('case "$*" in','case "$*" in\n *"am force-stop"*) touch "$TEST_DIR/closing"; sleep 1; exit 0;;'),{mode:0o755});
 const p=spawn('zsh',[script,'--profile','p1','close-app'],{env:c.env,stdio:'ignore'});t.after(()=>p.kill('SIGKILL'));const ended=new Promise(resolve=>p.once('exit',code=>resolve(code)));
 await new Promise((resolve,reject)=>{const deadline=Date.now()+3000;const tick=()=>existsSync(join(c.dir,'closing'))?resolve():Date.now()>deadline?reject(Error('旧关闭未启动')):setTimeout(tick,10);tick();});
 const overlapping=c.run('lock-acquire-new',run);assert.notEqual(overlapping.status,0);assert.equal(await ended,0);assert.ok(!existsSync(c.lock));assert.equal(c.run('lock-acquire-new',run).status,0);
});

test('新认领部分写入失败不发布无标记锁，claim保留且不能重试',t=>{
 const c=setup(t),lib=new URL('../phone-lock-lib.sh',import.meta.url).pathname,helper=new URL('../phone-lock-helper.py',import.meta.url).pathname;
 const code=`source "$1"; PHONE_LOCK_HELPER="$2"; PYTHON_BIN="$3"; LOCK_ROOT="$TEST_DIR/tmp/locks"; LOCK_DIR="$LOCK_ROOT/SER1.lock"; SERIAL=SER1
 normalize_run_id(){ builtin print -r -- "$1"; }; require_run_id(){ :; }; die(){ builtin print -u2 -- "$*"; exit 1; }
 typeset -i writes=0
 print(){ (( writes+=1 )); (( writes != 2 )) || return 1; builtin print "$@"; }
 lock_acquire qiumi-a1234567-1791427263848 fresh`;
 const r=spawnSync('zsh',['-c',code,'test',lib,helper,python],{env:c.env,encoding:'utf8'});
 assert.notEqual(r.status,0);assert.ok(!existsSync(c.lock),'部分写入不能留下可被旧回收器认领的锁');
 assert.ok(existsSync(join(c.dir,'tmp','locks','standalone-claims','SER1','qiumi-a1234567-1791427263848')));
 assert.notEqual(c.run('lock-acquire-new','qiumi-a1234567-1791427263848').status,0);assert.equal(c.actions(),'');
});

test('unknown execution quarantine is exact-owner persistent across TTL and dead PID',t=>{
 const c=setup(t);assert.equal(c.run('lock-acquire','probe').status,0);
 assert.notEqual(c.run('lock-quarantine','another').status,0);assert.ok(!existsSync(join(c.lock,'standalone_review_required')));
 const q=c.run('lock-quarantine','probe');assert.equal(q.status,0,q.stderr);assert.match(q.stdout,/lock=quarantined owner=probe review_required=true/);
 c.stale('probe');writeFileSync(join(c.lock,'pid'),'99999999\n');
 assert.notEqual(c.run('lock-acquire','next-run').status,0);assert.notEqual(c.run('lock-release','probe').status,0);
 assert.match(c.run('lock-reap').stdout,/preserved.*review-required/);assert.equal(readFileSync(join(c.lock,'owner'),'utf8').trim(),'probe');assert.equal(c.actions(),'');
});

test('fresh independent lock is distinct from external quarantine even while its global host proof stays live',async t=>{
 const c=setup(t),run='live-protected-root',authority=await import('../standalone-skill-authority.mjs'),{digest}=await import('../runtime-definition.mjs');
 const id=n=>`${n.repeat(8)}-${n.repeat(4)}-4${n.repeat(3)}-8${n.repeat(3)}-${n.repeat(12)}`,home=realpathSync(c.dir),runDirectory=join(home,'run');mkdirSync(runDirectory,{mode:0o700});
 const p={protocol:'codex-exec-v1',task_id:id('1'),run_id:id('2'),task_run_id:id('3'),claimer:'fixture-direct-host',claimed_at:new Date().toISOString(),machine_id:'mmv',profile_sha256:'a'.repeat(64),scope_sha256:'b'.repeat(64),approved_keywords:['AI办公'],skill:{name:'douyin-leadgen-direct',version:'0.1.0',source_commit:'c'.repeat(40),path:'skill/SKILL.md',sha256:'d'.repeat(64)},company:{company_id:id('4'),tenant_id:id('5'),version:1,policy_id:'original'},run_binding:{run_binding_id:id('6'),workflow_id:id('7'),workflow_definition_version_id:id('8'),attempt_key:'a1',activities:{preflight:{reference_id:id('9'),activity_id:id('a'),activity_definition_version_id:id('b')}}}};
 const body={execution_mode:'agent',primary_host:'codex-exec-v1',standalone_skill:p,deployment:{source_commit:'e'.repeat(40)},run_identity:{tag:run},files:{}},frozen={...body,snapshot_sha256:digest(body)},paths=authority.standaloneHostProofPaths(frozen,{home});mkdirSync(paths.directory,{recursive:true,mode:0o700});writeFileSync(paths.proof_path,JSON.stringify(authority.createStandaloneHostProof({frozen,runDirectory})),{flag:'wx',mode:0o600});
 assert.equal(c.run('lock-acquire-new',run).status,0);assert.equal(existsSync(join(c.lock,'standalone_quarantined')),false);assert.equal(authority.standaloneLocalLockQuarantined(frozen,readdirSync(c.lock),readFileSync(join(c.lock,'standalone_review_required'),'utf8')),false);
 const quarantined=c.run('lock-quarantine',run);assert.equal(quarantined.status,0,quarantined.stderr);assert.equal(readFileSync(join(c.lock,'standalone_quarantined'),'utf8'),run+'\n');assert.equal(authority.readStandaloneHostProof({frozen,runDirectory,home}).process_identity.pid,process.pid);
 assert.equal(authority.standaloneLocalLockQuarantined(frozen,readdirSync(c.lock),readFileSync(join(c.lock,'standalone_review_required'),'utf8')),true);assert.equal(c.actions(),'');
});
test('wrong quarantine owner writes neither quarantine flag nor review marker',t=>{
 const c=setup(t);assert.equal(c.run('lock-acquire','exact-owner').status,0);assert.notEqual(c.run('lock-quarantine','other-owner').status,0);assert.equal(existsSync(join(c.lock,'standalone_quarantined')),false);assert.equal(existsSync(join(c.lock,'standalone_review_required')),false);assert.equal(c.actions(),'');
});
for(const kind of ['regular','directory','dangling-link'])test('partial standalone quarantine remains protected from old adoption and cleanup: '+kind,t=>{
 const c=setup(t);c.stale('partial-owner');writeFileSync(join(c.lock,'pid'),'99999999\n');const flag=join(c.lock,'standalone_quarantined');
 if(kind==='directory')mkdirSync(flag);else if(kind==='dangling-link')symlinkSync(join(c.dir,'missing-target'),flag);else writeFileSync(flag,'partial-owner\n');
 assert.notEqual(c.run('lock-acquire','next-owner').status,0);assert.notEqual(c.run('lock-release','partial-owner').status,0);assert.notEqual(c.run('lock-cleanup','partial-owner','99999999').status,0);assert.notEqual(c.run('close-app').status,0);assert.match(c.run('lock-reap').stdout,/preserved.*review-required/);assert.match(c.run('lock-status').stdout,/reclaimable=false/);assert.equal(c.actions(),'');
});

test('failed legacy marker persistence retains the already durable independent quarantine flag',t=>{
 const c=setup(t),run='partial-persist-owner';assert.equal(c.run('lock-acquire',run).status,0);mkdirSync(join(c.lock,'standalone_review_required'));
 const r=c.run('lock-quarantine',run);assert.notEqual(r.status,0);assert.match(r.stderr,/partial.*retain|partial.*protection/);assert.equal(readFileSync(join(c.lock,'standalone_quarantined'),'utf8'),run+'\n');assert.ok(existsSync(join(c.lock,'standalone_review_required')));
 assert.notEqual(c.run('lock-acquire','another').status,0);assert.notEqual(c.run('lock-cleanup',run,'99999999').status,0);assert.notEqual(c.run('close-app').status,0);assert.equal(c.actions(),'');
 assert.notEqual(c.run('lock-release-exact','wrong-owner').status,0);assert.equal(c.run('lock-release-exact',run).status,0);
});
test('quarantine persistence helper requires the inherited real device guard before writing either flag',t=>{
 const c=setup(t),run='guarded-owner';assert.equal(c.run('lock-acquire',run).status,0);
 const r=spawnSync(python,[new URL('../phone-lock-helper.py',import.meta.url).pathname,'persist-quarantine',c.lock,run],{env:c.env,encoding:'utf8'});assert.notEqual(r.status,0);assert.equal(existsSync(join(c.lock,'standalone_quarantined')),false);assert.equal(existsSync(join(c.lock,'standalone_review_required')),false);assert.equal(c.actions(),'');
});

test('persistent lock-root migration preserves the independent quarantine flag in both inventories',t=>{
 const c=setup(t),old=join(c.dir,'tmp','locks'),durable=join(realpathSync(c.dir),'durable-lock-root');mkdirSync(c.lock,{recursive:true});
 for(const name of ['owner','standalone_review_required','standalone_quarantined'])writeFileSync(join(c.lock,name),'quarantined-owner\n');writeFileSync(join(c.lock,'pid'),'99999999\n');writeFileSync(join(c.lock,'acquired_at'),'1\n');writeFileSync(join(old,'SER1.guard'),'');
 const migrated=spawnSync(python,[rootScript,'migrate',old,durable],{encoding:'utf8'});assert.equal(migrated.status,0,migrated.stderr);assert.equal(readFileSync(join(durable,'SER1.lock','standalone_quarantined'),'utf8'),'quarantined-owner\n');assert.equal(readFileSync(join(c.lock,'standalone_quarantined'),'utf8'),'quarantined-owner\n');
 const verified=spawnSync(python,[rootScript,'verify-review',old,durable],{encoding:'utf8'});assert.equal(verified.status,0,verified.stderr);assert.equal(c.actions(),'');
});
