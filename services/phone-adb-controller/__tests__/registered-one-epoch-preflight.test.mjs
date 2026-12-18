import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {execFile,spawnSync} from 'node:child_process';
import {createServer} from 'node:net';
import {promisify} from 'node:util';
import {phoneLockFixtureEnv} from './helpers/phone-lock-fixture.mjs';

function fixture(t) {
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'registered-epoch-preflight-')));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  for(const name of ['douyin-phone-adb','phone-lock-lib.sh','phone-lock-helper.py']){
    fs.copyFileSync(new URL('../'+name,import.meta.url),path.join(dir,name));
  }
  const run=path.join(dir,randomUUID());
  fs.mkdirSync(run,{mode:0o700});
  const owner='registered-'+path.basename(run);
  const registry=path.join(dir,'registry.tsv'),trace=path.join(dir,'trace');
  fs.writeFileSync(registry,'fixture\tfixture-hardware\tFixture model\t1079\t1919\n');
  const write=(name,source)=>fs.writeFileSync(path.join(dir,name),source,{mode:0o700});
  write('adb-existing-route.py',"import os\nopen(os.environ['TRACE'],'a').write('route resolver\\n')\nprint(5045)\n");
  write('adb-managed-client.py',String.raw`#!/bin/sh
case "$3" in
  get-state) printf '%s\n' get-state >> "$TRACE"; printf 'device\n' ;;
  shell)
    if [ "$#" -eq 4 ]; then
      printf '%s\n' 'one managed shell' >> "$TRACE"
      [ "$EPOCH_ACTIVE" = 1 ] || exit 9
      [ "$EMPTY_ADB" != 1 ] || [ "$DOUYIN_REGISTERED_PREFLIGHT_RECOVERY" = 1 ] || exit 7
      [ "$EXPIRED" != 1 ] || sleep 3
      [ "$MALFORMED" != 1 ] || printf 'unframed\n'
      exec /bin/sh -c "$4"
    fi
    case "$4" in
      getprop) printf '%s\n' 'getprop model' >> "$TRACE"; printf 'Fixture model\n' ;;
      dumpsys)
        printf 'dumpsys %s\n' "$5" >> "$TRACE"
        if [ "$5" = telephony.registry ]; then printf '   mCallState=0\n'; else
           printf '   mCurrentFocus=Window{a u0 fixture.app/.Home}\n'; fi ;;
    esac ;;
  *) exit 8 ;;
esac
`);
  write('getprop',String.raw`#!/bin/sh
case "$1" in
  ro.serialno) printf '%s\n' "$HARDWARE" ;;
  ro.product.model) printf '%s\n' "$OBSERVED_MODEL" ;;
  *) exit 8 ;;
esac
`);
  write('dumpsys',String.raw`#!/bin/sh
case "$*" in
  telephony.registry) printf '%s\n' "$CALLS" ;;
  'window displays') printf '%s\n' "$WINDOW" ;;
  *) exit 8 ;;
esac
`);
  const env={PATH:dir+path.delimiter+process.env.PATH,NODE_TEST_CONTEXT:'child-v8',
    ...phoneLockFixtureEnv(registry,dir),DOUYIN_BYPASS_REPORT:'off',
    DOUYIN_PYTHON_BIN:spawnSync('which',['python3'],{encoding:'utf8'}).stdout.trim(),
    DOUYIN_REGISTERED_GUARD:'1',WFR_RUN_DIR:run,ZJ_ADB_HOST_CONFIG:path.join(dir,'published-policy.json'),
    TRACE:trace,HARDWARE:'fixture-hardware',OBSERVED_MODEL:'Fixture model',CALLS:'   mCallState=0',
    WINDOW:'   mCurrentFocus=Window{a u0 fixture.app/.Home}',EPOCH_ACTIVE:'1'};
  const invoke=(args,override={})=>{
    fs.writeFileSync(trace,'');
    const result=spawnSync('/bin/zsh',[path.join(dir,'douyin-phone-adb'),'--profile','fixture',...args],
      {env:{...env,...override},encoding:'utf8',timeout:8000});
    return {...result,trace:fs.readFileSync(trace,'utf8').trim().split('\n').filter(Boolean)};
  };
  const locked=invoke(['lock-acquire-new',owner]);
  assert.equal(locked.status,0,locked.stderr);
  assert.deepEqual(locked.trace,[]);
  const invokeAsync=(args,override={})=>promisify(execFile)('/bin/zsh',
    [path.join(dir,'douyin-phone-adb'),'--profile','fixture',...args],{env:{...env,...override},timeout:8000});
  return {dir,owner,invoke,invokeAsync};
}

