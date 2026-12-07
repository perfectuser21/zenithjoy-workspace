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
          nonce=$(printf '%s' "$2" | sed -n "s/^.*nonce='\([A-Za-z0-9]*\)';.*$/\1/p" | head -1)
          value=$(cat "$FIXTURE/field")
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
  write('getprop', '#!/bin/sh\nprintf "Fixture model\\n"\n');
  write('settings', '#!/bin/sh\ncat "$FIXTURE/ime-value"\nprintf "\\n"\n');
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
    FOCUS_DRIFT:'0', ENABLE_REJECTED:'0', INPUT_ACK_LOST:'0', SWITCH_ACK_LOST:'0', RESTORE_STUCK:'0'};
  const call = (args, override={}) => {
    fs.writeFileSync(trace, '');
    const result = spawnSync('/bin/zsh', [path.join(dir,'douyin-phone-adb'), '--profile','fixture', ...args],
      {env:{...process.env,...env,...override},encoding:'utf8',timeout:12000});
    return {...result, trace:fs.readFileSync(trace,'utf8').trim().split('\n').filter(Boolean),
      ime:fs.readFileSync(path.join(dir,'ime-value'),'utf8'), field:fs.readFileSync(path.join(dir,'field'),'utf8')};
  };
  const locked=call(['lock-acquire-new',owner]);
  assert.equal(locked.status,0,locked.stderr);
  return {text:(override)=>call(['--lock-owner',owner,'text-input','实测夹具'],override)};
}

test('受管 TCP 中文输入在同一锁内把固定 IME 切换和还原分别合并为一次授权', t => {
  const result=fixture(t).text();
  assert.equal(result.status,0,result.stderr);
  assert.equal(result.ime,originalIme);
  assert.equal(result.field,'实测夹具');
  assert.match(result.stdout,/^text_input=ok .*ime_restored=fixture\.android\//);
  assert.deepEqual(result.trace.map(line=>line.replace(/^(am broadcast -a ADB_INPUT_B64) .+$/, '$1')),[
    'state','getprop ro.product.model','tree before','settings get secure default_input_method','ime switch batch',
    'tree ready','am broadcast -a ADB_CLEAR_TEXT','am broadcast -a ADB_INPUT_B64','tree typed','ime restore batch',
  ]);
});
