import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {phoneLockFixtureEnv} from './helpers/phone-lock-fixture.mjs';

const originalIme = 'fixture.android/.OriginalIme';
const keyboard = 'com.android.adbkeyboard/.AdbIME';

function fixture(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'managed-text-input-')));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  for (const name of ['douyin-phone-adb', 'phone-lock-lib.sh', 'phone-lock-helper.py', 'text-input-focus.py']) {
    fs.copyFileSync(new URL('../' + name, import.meta.url), path.join(dir, name));
  }
  const run = path.join(dir, randomUUID());
  fs.mkdirSync(run, {mode:0o700});
  const owner = 'registered-' + path.basename(run);
  const registry = path.join(dir, 'registry.tsv');
  const trace = path.join(dir, 'trace');
  const write = (name, source) => fs.writeFileSync(path.join(dir, name), source, {mode:0o700});
  write('registry.tsv', 'fixture\tfixture-hardware\tFixture model\t1079\t1919\n');
  write('ime-value', originalIme);
  write('field', '');
  write('adb-existing-route.py', 'print(5045)\n');
  write('adb-managed-client.py', String.raw`#!/bin/sh
shift 2
case "$1" in
  get-state) printf '%s\n' state >> "$TRACE"; printf 'device\n' ;;
  shell)
    shift
    if [ "$1" = -T ] && [ "$#" = 2 ]; then
      case "$2" in
        *ZJ_UI_V1*)
          if [ -s "$FIXTURE/field" ]; then phase=typed;
          elif grep -q 'adbkeyboard' "$FIXTURE/ime-value"; then phase=ready; else phase=before; fi
          printf 'tree %s\n' "$phase" >> "$TRACE"
          if [ "$phase" = typed ] && [ "$HANG_TYPED" = 1 ]; then sleep 8; fi
          nonce=$(printf '%s' "$2" | sed -n "s/^.*nonce='\([A-Za-z0-9]*\)';.*$/\1/p" | head -1)
          value=$(cat "$FIXTURE/field")
          if [ "$phase" = typed ] && [ "$TYPED_MISMATCH" = 1 ]; then value=wrong; fi
          field=edit
          if [ "$phase" = ready ] && [ "$FOCUS_DRIFT" = 1 ]; then field=other; fi
          xml="<hierarchy><node class=\"android.widget.EditText\" package=\"com.ss.android.ugc.aweme\" resource-id=\"com.ss.android.ugc.aweme:id/$field\" text=\"$value\" focused=\"true\" password=\"false\" bounds=\"[40,60][800,140]\"/></hierarchy>"
          printf 'ZJ_UI_V1 %s 0 %s 0\n%s\nZJ_UI_END %s\n' "$nonce" "$(printf '%s' "$xml" | wc -c | tr -d ' ')" "$xml" "$nonce"
          exit 0 ;;
        *'ime enable '*) printf '%s\n' 'ime switch batch' >> "$TRACE" ;;
        *'ime set '*) printf '%s\n' 'ime restore batch' >> "$TRACE" ;;
        *) exit 9 ;;
      esac
      exec /bin/sh -c "$2"
    fi
    printf '%s\n' "$*" >> "$TRACE"
    exec "$@" ;;
  *) exit 9 ;;
esac
`);
  write('dumpsys', String.raw`#!/bin/sh
case "$1" in
  window) printf '%s\n' 'mCurrentFocus=Window{a u0 fixture.app/.Home}' ;;
  input_method)
    focus=abc123
    [ "$FOCUS_DRIFT" != 1 ] || focus=abc124
    printf '%s\n' "  mServedView=android.widget.EditText{$focus}" '  mCurrentEditorInfo:' \
      '    inputType=0x1 packageName=fixture.app' \
      "  mServedInputConnection=Connection{mServedView=android.widget.EditText{$focus} mDeactivateRequested=false}" \
      '  mServedConnecting=false' ;;
  *) exit 9 ;;
esac
`);
  write('getprop', '#!/bin/sh\nprintf "Fixture model\\n"\n');
  write('settings', '#!/bin/sh\n[ "$EMPTY_ORIGINAL_IME" != 1 ] || exit 0\ncat "$FIXTURE/ime-value"\nprintf "\\n"\n');
  write('am', String.raw`#!/bin/sh
case "$3" in
  ADB_CLEAR_TEXT) : > "$FIXTURE/field" ;;
  ADB_INPUT_B64)
    printf '%s' "$6" | base64 -d > "$FIXTURE/field"
    [ "$INPUT_ACK_LOST" != 1 ] || exit 9 ;;
  *) exit 9 ;;
esac
`);
  write('ime', String.raw`#!/bin/sh
case "$1" in
  enable)
    if [ "$ENABLE_REJECTED" = 1 ]; then printf '%s\n' 'could not enable'; exit 0; fi
    printf '%s\n' "Input method $2: now enabled" ;;
  set)
    if [ "$SWITCH_ACK_LOST" = 1 ] && [ "$2" = com.android.adbkeyboard/.AdbIME ]; then
      printf '%s' "$2" > "$FIXTURE/ime-value"
      exit 9
    fi
    if [ "$RESTORE_STUCK" = 1 ] && [ "$2" != com.android.adbkeyboard/.AdbIME ]; then exit 9; fi
    printf '%s' "$2" > "$FIXTURE/ime-value" ;;
  *) exit 9 ;;
esac
`);
  write('pm', "#!/bin/sh\nprintf '%s\\n' 'package:com.android.adbkeyboard'\n");
  const env = {...phoneLockFixtureEnv(registry, dir), PATH:dir+path.delimiter+process.env.PATH,
    DOUYIN_PYTHON_BIN:spawnSync('which',['python3'],{encoding:'utf8'}).stdout.trim(),
    DOUYIN_BYPASS_REPORT:'off', DOUYIN_REGISTERED_GUARD:'1', WFR_RUN_DIR:run,
    DOUYIN_MANAGED_NATIVE_UI:'1', ZJ_ADB_HOST_CONFIG:path.join(dir,'policy.json'), FIXTURE:dir, TRACE:trace,
    FOCUS_DRIFT:'0', ENABLE_REJECTED:'0', INPUT_ACK_LOST:'0', SWITCH_ACK_LOST:'0', RESTORE_STUCK:'0', HANG_TYPED:'0', TYPED_MISMATCH:'0', EMPTY_ORIGINAL_IME:'0'};
  const call = (args, override={}) => {
    fs.writeFileSync(trace, '');
    const result = spawnSync('/bin/zsh', [path.join(dir,'douyin-phone-adb'), '--profile','fixture', ...args],
      {env:{...process.env,...env,...override},encoding:'utf8',timeout:12000});
    const evidenceDir = path.join(dir, 'evidence', 'fixture');
    const receipts = fs.existsSync(evidenceDir) ? fs.readdirSync(evidenceDir).filter(name=>name.endsWith('-ime-restore.txt')) : [];
    return {...result, trace:fs.readFileSync(trace,'utf8').trim().split('\n').filter(Boolean),
      ime:fs.readFileSync(path.join(dir,'ime-value'),'utf8'), field:fs.readFileSync(path.join(dir,'field'),'utf8'),
      receipts:receipts.map(name=>fs.readFileSync(path.join(evidenceDir,name),'utf8'))};
  };
  const locked=call(['lock-acquire-new',owner]);
  assert.equal(locked.status,0,locked.stderr);
  return {call,split:(args,override)=>call(['--lock-owner',owner,...args],override),text:(override)=>call(['--lock-owner',owner,'text-input','实测夹具'],override)};
}

