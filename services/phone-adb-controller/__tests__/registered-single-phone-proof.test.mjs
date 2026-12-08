import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {phoneLockFixtureEnv} from './helpers/phone-lock-fixture.mjs';

const locator = '127.0.0.1:15555';
const python = spawnSync('which',['python3'],{encoding:'utf8'}).stdout.trim();

function controllerFixture(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'registered-single-phone-proof-')));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  for(const name of ['douyin-phone-adb','phone-lock-lib.sh','phone-lock-helper.py']){
    fs.copyFileSync(new URL('../'+name,import.meta.url),path.join(dir,name));
  }
  const run=path.join(dir,randomUUID()),owner='registered-'+path.basename(run);
  fs.mkdirSync(run,{mode:0o700});
  const registry=path.join(dir,'registry'),trace=path.join(dir,'trace');
  const put=(name,raw)=>fs.writeFileSync(path.join(dir,name),raw,{mode:0o700});
  put('registry','fixture\tfixture-hardware\tFixture model\t15\t15\n');
  put('adb-existing-route.py',"import os\nopen(os.environ['TRACE'],'a').write('resolver\\n')\nprint(5045)\n");
  put('adb-managed-client.py',String.raw`#!/bin/sh
case "$3" in
  get-state) printf 'state\n' >> "$TRACE"; printf 'device\n' ;;
  exec-out)
    printf 'screenshot\n' >> "$TRACE"
    [ "$LIVE_DEVICE" = 1 ] || exit 9
    exec "$DOUYIN_PYTHON_BIN" -c 'import struct,sys,zlib
def chunk(t,b):
    return struct.pack("!I",len(b)) + t + b + struct.pack("!I",zlib.crc32(t+b))
sys.stdout.buffer.write(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR",struct.pack("!IIBBBBB",16,16,8,2,0,0,0)) + chunk(b"IDAT",zlib.compress(bytes(16*49))) + chunk(b"IEND",b""))' ;;
  shell)
    if [ "$4" = settings ]; then
      printf '%s\n' "$4 $5 $6 $7" >> "$TRACE"
      [ "$LIVE_DEVICE" = 1 ] || exit 9
      printf '%s\r\n' 'fixture.ime/.Input'
      [ -z "$IME_READ_EXIT" ] || exit "$IME_READ_EXIT"
    elif [ "$4" = -T ]; then
      printf 'tree\n' >> "$TRACE"
      [ "$LIVE_DEVICE" = 1 ] || exit 9
      nonce=$(printf '%s' "$5" | sed -n "s/^.*nonce='\([A-Za-z0-9]*\)';.*$/\1/p" | head -1)
      xml='<hierarchy><node package="com.ss.android.ugc.aweme" class="android.widget.TextView"/></hierarchy>'
      printf 'ZJ_UI_V1 %s 0 %s 0\n%s\nZJ_UI_END %s\n' "$nonce" "$(printf '%s' "$xml" | wc -c | tr -d ' ')" "$xml" "$nonce"
    else
      printf '%s\n' "$5" >> "$TRACE"
      [ "$LIVE_DEVICE" = 1 ] || exit 9
      case "$5" in keyevent|tap) printf 'dispatched\n' >> "$TRACE" ;; esac
    fi ;;
  *) exit 8 ;;
esac
`);
  const env={...phoneLockFixtureEnv(registry,dir),DOUYIN_BYPASS_REPORT:'off',DOUYIN_PYTHON_BIN:python,
    DOUYIN_REGISTERED_GUARD:'1',WFR_RUN_DIR:run,ZJ_ADB_HOST_CONFIG:path.join(dir,'policy.json'),
    DOUYIN_MANAGED_NATIVE_UI:'1',DOUYIN_MANAGED_PNG_CAPTURE:'1',
    WFR_REGISTERED_ADB_LOCATOR:locator,TRACE:trace,LIVE_DEVICE:'1'};
  const invoke=(args,override={})=>{
    fs.writeFileSync(trace,'');
    const result=spawnSync('/bin/zsh',[path.join(dir,'douyin-phone-adb'),'--profile','fixture',...args],
      {env:{...process.env,...env,...override},encoding:'utf8',timeout:12000});
    return {...result,trace:fs.readFileSync(trace,'utf8').trim().split('\n').filter(Boolean)};
  };
  const held=invoke(['lock-acquire-new',owner]);
  assert.equal(held.status,0,held.stderr);
  return {invoke,owner};
}

