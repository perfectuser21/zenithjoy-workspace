import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import fs from 'node:fs';

const entry = fileURLToPath(new URL('../resource-lease-tick.py', import.meta.url));
const run = 'fc452bac-83bc-4506-981f-a88ef45b6dee';
const owner = 'registered-' + run;
const now = 1800000000;
const sample = {schema:'resource-lease-tick/v1', task_id:'3bf06491-90c3-417e-a5dc-94c280aa8aaf',
  run_id:run, device_name:'X1', valid_until_ms:now*1000+90000};
const line = data => JSON.stringify(data)+'\n';

function fixture(t,serial='X1') {
  const dir = fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'lease-')));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const root=join(dir,'.local/share/zenithjoy/phone-locks');
  fs.mkdirSync(root,{recursive:true,mode:0o700});
  const marker=join(root,'.migration-complete.json');
  fs.writeFileSync(marker,line({schema_version:1,state:'complete',source_sha256:'a'.repeat(64),
    legacy_root:'/private/tmp/openclaw-phone/locks'}),{mode:0o600});
  const lock=join(root,serial+'.lock');
  fs.mkdirSync(lock,{mode:0o700});
  const stamp=join(lock,'acquired_at');
  const guard=join(root,serial+'.guard');
  fs.writeFileSync(guard,'',{mode:0o600});
  const claim=join(root,'standalone-claims',serial,owner);
  fs.mkdirSync(join(root,'standalone-claims',serial),{recursive:true,mode:0o700});
  for(const file of [claim,join(lock,'owner'),join(lock,'standalone_review_required')])
    fs.writeFileSync(file,owner+'\n',{mode:0o600});
  fs.writeFileSync(stamp,(now-1500)+'\n');
  function tick(data={...sample,device_name:serial},busy=false) {
    const script=`
import fcntl, pwd, runpy, sys, time, types
home, path, guard = sys.argv[1:]
pwd.getpwuid=lambda _:types.SimpleNamespace(pw_dir=home)
time.time=lambda: ${now}
if guard:
    f=open(guard,'r+')
    fcntl.flock(f,fcntl.LOCK_EX)
from pathlib import Path
native=Path.lstat
def mapped(self):
    if str(self)=='/private/tmp/openclaw-phone/locks/X1.guard':
        return native(Path(home)/'legacy.guard')
    return native(self)
Path.lstat=mapped
sys.argv=[path]
runpy.run_path(path,run_name='__main__')
`;
    const r=spawnSync('python3',['-I','-B','-c',script,dir,entry,busy?guard:''],
      {input:typeof data==='string'?data:line(data),encoding:'utf8',timeout:3000});
    assert.equal(r.status,0,r.stderr);
    assert.equal(r.stderr,'');
    const {status}=JSON.parse(r.stdout);
    assert.equal(r.stdout,line({status}));
    return status;
  }
  return {dir,root,lock,stamp,marker,guard,tick,claim};
}

test('持有十分钟后刷新原生锁，再次读回不改时间', t=>{
  const {tick,stamp,lock}=fixture(t);
  fs.writeFileSync(stamp,(now-599)+'\n');
  assert.equal(tick(),'held');
  assert.equal(fs.readFileSync(stamp,'utf8'),(now-599)+'\n');
  fs.writeFileSync(stamp,(now-600)+'\n');
  assert.equal(tick(),'renewed');
  assert.equal(fs.readFileSync(stamp,'utf8'),now+'\n');
  assert.equal(tick(),'held');
  assert.equal(fs.readFileSync(join(lock,'owner'),'utf8'),owner+'\n');
  fs.rmSync(lock,{recursive:true});
  assert.equal(tick(),'absent');
  assert.equal(fs.existsSync(lock),false);
});

test('输入、授权或互斥异常不写锁', t=>{
  const {tick,stamp}=fixture(t);
  assert.equal(tick(sample,true),'review');
  for(const data of [{...sample,valid_until_ms:now*1000},{...sample,task_id:'abc'},
    {...sample,device_name:'../X1'},{...sample,scope:'unknown'},{...sample,run_id:sample.task_id},
    line(sample)+line(sample),'{"schema":"bad",'+line(sample).slice(1), 'x'.repeat(5000)])
    assert.equal(tick(data),'review');
  assert.equal(fs.readFileSync(stamp,'utf8'),(now-1500)+'\n');
});

for (const [name,mutate] of Object.entries({
  otherGuard:({guard})=>fs.linkSync(guard,guard+'.unknown'),
  stale:({stamp})=>fs.writeFileSync(stamp,(now-1800)+'\n'),
  future:({stamp})=>fs.writeFileSync(stamp,(now+1)+'\n'),
  owner:({lock})=>fs.writeFileSync(join(lock,'owner'),owner+'-other\n'),
  review:({lock})=>fs.unlinkSync(join(lock,'standalone_review_required')),
  claim:({claim})=>fs.unlinkSync(claim),
  quarantine:({lock})=>fs.symlinkSync('missing',join(lock,'standalone_quarantined')),
  mode:({lock})=>fs.chmodSync(lock,0o777),
  unsafe:({stamp})=>fs.chmodSync(stamp,0o666),
  marker:({marker})=>fs.unlinkSync(marker),
  symlink:({stamp})=>{fs.renameSync(stamp,stamp+'.old');fs.symlinkSync(stamp+'.old',stamp);},
  hardlink:({stamp})=>fs.linkSync(stamp,stamp+'.alias'),
  guard:({guard})=>fs.unlinkSync(guard),
})) test('拒绝无效锁 '+name,t=>{
  const env=fixture(t);
  mutate(env);
  const before=fs.readFileSync(env.stamp,'utf8');
  assert.equal(env.tick(),'review');
  assert.equal(fs.readFileSync(env.stamp,'utf8'),before);
});

test('原生引导保留的旧 guard 同 inode 可续期', t=>{
  const {dir,tick,guard}=fixture(t);
  fs.linkSync(guard,join(dir,'legacy.guard'));
  assert.equal(tick(),'renewed');
});

test('规范 TCP 设备号可用，非规范格式拒绝', t=>{
  const {tick}=fixture(t,'127.0.0.1:15555');
  assert.equal(tick(),'renewed');
  for(const serial of ['01.0.0.1:1','1.2.3.4:65536','1.2.3.256:1','1.2.3.4:0'])
    assert.equal(tick({...sample,device_name:serial}),'review');
});

test('为原生受保护动作保留执行预算，允许错过两次 60 秒心跳', t=>{
  const {tick,stamp}=fixture(t);
  const source=fs.readFileSync(new URL('../douyin-phone-adb',import.meta.url),'utf8');
  const ttl=Number(source.match(/^LOCK_TTL_SECONDS=(\d+)$/m)[1]);
  const budget=Number(source.match(/_owner_age \+ (\d+) < LOCK_TTL_SECONDS/)[1]);
  const age=599+3*60;
  fs.writeFileSync(stamp,(now-age)+'\n');
  assert.equal(tick(),'renewed');
  assert.ok(now-Number(fs.readFileSync(stamp,'utf8'))+60+budget<ttl);
  fs.writeFileSync(stamp,(now-ttl+budget)+'\n');
  assert.equal(tick(),'renewed');
  assert.equal(fs.readFileSync(stamp,'utf8'),now+'\n');
});
