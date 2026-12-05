import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { deflateSync } from 'node:zlib';
import { phoneLockFixtureEnv } from './helpers/phone-lock-fixture.mjs';

function png(width, height) {
  const int = number => {
    const bytes = Buffer.alloc(4);
    bytes.writeUInt32BE(number);
    return bytes;
  };
  const chunk = (type, payload) => {
    const body = Buffer.concat([Buffer.from(type), payload]);
    let crc = 0xffffffff;
    for (const byte of body) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    return Buffer.concat([int(payload.length), body, int((crc ^ 0xffffffff) >>> 0)]);
  };
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', Buffer.concat([int(width), int(height), Buffer.from([8, 2, 0, 0, 0])])),
    chunk('IDAT', deflateSync(Buffer.alloc((width * 3 + 1) * height))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'managed-png-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const name of ['douyin-phone-adb', 'phone-lock-lib.sh', 'phone-lock-helper.py']) {
    fs.copyFileSync(new URL('../'+name, import.meta.url), path.join(dir,name));
  }
  const root = path.join(dir, 'phone');
  const lock = path.join(root, 'locks', 'fixture-hardware.lock');
  fs.mkdirSync(lock, { recursive: true });
  fs.writeFileSync(path.join(lock,'owner'), 'fixture-owner\n');
  fs.writeFileSync(path.join(lock,'acquired_at'), String(Math.floor(Date.now()/1000))+'\n');
  const put = (name,data,mode=0o600) => {
    const file = path.join(dir,name);
    fs.writeFileSync(file,data,{ mode });
    return file;
  };
  const registry = put('registry.tsv','fixture\tfixture-hardware\tFixture\t2\t1\n');
  const trace = put('calls','');
  const original = png(3,2);
  const rotated = png(2,3);
  const various = {
    good: put('good.png', original), rotated: put('rotated.png',rotated),
    wrong: put('wrong.png',png(4,2)), truncated: put('short.png',original.subarray(0,-7)),
    corrupt: put('bad.png',Buffer.concat([original.subarray(0,original.length-17),Buffer.from([0xff]),original.subarray(-16)])),
    extra: put('extra.png',Buffer.concat([original, original.subarray(-12)])),
    empty: put('empty.png',''),
  };
  put('adb-existing-route.py','print(5045)\n');
  const adb = put('adb-managed-client.py', String.raw`#!/bin/sh
echo "$*" >> "$SNAP_TRACE"
[ "$1" = '-s' ] && [ "$2" = fixture-hardware ] || exit 7
shift 2
case "$*" in
  get-state) echo device ;;
  'shell input tap 1 1') exit 0 ;;
  'shell screencap -p '*) exit 0 ;;
  'pull '*) cp "$SNAP_INPUT" "$3" ;;
  'exec-out screencap -p')
    if [ -e "$SNAP_OUTPUT" ] || [ -e "$SNAP_JPEG" ]; then exit 9; fi
    cat "$SNAP_INPUT"
    [ -z "$SNAP_DELAY" ] || sleep "$SNAP_DELAY"
    exit "$SNAP_EXIT" ;;
  *) exit 8 ;;
esac
`,0o700);
  const sips = put('sips', String.raw`#!/bin/sh
[ "$FIXTURE_JPEG_FAIL" != 1 ] || exit 7
for jpg; do :; done
printf 'jpeg copy' > "$jpg"
`,0o700);
  const env = {
    PATH: process.env.PATH, HOME: dir, NODE_TEST_CONTEXT: 'child-v8',
    ...phoneLockFixtureEnv(registry,root),
    DOUYIN_PYTHON_BIN: spawnSync('which',['python3'],{encoding:'utf8'}).stdout.trim(),
    DOUYIN_ADB_BIN: adb, DOUYIN_SIPS_BIN: sips, ZJ_ADB_HOST_CONFIG: path.join(dir,'host.json'),
    WFR_RUN_DIR: dir, DOUYIN_MANAGED_PNG_CAPTURE: '1', SNAP_TRACE: trace, SNAP_EXIT: '0',
  };
  const pngFile = path.join(root,'evidence','fixture','evidence.png');
  const jpgFile = pngFile.replace(/\.png$/,'.jpg');
  const snapshot = path.join(root,'douyin-leadgen-shot-fixture.png');
  const call = (capture='good', override={}, args=['--lock-owner','fixture-owner','snapshot-evidence','evidence']) => {
    fs.writeFileSync(trace,'');
    const target = args[0]==='snapshot' ? snapshot : pngFile;
    const processEnv = { ...env,SNAP_INPUT: various[capture],SNAP_OUTPUT:target,SNAP_JPEG:target.replace(/\.png$/,'.jpg'),...override };
    if (processEnv.ZJ_ADB_HOST_CONFIG===undefined) delete processEnv.ZJ_ADB_HOST_CONFIG;
    const result = spawnSync('/bin/zsh',[path.join(dir,'douyin-phone-adb'),'--profile','fixture',...args],
      { env: processEnv,encoding:'utf8',timeout:8000 });
    return { ...result,calls:fs.readFileSync(trace,'utf8').trim().split('\n').filter(Boolean) };
  };
  return { call,pngFile,jpgFile,snapshot,original,rotated,dir };
}