const surfaces=[
  {name:'原生树',args:['ui-tree-once','leaf-tree'],leaf:['tree']},
  {name:'原生截图',args:['snapshot-evidence','leaf-shot'],leaf:['screenshot']},
  {name:'普通坐标导航',args:['tap','2','3'],leaf:['tap','dispatched']},
  {name:'返回',args:['back'],leaf:['keyevent','dispatched']},
];
for(const {name,args,leaf} of surfaces) test(`真实锁内${name}只有一条已验证 ADB 操作`,t=>{
  const {invoke,owner}=controllerFixture(t);
  const action=invoke(['--lock-owner',owner,...args]);
  assert.equal(action.status,0,action.stderr);
  assert.deepEqual(action.trace,leaf);
});

test('读取当前输入法只让实际 settings 命令进入受管客户端',t=>{
  const {invoke,owner}=controllerFixture(t);
  const args=['--lock-owner',owner,'input-ime-observe'];
  const command='settings get secure default_input_method';
  const observed=invoke(args);
  assert.equal(observed.status,0,observed.stderr);
  assert.match(observed.stdout,/^ime_current=fixture\.ime\/\.Input$/m);
  assert.deepEqual(observed.trace,[command]);
  const offline=invoke(args,{LIVE_DEVICE:'0'});
  assert.notEqual(offline.status,0);
  assert.doesNotMatch(offline.stdout,/ime_current=/);
  assert.deepEqual(offline.trace,[command]);
  const unbound=invoke(args,{WFR_REGISTERED_ADB_LOCATOR:''});
  assert.equal(unbound.status,0,unbound.stderr);
  assert.deepEqual(unbound.trace,['resolver','state',command]);
  const foreign=invoke(['--lock-owner',owner+'-foreign','input-ime-observe']);
  assert.notEqual(foreign.status,0);
  assert.deepEqual(foreign.trace,[]);
});

test('受管客户端返回有效输入法名称后异常退出，保留退出码且不给读数回执',t=>{
  const {invoke,owner}=controllerFixture(t);
  const failure=invoke(['--lock-owner',owner,'input-ime-observe'],{IME_READ_EXIT:'17'});
  assert.equal(failure.status,17,failure.stderr);
  assert.doesNotMatch(failure.stdout,/ime_current=/);
  assert.deepEqual(failure.trace,['settings get secure default_input_method']);
});

test('无候选仍核原路由，错锁和断线均无真实手势',t=>{
  const {invoke,owner}=controllerFixture(t);
  const legacy=invoke(['--lock-owner',owner,'back'],{WFR_REGISTERED_ADB_LOCATOR:''});
  assert.equal(legacy.status,0,legacy.stderr);
  assert.deepEqual(legacy.trace,['resolver','state','keyevent','dispatched']);
  const foreign=invoke(['--lock-owner',owner+'-foreign','tap','2','3']);
  assert.notEqual(foreign.status,0);
  assert.deepEqual(foreign.trace,[]);
  const offline=invoke(['--lock-owner',owner,'tap','2','3'],{LIVE_DEVICE:'0'});
  assert.notEqual(offline.status,0);
  assert.deepEqual(offline.trace,['tap']);
});