test('受管 TCP 中文输入在同一锁内把固定 IME 切换和还原分别合并为一次授权', t => {
  const result=fixture(t).text();
  assert.equal(result.status,0,result.stderr);
  assert.equal(result.ime,originalIme);
  assert.equal(result.field,'实测夹具');
  assert.match(result.stdout,/^text_input=ok .*ime_restored=fixture\.android\//);
  assert.deepEqual(result.receipts,[`ime_restore=unconfirmed original=${originalIme}\nime_restore=verified\n`]);
  assert.deepEqual(result.trace.map(line=>line.replace(/^(am broadcast -a ADB_INPUT_B64) .+$/, '$1')),[
    'state','getprop ro.product.model','tree before','settings get secure default_input_method','ime switch batch',
    'tree ready','am broadcast -a ADB_CLEAR_TEXT','am broadcast -a ADB_INPUT_B64','tree typed','ime restore batch',
  ]);
});

for (const [name, fault, reason] of [
  ['启用失败', {ENABLE_REJECTED:'1'}, /adbkeyboard_enable_failed/],
  ['切换生效但未返回成功', {SWITCH_ACK_LOST:'1'}, /ime_switch_unconfirmed/],
  ['切换后焦点漂移', {FOCUS_DRIFT:'1'}, /no_focused_input/],
]) test(`受管 IME ${name}时不输入并恢复原输入法`, t => {
  const result=fixture(t).text(fault);
  assert.equal(result.status,2,result.stderr);
  assert.match(result.stdout,reason);
  assert.equal(result.ime,originalIme);
  assert.equal(result.field,'');
  assert.equal(result.trace.filter(line=>line==='ime switch batch').length,1);
  assert.equal(result.trace.filter(line=>line==='ime restore batch').length,1);
  assert.doesNotMatch(result.trace.join('\n'),/ADB_CLEAR_TEXT|ADB_INPUT_B64/);
  assert.match(result.receipts[0],/^ime_restore=verified$/m);
});

test('输入广播已生效但回执丢失时保持未知且正好发送一次', t => {
  const result=fixture(t).text({INPUT_ACK_LOST:'1'});
  assert.equal(result.status,2,result.stderr);
  assert.match(result.stderr,/PHONE_TEXT_INPUT_COMMIT_UNCONFIRMED/);
  assert.equal(result.field,'实测夹具');
  assert.equal(result.ime,originalIme);
  assert.equal(result.trace.filter(line=>line.includes('ADB_INPUT_B64')).length,1);
  assert.match(result.receipts[0],/^ime_restore=verified$/m);
});

test('输入已匹配但原输入法恢复失败时保留明确缺口', t => {
  const result=fixture(t).text({RESTORE_STUCK:'1'});
  assert.equal(result.status,2,result.stderr);
  assert.match(result.stderr,/PHONE_TEXT_INPUT_IME_RESTORE_UNCONFIRMED/);
  assert.equal(result.field,'实测夹具');
  assert.equal(result.ime,keyboard);
  assert.equal(result.trace.filter(line=>line==='ime restore batch').length,1);
  assert.deepEqual(result.receipts,[`ime_restore=unconfirmed original=${originalIme}\n`]);
});

test('第三次采树在原有硬截止被终止后保留已输入未知和未恢复回执', t => {
  const result=fixture(t).text({HANG_TYPED:'1',RESTORE_STUCK:'1',DOUYIN_GUARDED_COMMAND_TIMEOUT_SECONDS:'4'});
  assert.equal(result.status,124,result.stderr);
  assert.match(result.stderr,/guarded command timeout:/);
  assert.equal(result.field,'实测夹具');
  assert.equal(result.trace.filter(line=>line.includes('ADB_INPUT_B64')).length,1);
  assert.equal(result.trace.filter(line=>line==='tree typed').length,1);
  assert.deepEqual(result.receipts,[`ime_restore=unconfirmed original=${originalIme}\n`]);
});


test('注册 shell 把读取、启用、切换、输入和还原分别执行，错误焦点没有输入',t=>{
  const {call,split}=fixture(t);
  const assertStep=(args,expected,mutation,override={})=>{
    const result=split(args,override);
    assert.equal(result.status,0,result.stderr);
    assert.match(result.stdout,expected);
    assert.deepEqual(result.trace.filter(line=>/^(?:ime enable|ime set|ime restore batch|am broadcast)/.test(line)).map(line=>
      line.replace(/^(am broadcast -a ADB_INPUT_B64) .+$/,'$1')),mutation);
    return result;
  };
  const withoutOwner=call(['input-ime-enable']);
  assert.notEqual(withoutOwner.status,0);
  assert.deepEqual(withoutOwner.trace,[]);
  const editor=assertStep(['input-editor-observe','fixture.app','probe'],/^editor_sha256=[a-f0-9]{64}$/m,[]);
  const digest=editor.stdout.trim().split('=')[1];
  assertStep(['input-ime-observe'],/^ime_current=fixture.android\/.OriginalIme$/m,[]);
  assertStep(['input-ime-enable'],/^ime_enabled=yes$/m,['ime enable '+keyboard]);
  assertStep(['input-ime-switch'],/^ime_switch=dispatched$/m,['ime set '+keyboard]);
  assertStep(['input-ime-observe'],/^ime_current=com.android.adbkeyboard\/.AdbIME$/m,[]);
  const drift=split(['input-editor-insert','fixture.app',digest,'实测夹具','bad'],{FOCUS_DRIFT:'1'});
  assert.notEqual(drift.status,0);
  assert.match(drift.stderr,/PHONE_INPUT_EDITOR_CHANGED/);
  assert.doesNotMatch(drift.trace.join('\n'),/am broadcast|ime set/);
  const input=assertStep(['input-editor-insert','fixture.app',digest,'实测夹具','insert'],/^input_insert=dispatched$/m,
    ['am broadcast -a ADB_INPUT_B64']);
  assert.equal(input.field,'实测夹具');
  assert.ok(input.trace.some(line=>line.startsWith('am broadcast -a ADB_INPUT_B64 ')&&line.endsWith(' -p com.android.adbkeyboard')));
  assert.equal(input.ime,keyboard);
  assertStep(['input-ime-restore',originalIme],/^ime_restore=dispatched$/m,['ime restore batch']);
  assertStep(['input-ime-observe'],/^ime_current=fixture.android\/.OriginalIme$/m,[]);
});

test('受管输入回读内容不一致后恢复原输入法并保留最初错误',t=>{
  const result=fixture(t).text({TYPED_MISMATCH:'1'});
  assert.equal(result.status,2,result.stderr);
  assert.match(result.stdout,/reason=readback_mismatch/);
  assert.doesNotMatch(result.stderr,/parameter not set/);
  assert.equal(result.ime,originalIme);
  assert.equal(result.field,'实测夹具');
  assert.equal(result.trace.filter(line=>line.includes('ADB_INPUT_B64')).length,1);
  assert.equal(result.trace.filter(line=>line==='ime restore batch').length,1);
  assert.match(result.receipts[0],/^ime_restore=verified$/m);
});

test('受管输入读不到原输入法时不切换也不输入',t=>{
  const result=fixture(t).text({EMPTY_ORIGINAL_IME:'1'});
  assert.equal(result.status,2,result.stderr);
  assert.match(result.stdout,/reason=ime_unreadable/);
  assert.doesNotMatch(result.stderr,/parameter not set/);
  assert.doesNotMatch(result.trace.join('\n'),/ime switch batch|ime restore batch|ADB_INPUT_B64/);
  assert.deepEqual(result.receipts,[]);
});