test('公共受管截图在原 owner guard 内只做一次原生取图，保留 PNG 和 JPEG 输出', t => {
  const f = fixture(t);
  const result = f.call();
  assert.equal(result.status,0,result.stderr);
  assert.deepEqual(result.calls,['-s fixture-hardware get-state','-s fixture-hardware exec-out screencap -p']);
  assert.equal(result.stdout,f.pngFile+'\njpg='+f.jpgFile+'\n');
  assert.deepEqual(fs.readFileSync(f.pngFile),f.original);
  assert.equal(fs.readFileSync(f.jpgFile,'utf8'),'jpeg copy');
  const wrongOwner = f.call('good',{},['--lock-owner','wrong-owner','snapshot-evidence','evidence']);
  assert.notEqual(wrongOwner.status,0,wrongOwner.stderr);
  assert.match(wrongOwner.stderr,/required lock owner does not match/);
  assert.deepEqual(wrongOwner.calls,[]);
  assert.deepEqual(fs.readFileSync(f.pngFile),f.original);

  const missingRun = f.call('good',{WFR_RUN_DIR:''});
  assert.notEqual(missingRun.status,0);
  assert.match(missingRun.stderr,/managed screenshot requires the verified ADB run/);
  assert.deepEqual(missingRun.calls,['-s fixture-hardware get-state']);
  assert.deepEqual(fs.readFileSync(f.pngFile),f.original);
});

test('受管截图拒绝不完整和错尺寸，不给旧图或未完成文件提供成品路径', t => {
  const f = fixture(t);
  fs.mkdirSync(path.dirname(f.pngFile),{recursive:true});
  for (const [input,code] of [['wrong','0'],['truncated','0'],['corrupt','0'],['extra','0'],['empty','0'],['good','7']]) {
    fs.writeFileSync(f.pngFile,f.original);
    fs.writeFileSync(f.jpgFile,'old jpeg');
    const result = f.call(input,{SNAP_EXIT:code});
    assert.notEqual(result.status,0,`${input}/${code} unexpectedly succeeded`);
    assert.equal(result.stdout,'');
    assert.equal(fs.existsSync(f.pngFile),false);
    assert.equal(fs.existsSync(f.jpgFile),false);
    assert.deepEqual(fs.readdirSync(path.dirname(f.pngFile)),[]);
  }
});

test('受管固定路径截图接受登记方向的交换，旧 USB 仍保留原两段行为', t => {
  const f = fixture(t);
  const result = f.call('rotated',{FIXTURE_JPEG_FAIL:'1'},['snapshot']);
  assert.equal(result.status,0,result.stderr);
  assert.equal(result.stdout,f.snapshot+'\n');
  assert.deepEqual(result.calls,['-s fixture-hardware get-state','-s fixture-hardware exec-out screencap -p']);
  assert.deepEqual(fs.readFileSync(f.snapshot),f.rotated);
  for (const hostConfig of ['fixture',undefined]) {
    const legacy = f.call('rotated',{DOUYIN_MANAGED_PNG_CAPTURE:'',ZJ_ADB_HOST_CONFIG:hostConfig,WFR_RUN_DIR:''},['snapshot']);
    assert.equal(legacy.status,0,legacy.stderr);
    assert.match(legacy.calls[1],/ shell screencap -p /);
    assert.match(legacy.calls[2],/ pull /);
    assert.deepEqual(fs.readFileSync(f.snapshot),f.rotated);
  }
});

test('原操作中断时不公开未完成 PNG，捕获失败也不重发点击', t => {
  const f = fixture(t);
  fs.mkdirSync(path.dirname(f.pngFile),{recursive:true});
  fs.writeFileSync(f.pngFile,f.original);
  fs.writeFileSync(f.jpgFile,'old jpeg');
  const timeout = f.call('good',{SNAP_DELAY:'3',DOUYIN_GUARDED_COMMAND_TIMEOUT_SECONDS:'1'});
  assert.equal(timeout.status,124,timeout.stderr);
  assert.match(timeout.stderr,/NATIVE_INNER_EXECUTION_TERMINATION_UNKNOWN/);
  assert.equal(timeout.stdout,'');
  assert.equal(fs.existsSync(f.pngFile),false);
  assert.equal(fs.existsSync(f.jpgFile),false);

  const tap = f.call('truncated',{},['--lock-owner','fixture-owner','tap-evidence','1','1','evidence','0']);
  assert.equal(tap.status,3,tap.stderr);
  assert.match(tap.stdout,/^tap_evidence=partial tapped=yes evidence=failed /m);
  assert.deepEqual(tap.calls,[
    '-s fixture-hardware get-state','-s fixture-hardware shell input tap 1 1','-s fixture-hardware exec-out screencap -p',
  ]);
  assert.equal(fs.existsSync(f.pngFile),false);
});