const client = new URL('../adb-managed-client.py',import.meta.url).pathname;
const clientFixture = String.raw`
import os, sys, types
from pathlib import Path
from runpy import run_path

module = run_path(sys.argv[1])
g = module["main"].__globals__
mode, locator, *command = sys.argv[2:]
port = 5045
policy = {"schema_version":2, "transport":"tcp", "port":port,
          "endpoint":f"tcp:127.0.0.1:{port}", "adb_bin":"/bin/echo", "adb_realpath":"/bin/echo"}
os.environ["WFR_RUN_DIR"] = "/test/fixture-run"
os.environ["DOUYIN_REGISTERED_GUARD"] = "1"
os.environ["WFR_REGISTERED_ADB_LOCATOR"] = locator
def select(serial, endpoint):
    print("route " + serial, flush=True)
    if mode == "forbidden": raise ValueError("ADB_HOST_EXTRA_SERVER")
    if mode == "offline": raise ValueError("ADB_ROUTE_TARGET_OFFLINE")
    if serial != "127.0.0.1:15555": raise ValueError("ADB_ROUTE_TARGET_UNAVAILABLE")
    return port
def inventory(_):
    print("inventory", flush=True)
    return {"devices":[{"serial":"127.0.0.1:15555","state":"device"}]}
def authority(policy, serial, run_dir):
    assert serial == "fixture-hardware" and run_dir == "/test/fixture-run"
    print("verify original hardware and owner", flush=True)
    if mode in ("wrong-hardware","lost-lock","policy-drift"):
        raise ValueError(mode)
    if mode == "unknown-locator": return {}
    return {"adb_serial":"127.0.0.1:15556" if mode == "swapped" else "127.0.0.1:15555"}
instance=types.SimpleNamespace(verify_binary=lambda policy:None, adb_environment=lambda env:dict(env),
                               authorize_epoch=authority)
g["policy_path"]=lambda:"/test/fixture-policy"
g["route_module"]=lambda:types.SimpleNamespace(read_host_policy=lambda:policy,
    instance_module=lambda:instance, select_route=select, inspect_managed_host=inventory)
g["client_version"]=lambda binary,**opts: print("protocol",flush=True)
try:
    g["main"](["-s","fixture-hardware",*command])
except ValueError as e:
    print(str(e),file=sys.stderr)
    sys.exit(2)
`;

function runClient(mode, hint=locator, command=['shell','input','tap','2','3']) {
  const env={PATH:process.env.PATH,PYTHONDONTWRITEBYTECODE:'1'};
  const r=spawnSync(python,['-c',clientFixture,client,mode,hint,...command],{encoding:'utf8',env,timeout:6000});
  return {...r,trace:r.stdout.trim().split('\n').filter(Boolean)};
}

test('正式受管客户端在每个真实操作前用冻结候选查路由，再验证原硬件与锁',()=>{
  const result=runClient('ok');
  assert.equal(result.status,0,result.stderr);
  assert.deepEqual(result.trace,[
    'route '+locator, 'protocol', 'verify original hardware and owner',
    '-H 127.0.0.1 -P 5045 -s '+locator+' shell input tap 2 3',
  ]);
});

test('受管输入法读数在一轮硬件和租约核验后才执行冻结设备上的 settings',()=>{
  const command=['shell','settings','get','secure','default_input_method'];
  const allowed=runClient('ok',locator,command);
  assert.equal(allowed.status,0,allowed.stderr);
  assert.deepEqual(allowed.trace,['route '+locator,'protocol','verify original hardware and owner',
    '-H 127.0.0.1 -P 5045 -s '+locator+' '+command.join(' ')]);
  for(const mode of ['wrong-hardware','lost-lock','swapped','policy-drift']){
    const denied=runClient(mode,locator,command);
    assert.equal(denied.status,2,mode);
    assert.deepEqual(denied.trace,['route '+locator,'protocol','verify original hardware and owner']);
  }
});

test('正式受管客户端拒绝错误候选、断线、额外路由、换硬件、失锁及策略漂移',()=>{
  for(const mode of ['offline','forbidden','wrong-hardware','lost-lock','policy-drift','swapped','unknown-locator']){
    const result=runClient(mode);
    assert.equal(result.status,2,mode);
    assert.doesNotMatch(result.trace.join('\n'),/^-H /m);
    assert.equal(result.trace.filter(line=>line==='verify original hardware and owner').length,
      ['offline','forbidden'].includes(mode)?0:1);
  }
  for(const candidate of ['127.0.0.1:15556','127.0.0.1:65536','wrong:15555']){
    const result=runClient('ok',candidate);
    assert.equal(result.status,2,candidate);
    assert.doesNotMatch(result.trace.join('\n'),/^inventory$|^-H /m);
  }
});