test('注册 epoch 预检使用一个已验 transport 的只读 shell，原标准输出仍有效',t=>{
  const {owner,invoke}=fixture(t);
  const normal=invoke(['--lock-owner',owner,'preflight']);
  assert.equal(normal.status,0,normal.stderr);
  assert.deepEqual(normal.trace,['one managed shell']);
  assert.match(normal.stdout,/^state=device$/m);
  assert.match(normal.stdout,/^hardware_serial=fixture-hardware$/m);
  assert.match(normal.stdout,/^call_state=idle$/m);
  assert.match(normal.stdout,/^foreground=.*fixture\.app/m);
  const legacy=invoke(['--lock-owner',owner,'preflight'],{WFR_RUN_DIR:''});
  assert.equal(legacy.status,0,legacy.stderr);
  assert.deepEqual(legacy.trace,['route resolver','get-state','getprop model','dumpsys telephony.registry','dumpsys window']);
});

test('注册 epoch 预检错 owner、期限和原生身份不明时保持拒绝，不降级到多轮',t=>{
  const {owner,invoke}=fixture(t);
  for(const args of [['preflight'],['--lock-owner',owner+'-other','preflight']]){
    const result=invoke(args);
    assert.notEqual(result.status,0);
    assert.deepEqual(result.trace,[]);
  }
  for(const override of [{HARDWARE:'swapped-hardware'},{OBSERVED_MODEL:'Different model'},{EPOCH_ACTIVE:'0'},{MALFORMED:'1'}]){
    const result=invoke(['--lock-owner',owner,'preflight'],override);
    assert.notEqual(result.status,0,JSON.stringify(override));
    assert.deepEqual(result.trace,['one managed shell']);
    assert.equal(result.stdout,'');
  }
  const wrongRun=invoke(['--lock-owner',owner,'preflight'],{WFR_RUN_DIR:'/private/tmp/'+randomUUID()});
  assert.notEqual(wrongRun.status,0);
  assert.deepEqual(wrongRun.trace,[]);
  const expired=invoke(['--lock-owner',owner,'preflight'],{EXPIRED:'1',DOUYIN_GUARDED_COMMAND_TIMEOUT_SECONDS:'1'});
  assert.equal(expired.status,124,expired.stderr);
  assert.deepEqual(expired.trace,['one managed shell']);
  const status=invoke(['lock-status']);
  assert.match(status.stdout,new RegExp('^lock=held owner='+owner+' '));
});

test('只有注册云机预检的固定只读叶允许处理 ADB 空清单',t=>{
  const {owner,invoke}=fixture(t);
  const result=invoke(['--lock-owner',owner,'preflight'],{EMPTY_ADB:'1'});
  assert.equal(result.status,0,result.stderr);
  assert.deepEqual(result.trace,['one managed shell']);
  assert.match(result.stdout,/^state=device$/m);
  const checker=invoke(['checker-native-readback'],{EMPTY_ADB:'1',DOUYIN_CHECKER_NATIVE_READBACK:'1'});
  assert.notEqual(checker.status,0);
  assert.deepEqual(checker.trace,['one managed shell']);
});

