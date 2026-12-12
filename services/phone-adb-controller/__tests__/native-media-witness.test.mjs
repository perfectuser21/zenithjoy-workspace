import {test, before, after} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {chmodSync,statSync,mkdtempSync, realpathSync, readFileSync, rmSync, writeFileSync, symlinkSync, linkSync, openSync, closeSync, copyFileSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {witnessRecording} from '../native-media-witness.mjs';

const mac = {skip:process.platform!=='darwin'};
const sha = file=>createHash('sha256').update(readFileSync(file)).digest('hex');
let root,route;
before(()=>{
  root=realpathSync(mkdtempSync(join(tmpdir(),'media witness-')));
  const command=join(root,'writer');
  if (!mac.skip) execFileSync('/usr/bin/clang',['-x','c','-','-o',command],{input:`
    #include <unistd.h>
    #include <time.h>
    #include <stdint.h>
    #include <sys/stat.h>
    #include <fcntl.h>
    #include <stdlib.h>
    int main(void) {
      int f=open(getenv("FILE"), O_CREAT|O_EXCL|O_WRONLY, 0600);
      if(f<0) return 2;
      if(getenv("LARGE")) ftruncate(f, 33*1024*1024);
      // 使用绝对节拍，避免 40 次相对睡眠在繁忙的 CI 主机上累积调度延迟。
      uint64_t start=clock_gettime_nsec_np(CLOCK_MONOTONIC);
      for(int i=0;i<40;i++) {
        if(!i || !getenv("STATIC")) write(f, "abcdef", 6);
        uint64_t next=start+(i+1)*50000000ULL;
        uint64_t now=clock_gettime_nsec_np(CLOCK_MONOTONIC);
        if(next>now) usleep((useconds_t)((next-now)/1000));
      }
      if(getenv("IDLE")) sleep(4);
      if(getenv("SHIFT")) usleep(210000);
      close(f);
      if(getenv("TAIL")) {
        sleep(1);
        if(getenv("REWRITE")) {
          chmod(getenv("FILE"),0600);
          int second=open(getenv("FILE"),O_WRONLY);
          write(second,"x",1);
          close(second);
        }
        sleep(1);
      }
      return getenv("BAD") ? 17 : 0;
    }`});
  route={command,sha256:mac.skip?'a'.repeat(64):sha(command),args:['-s','device','--audio-source=playback'],
    env:{ADB:'/test/adb',ADB_SERVER_SOCKET:'tcp:127.0.0.1:1234',SCRCPY_SERVER_PATH:'/test/server',DYLD_LIBRARY_PATH:'/test/lib'}};
});
after(()=>rmSync(root,{recursive:true,force:true}));

function setup(){
  const media=join(mkdtempSync(join(root,'case-')),'test.mkv');
  return {media,route,seconds:2,startedMs:Date.now(),deadline:Date.now()+8000};
}
function writer(t,opts,{env={},args=[],serial='device',command=route.command,record=opts.media}={}){
  const child=spawn(command,['--record',record,'--audio-source=playback','--serial='+serial,'--no-window',
    '--time-limit='+opts.seconds,'--max-fps=15',...args],{env:{...route.env,FILE:opts.media,...env},argv0:route.command});
  t.after(()=>{if(child.exitCode===null && !child.signalCode) child.kill();});
  return child;
}

test('截止和取消不启动录制',async()=>{
  const opts=setup();
  await assert.rejects(witnessRecording({...opts,deadline:Date.now()-1}),/DEADLINE/);
  await assert.rejects(witnessRecording({...opts,signal:AbortSignal.abort()}),/ABORT/);
  assert.equal(existsSync(opts.media),false);
});

test('观察独立进程持有写句柄并正常退出，返回同一原件摘要',mac,async t=>{
  const opts=setup();
  const pending=witnessRecording(opts);
  const child=writer(t,opts);
  const result=await pending;
  assert.equal(child.exitCode,0);
  assert.equal(result.sha256,sha(opts.media));
  assert.equal(result.bytes,240);
  assert.ok(result.samples>=2 && result.elapsedMs>=1900);
  assert.deepEqual(Object.keys(result).sort(),['bytes','elapsedMs','samples','sha256']);
});

test('拒绝已有文件和悬空链接',mac,async()=>{
  for(const create of [p=>writeFileSync(p,'old'),p=>symlinkSync(p+'.missing',p)]){
    const opts=setup();
    create(opts.media);
    await assert.rejects(witnessRecording(opts),/EXISTS/);
  }
});

test('等待文件时原截止和取消仍生效',mac,async()=>{
  await assert.rejects(witnessRecording({...setup(),deadline:Date.now()+200}),/DEADLINE/);
  await assert.rejects(witnessRecording({...setup(),signal:AbortSignal.timeout(200)}),/ABORT/);
});

for(const [name,config,reason] of [
  ['设备错误',{serial:'other'},/ARGS/],
  ['录制路径错误',{record:'/test/elsewhere.mkv'},/ARGS/],
  ['重复音源',{args:['--audio-source=mic']},/ARGS/],
  ['摄像头',{args:['--video-source=camera']},/ARGS/],
  ['ADB 服务错误',{env:{ADB_SERVER_SOCKET:'tcp:127.0.0.1:2345'}},/ENV/],
  ['录制时长冲突',{args:['--time-limit=300']},/ARGS/],
  ['超出大小',{env:{LARGE:'1'}},/SIZE/],
  ['无持续增长',{env:{STATIC:'1'}},/GROWTH/],
  ['进程异常退出',{env:{BAD:'1'}},/EXIT/],
]){
  test('拒绝'+name,mac,async t=>{
    const opts=setup();
    const pending=witnessRecording(opts);
    writer(t,opts,config);
    await assert.rejects(pending,reason);
  });
}
test('核验二进制和内核实际可执行路径',mac,async t=>{
  const opts=setup();
  await assert.rejects(witnessRecording({...opts,route:{...route,sha256:'0'.repeat(64)}}),/BINARY/);
  const command=join(root,'copy');
  copyFileSync(route.command,command);
  const pending=witnessRecording(opts);
  writer(t,opts,{command});
  await assert.rejects(pending,/BINARY/);
});

for(const mode of ['双写','硬链接','替换']){
  test('拒绝'+mode,mac,async t=>{
    const opts=setup();
    const pending=witnessRecording(opts);
    writer(t,opts);
    const rejected=assert.rejects(pending,/WRITER|FILE/);
    await wait(mode==='双写'?40:650);
    if(mode==='双写'){
      const fd=openSync(opts.media,'a');
      t.after(()=>closeSync(fd));
    }else if(mode==='硬链接') linkSync(opts.media,opts.media+'.link');
    else {
      rmSync(opts.media);
      writeFileSync(opts.media,'replacement');
    }
    await rejected;
  });
}

test('取消只结束观察，写入者由调用方管理',mac,async t=>{
  const opts=setup();
  const pending=witnessRecording({...opts,signal:AbortSignal.timeout(650)});
  const child=writer(t,opts);
  await assert.rejects(pending,/ABORT/);
  assert.equal(child.exitCode,null);
  assert.equal(child.signalCode,null);
  assert.ok(existsSync(opts.media));
});

for(const [name,env] of [['关闭后延迟两秒退出',{}],['错开采样周期关闭',{SHIFT:'1'}]]){
  test(name,mac,async t=>{
    const opts=setup();
    const pending=witnessRecording(opts);
    const child=writer(t,opts,{env:{TAIL:'1',...env}});
    const result=await pending;
    assert.equal(child.exitCode,0);
    assert.equal(result.sha256,sha(opts.media));
    assert.ok(result.elapsedMs>=3900);
  });
}
for(const [name,env,reason] of [
  ['关闭后同一文件被改写',{REWRITE:'1'},/FILE/],
  ['关闭后延迟异常退出',{BAD:'1'},/EXIT/],
]){
  test(name,mac,async t=>{
    const opts=setup();
    const pending=witnessRecording(opts);
    writer(t,opts,{env:{TAIL:'1',...env}});
    await assert.rejects(pending,reason);
  });
}

test('只读原件阻止采样间短暂改写，原写入者继续正常写入',mac,async t=>{
  const opts=setup();
  const pending=witnessRecording(opts);
  writer(t,opts);
  await wait(950);
  const mode=statSync(opts.media).mode&0o777;
  const result=await pending;
  assert.equal(mode,0o400);
  assert.throws(()=>writeFileSync(opts.media,'x',{flag:'r+'}),{code:'EACCES'});
  assert.equal(result.bytes,240);
});

test('采样间短暂恢复写权限、写入并改回只读仍被拒绝',mac,async t=>{
  const opts=setup();
  const pending=witnessRecording(opts);
  writer(t,opts);
  const rejected=assert.rejects(pending,/FILE/);
  await wait(1000);
  chmodSync(opts.media,0o600);
  writeFileSync(opts.media,'x',{flag:'r+'});
  chmodSync(opts.media,0o400);
  await rejected;
});

test('仅持有写句柄不计入有效录制时间',mac,async t=>{
  const opts={...setup(),seconds:5,deadline:Date.now()+15000};
  const pending=witnessRecording(opts);
  writer(t,opts,{env:{IDLE:'1'}});
  await assert.rejects(pending,/DURATION/);
});

test('实际观察时间不足，等待与关文件清理不能补齐',mac,async t=>{
  const opts={...setup(),seconds:10,deadline:Date.now()+15000,startedMs:Date.now()-10000};
  const pending=witnessRecording(opts);
  writer(t,opts,{env:{TAIL:'1'}});
  await assert.rejects(pending,/DURATION/);
});

test('观察器就绪仅回调一次，已存在的原件不触发回调',mac,async t=>{
  const opts=setup();
  let count=0;
  const onReady=async()=>{
    count++;
    assert.equal(existsSync(opts.media),false);
    writer(t,opts);
  };
  await witnessRecording({...opts,onReady});
  await assert.rejects(witnessRecording({...opts,onReady}),/EXISTS/);
  assert.equal(count,1);
});

test('二进制校验失败不通知，异步就绪回调失败立即关闭观察器',mac,async()=>{
  const opts=setup();
  let count=0;
  const onReady=async()=>{count++;throw Error('private');};
  await assert.rejects(witnessRecording({...opts,route:{...route,sha256:'0'.repeat(64)},onReady}),/BINARY/);
  assert.equal(count,0);
  await assert.rejects(witnessRecording({...opts,onReady}),/NATIVE_MEDIA_WITNESS_READY$/);
  assert.equal(count,1);
  assert.equal(existsSync(opts.media),false);
});