test('注册预检经过原 Zsh、managed client、真实 ADB 分帧和单次恢复日志后才能读手机',async t=>{
  const {dir,owner,invokeAsync}=fixture(t),requests=[],serial='127.0.0.1:15555';
  let inventory='',connectReply='connected to '+serial;
  const server=createServer(client=>{
    let buffer=Buffer.alloc(0);
    client.on('data',chunk=>{
      buffer=Buffer.concat([buffer,chunk]);
      if(buffer.length<4)return;
      const length=Number.parseInt(buffer.subarray(0,4).toString(),16);
      if(buffer.length!==4+length)return;
      const service=buffer.subarray(4).toString();
      requests.push(service);
      const responses={'host:version':'0029','host:devices':inventory,'host:devices-l':inventory,['host:connect:'+serial]:connectReply};
      if(service==='host:connect:'+serial&&connectReply==='connected to '+serial)inventory=serial+'\tdevice\n';
      const body=responses[service];
      client.end('OKAY'+Buffer.byteLength(body).toString(16).padStart(4,'0')+body);
    });
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const endpoint='tcp:127.0.0.1:'+server.address().port;
  for(const name of ['adb-managed-client.py','adb-existing-route.py']){
    fs.copyFileSync(new URL('../'+name,import.meta.url),path.join(dir,name));
  }
  const executable=path.join(dir,'fake-adb'),proof=path.join(dir,'leaf');
  fs.writeFileSync(executable,`#!/bin/sh
if [ "$1" = version ]; then
  printf '%s\\n' 'Android Debug Bridge version 1.0.41'
  exit 0
fi
[ "$6" = ${serial} ] || exit 8
printf '%s\\n' leaf >> ${proof}
printf '%s\\n' ZJ_READBACK_SERIAL fixture-hardware ZJ_READBACK_MODEL 'Fixture model' ZJ_READBACK_CALLS 'mCallState=0' ZJ_READBACK_WINDOWS 'mCurrentFocus=fixture.app/.Home' ZJ_READBACK_END
`,{mode:0o700});
  fs.writeFileSync(path.join(dir,'published-policy.json'),JSON.stringify({schema_version:2,endpoint,host_id:'mmv',transport:'tcp',
    forbidden_ports:[],adb_bin:executable,adb_realpath:executable}),{mode:0o600});
  const recovery=path.join(dir,'recovery.mjs'),realModule=new URL('../device-epoch-fence-transport.mjs',import.meta.url).href;
  const verifierModule=new URL('../device-epoch-fence-files.mjs',import.meta.url).href;
  fs.writeFileSync(recovery,`
import {hostOperation} from ${JSON.stringify(realModule)};
import {recoverRegisteredPreflightRoute} from ${JSON.stringify(verifierModule)};
import {mkdtempSync} from 'node:fs';
import {join} from 'node:path';
const [runDirectory,endpoint,serial]=process.argv.slice(2),scope={endpoint,serial};
const lease_until=new Date(Date.now()+10000).toISOString();
const emptyInventory=await hostOperation({operation:'inventory',scope,directory:mkdtempSync(join(runDirectory,'fixture-observation-')),
 readAuthority:async()=>({scope,authorized_action:'inventory',lease_until})});
try{
  await recoverRegisteredPreflightRoute({runDirectory,scope,deadlineMs:Date.now()+5000,emptyInventory,readAuthority:async()=>lease_until});
}catch(error){
  process.stderr.write(error.code+String.fromCharCode(10));
  process.exitCode=2;
}
`);
  // Replace only installation/Brain authority with the isolated fixture. The
  // actual client still discovers, verifies and executes the exact native leaf.
  fs.writeFileSync(path.join(dir,'adb-host-instance-policy.py'),`
import os, subprocess
from pathlib import Path
def read_instance_policy(*args): pass
def verify_binary(*args): pass
def adb_environment(*args): return {"PATH":"/usr/bin:/bin"}
def authorize_epoch(policy, serial, run_dir, *, registered_preflight=False):
    if registered_preflight:
        os.fstat(int(os.environ["DOUYIN_LOCK_GUARD_FD"]))
        result = subprocess.run([${JSON.stringify(process.execPath)}, ${JSON.stringify(recovery)}, run_dir, policy["endpoint"], ${JSON.stringify(serial)}], capture_output=True)
        if result.returncode != 0:
            raise ValueError("ADB_INSTANCE_VERIFIER_"+result.stderr.decode().strip())
    return {"adb_serial":${JSON.stringify(serial)}}
`,{mode:0o600});
  const args=['--lock-owner',owner,'preflight'];
  const result=await invokeAsync(args);
  assert.match(result.stdout,/^state=device$/m);
  assert.equal(fs.readFileSync(proof,'utf8'),'leaf\n');
  assert.equal(requests.filter(q=>q==='host:connect:'+serial).length,1);
  assert.equal(requests.filter(q=>q==='host:devices-l').length,1);
  await invokeAsync(args);
  assert.equal(requests.filter(q=>q==='host:connect:'+serial).length,1);
  inventory='';
  connectReply='cannot connect to '+serial;
  await assert.rejects(invokeAsync(args),error=>{
    assert.match(error.stderr,/ADB_INSTANCE_VERIFIER_EPOCH_LIVE_ROUTES/);
    assert.doesNotMatch(error.stderr,/EPOCH_PREFLIGHT_RECOVERY_FAILED/);
    return true;
  });
  assert.equal(requests.filter(q=>q==='host:connect:'+serial).length,1);
  assert.equal(fs.readFileSync(proof,'utf8'),'leaf\nleaf\n');
});
