import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixtureAdb, fixturePythonEnv } from './adb-existing-route.test.mjs';
import { phoneLockFixtureEnv } from './helpers/phone-lock-fixture.mjs';

const controller = fileURLToPath(new URL('../douyin-phone-adb', import.meta.url));
const fakeAdb = `#!/bin/sh
printf '%s\\n' "$*" >> "$ADB_LOG"
case "$*" in
  *get-state) echo device ;;
  *'getprop ro.product.model') echo ANY-MODEL ;;
  *monkey*) exit 0 ;;
  *'dumpsys window displays')
    echo 'mFocusedApp=ActivityRecord{ignored com.ss.android.ugc.aweme/.OldActivity}'
    if [ -n "$FOCUS_OUTPUT_DELAY" ]; then sleep "$FOCUS_OUTPUT_DELAY"; fi
    if [ "$APP_FOREGROUND" = yes ]; then
      echo 'mCurrentFocus=Window{active u0 com.ss.android.ugc.aweme/com.ss.android.ugc.aweme.splash.SplashActivity}'
    else
      echo 'mCurrentFocus=Window{active u0 com.android.launcher3/.Launcher}'
    fi ;;
  *) exit 98 ;;
esac`;

for (const appForeground of [true, false]) {
  test(`带设备锁启动，应用在前台=${appForeground}，全程不取控件树`, t => {
    const dir = mkdtempSync(join(realpathSync(tmpdir()), 'zj-collection-open-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const registry = join(dir, 'profiles.tsv'), adb = join(dir, 'fake-adb'), log = join(dir, 'adb.log');
    writeFileSync(registry, 'legacy\tSER1\tANY-MODEL\t1199\t2663\n');
    writeFileSync(adb, fakeAdb, { mode: 0o755 });
    const env = { ...process.env, ...fixturePythonEnv({ DOUYIN_PYTHON_BIN: '/usr/bin/python3' }), ...phoneLockFixtureEnv(registry, join(dir, 'phone')),
      DOUYIN_ADB_BIN: fixtureAdb(adb), HOME: dir, ADB_LOG: log, APP_FOREGROUND: appForeground ? 'yes' : 'no' };
    const run = (...argv) => spawnSync('zsh', [controller, '--profile', 'legacy', ...argv], { env, encoding: 'utf8', timeout: 15000 });
    const acquired = run('lock-acquire-new', 'test-open');
    assert.equal(acquired.status, 0, acquired.stderr);
    const reply = run('--lock-owner', 'test-open', 'open-app', '--foreground-only');
    assert.equal(reply.status, 0, reply.stderr);
    assert.match(reply.stdout, new RegExp(appForeground ? '^open_app=app_foreground$' : '^open_app=foreground_timeout$', 'm'));
    const calls = readFileSync(log, 'utf8');
    assert.equal((calls.match(/shell monkey/g) ?? []).length, 1);
    assert.equal((calls.match(/dumpsys window displays/g) ?? []).length, appForeground ? 1 : 2);
    assert.doesNotMatch(calls, /uiautomator|screencap|\bpull\b|input tap/);
    assert.notEqual(run('open-app', '--foreground-only').status, 0);
  });
}

test('受管账号入口遇到 dump 返回 0 但页面一直不空闲，只探测一次并请 Agent 截图定位', t => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'zj-account-entry-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const registry = join(dir, 'profiles.tsv'), adb = join(dir, 'fake-adb'), log = join(dir, 'adb.log');
  writeFileSync(registry, 'legacy\tSER1\tANY-MODEL\t1199\t2663\n');
  writeFileSync(adb, fakeAdb.replace('  *) exit 98 ;;', `  *'shell uiautomator dump'*) echo 'ERROR: could not get idle state.' >&2; exit 0 ;;
  *'shell rm -f'*) exit 0 ;;
  *'shell stat -c %s'*) for path in "$@"; do :; done; printf "stat: '%s': No such file or directory\\n" "$path" >&2; exit 1 ;;
  *REMOTE_UI_ABSENT_V1*) printf '%s' REMOTE_UI_ABSENT_V1 ;;
  *) exit 98 ;;`), { mode: 0o755 });
  const env = { ...process.env, ...fixturePythonEnv({ DOUYIN_PYTHON_BIN: '/usr/bin/python3' }),
    ...phoneLockFixtureEnv(registry, join(dir, 'phone')), DOUYIN_ADB_BIN: fixtureAdb(adb),
    HOME: dir, ADB_LOG: log, APP_FOREGROUND: 'yes', FOCUS_OUTPUT_DELAY: '0.25' };
  const run = (...argv) => spawnSync('zsh', [controller, '--profile', 'legacy', ...argv], { env, encoding: 'utf8', timeout: 15000 });
  assert.equal(run('lock-acquire-new', 'entry').status, 0);
  const reply = run('--lock-owner', 'entry', 'account-current', 'entry-first', '--single-dump');
  assert.equal(reply.status, 0, reply.stderr + readFileSync(log, 'utf8'));
  assert.equal(reply.stdout.trim(), 'account_status=visual_required');
  const calls = readFileSync(log, 'utf8');
  assert.equal((calls.match(/shell uiautomator dump/g) ?? []).length, 1);
  assert.doesNotMatch(calls, /input tap/);
});

function accountHierarchyFixture(t, scenario) {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'zj-bounded-account-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const registry = join(dir, 'profiles.tsv'), adb = join(dir, 'fake-adb'), log = join(dir, 'adb.log');
  writeFileSync(registry, 'legacy\tSER1\tANY-MODEL\t719\t1279\n');
  const own = '<node package="com.ss.android.ugc.aweme" text="编辑主页"/><node package="com.ss.android.ugc.aweme" text="抖音号：fixture-own"/>';
  const foreign = '<node package="com.ss.android.ugc.aweme" content-desc="私信"/><node package="com.ss.android.ugc.aweme" text="抖音号：fixture-foreign"/>';
  const me = '<node package="com.ss.android.ugc.aweme" content-desc="我，按钮" bounds="[600,1100][700,1200]"/>';
  writeFileSync(adb, fakeAdb.replace('  *) exit 98 ;;', `  *'shell rm -f'*) exit 0 ;;
  *'shell uiautomator dump'*) exit 0 ;;
  *'shell input tap'*) : > "$TAPPED" ;;
  *'shell stat -c %s'*) echo 200 ;;
  *' pull '*)
    for path in "$@"; do :; done
    pulls=$(grep -c ' pull ' "$ADB_LOG")
    case "$SCENARIO" in
      already-own) nodes='${own}' ;;
      partial-entry) if [ "$pulls" = 1 ]; then nodes='<node package="com.ss.android.ugc.aweme" text="feed"/>'; else nodes='${own}'; fi ;;
      navigate-own) if [ -e "$TAPPED" ]; then nodes='${own}'; else nodes='${me}'; fi ;;
      navigate-foreign) if [ -e "$TAPPED" ]; then nodes='${foreign}'; else nodes='${me}'; fi ;;
      navigate-partial) if [ -e "$TAPPED" ]; then nodes='<node package="com.ss.android.ugc.aweme" text="抖音号：fixture-unverified"/>'; else nodes='${me}'; fi ;;
      initially-foreign) nodes='${foreign}' ;;
    esac
    printf '<hierarchy>%s</hierarchy>' "$nodes" > "$path" ;;
  *) exit 98 ;;`), { mode: 0o755 });
  const env = { ...process.env, ...fixturePythonEnv({ DOUYIN_PYTHON_BIN: '/usr/bin/python3' }),
    ...phoneLockFixtureEnv(registry, join(dir, 'phone')), HOME: dir,
    DOUYIN_ADB_BIN: fixtureAdb(adb), ADB_LOG: log, APP_FOREGROUND: 'yes',
    SCENARIO: scenario, TAPPED: join(dir, 'tapped') };
  const run = (...argv) => spawnSync('zsh', [controller, '--profile', 'legacy', ...argv],
    { env, encoding: 'utf8', timeout: 15_000 });
  assert.equal(run('lock-acquire-new', 'entry').status, 0);
  return {
    readAccount(...mode) {
      return run('--lock-owner', 'entry', 'account-current', 'fixture-account', ...mode);
    },
    commandCounts() {
      const calls = readFileSync(log, 'utf8');
      return {
        foreground: (calls.match(/dumpsys window displays/g) ?? []).length,
        dump: (calls.match(/shell uiautomator dump/g) ?? []).length,
        tap: (calls.match(/shell input tap/g) ?? []).length,
      };
    },
  };
}

test('受管账号入口的完整树缺少我的入口时不重抓或猜坐标', t => {
  const fixture = accountHierarchyFixture(t, 'partial-entry');
  const result = fixture.readAccount('--single-dump');
  assert.equal(result.status, 2, result.stderr);
  assert.doesNotMatch(result.stdout, /douyin_id=|account_status=visual_required/);
  assert.deepEqual(fixture.commandCounts(), { foreground: 1, dump: 1, tap: 0 });
});

for (const [scenario, dump, tap] of [['already-own', 1, 0], ['navigate-own', 2, 1]]) {
  test(`受管账号读取只以本人主页和可见账号为准，昵称缺失时不重抓（${scenario}）`, t => {
    const fixture = accountHierarchyFixture(t, scenario);
    const result = fixture.readAccount('--single-dump');
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^douyin_id=fixture-own$/m);
    assert.match(result.stdout, /^nickname=unknown$/m);
    assert.match(result.stdout, /^evidence=.*-profile\.xml$/m);
    assert.deepEqual(fixture.commandCounts(), { foreground: 1, dump, tap });
  });
}

for (const [scenario, dump, tap] of [['initially-foreign', 1, 0], ['navigate-foreign', 2, 1], ['navigate-partial', 2, 1]]) {
  test(`受管账号读取拒绝未证实的本人主页（${scenario}）`, t => {
    const fixture = accountHierarchyFixture(t, scenario);
    const result = fixture.readAccount('--single-dump');
    assert.equal(result.status, 2, result.stderr);
    assert.doesNotMatch(result.stdout, /douyin_id=|account_status=visual_required/);
    assert.deepEqual(fixture.commandCounts(), { foreground: 1, dump, tap });
  });
}

function frozenAccountReader() {
  const source = readFileSync(controller, 'utf8');
  const match = source.match(/^read_current_account\(\) \{[\s\S]*?^\}/m);
  assert.ok(match, 'missing native account reader');
  return match[0];
}

test('冻结受管账号单次读取边界可在独立沙箱核验', () => {
  const accountReader = frozenAccountReader();
  assert.match(accountReader, /if \[\[ "\$mode" != --single-dump && "\$\(foreground_package\)" != /);
  assert.match(accountReader, /\[\[ "\$mode" != --single-dump \]\] \|\| break/);
  assert.match(accountReader, /if \[\[ "\$mode" == --single-dump \]\]; then\n\s+_ui_evidence_wave "\$\{evidence_id\}-profile" account-entry .*\|\| die/);
  assert.match(accountReader, /\[\[ -z "\$nickname" && "\$mode" != --single-dump \]\] \|\| break/);
});

test('冻结受管账号证据边界可在独立沙箱核验', () => {
  const accountReader = frozenAccountReader();
  assert.match(accountReader, /\[\[ "\$entry_package" == "\$DOUYIN_PACKAGE" \]\] \|\| die/);
  assert.match(accountReader, /if \(\( entry_rc == 4 \)\); then\n\s+print -- 'account_status=visual_required'/);
  assert.match(accountReader, /if \[\[ "\$mode" == --verify-own-profile \]\]; then\n\s+print -- 'account_status=own_profile_unverified'\n\s+return 0/);
  assert.match(accountReader, /\[\[ "\$_kind" == own \]\] \|\| die [^\n]+\n\s+ident="\$\(extract_account_identity "\$profile_xml"\)"/);
  assert.match(accountReader, /\[\[ -n "\$douyin_id" \]\] \|\| die/);
});

test('无模式调用仍按原方法重抓，显式只读复核模式不点「我」', t => {
  const legacy = accountHierarchyFixture(t, 'partial-entry');
  const readback = legacy.readAccount();
  assert.equal(readback.status, 0, readback.stderr);
  assert.match(readback.stdout, /^douyin_id=fixture-own$/m);
  assert.deepEqual(legacy.commandCounts(), { foreground: 2, dump: 4, tap: 0 });

  const verify = accountHierarchyFixture(t, 'navigate-own');
  const onlyRead = verify.readAccount('--verify-own-profile');
  assert.equal(onlyRead.status, 0, onlyRead.stderr);
  assert.equal(onlyRead.stdout.trim(), 'account_status=own_profile_unverified');
  assert.deepEqual(verify.commandCounts(), { foreground: 2, dump: 1, tap: 0 });
});

test('账号视觉操作拒绝未取证、非「我」区域及错前台，复核失败不会再点', t => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'zj-account-nav-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const registry = join(dir, 'profiles.tsv'), adb = join(dir, 'fake-adb'), log = join(dir, 'adb.log');
  writeFileSync(registry, 'legacy\tSER1\tANY-MODEL\t719\t1279\n');
  writeFileSync(adb, fakeAdb.replace('  *) exit 98 ;;', `  *'shell rm -f'*) exit 0 ;;
  *'shell uiautomator dump'*) exit 0 ;;
  *'shell input tap 648 1173'*) exit 0 ;;
  *'shell stat -c %s'*) echo 104 ;;
  *' pull '*) for path in "$@"; do :; done; printf '%s' '<hierarchy><node content-desc="我，按钮" bounds="[600,1100][700,1200]"/></hierarchy>' > "$path" ;;
  *) exit 98 ;;`), { mode: 0o755 });
  const phoneRoot = join(dir,'phone'), proof = join(phoneRoot,'evidence','legacy');
  const env = { ...process.env, ...fixturePythonEnv({ DOUYIN_PYTHON_BIN: '/usr/bin/python3' }),
    ...phoneLockFixtureEnv(registry,phoneRoot), DOUYIN_ADB_BIN:fixtureAdb(adb), HOME:dir, ADB_LOG:log, APP_FOREGROUND:'yes' };
  const run = (foreground,...argv) => spawnSync('zsh',[controller,'--profile','legacy',...argv],
    { env:{...env,APP_FOREGROUND:foreground},encoding:'utf8',timeout:15000 });
  assert.equal(run('yes','lock-acquire-new','entry').status,0);
  const tap=(focused,x,y)=>run(focused,'--lock-owner','entry','account-visual-tap',String(x),String(y),'entry-screen','entry-tap');
  assert.match(tap('yes',648,1173).stderr,/requires this run/);
  mkdirSync(proof,{recursive:true});
  const screenshot=join(proof,'entry-screen.png');
  writeFileSync(screenshot,'native screenshot fixture');
  assert.match(tap('yes',648,1173).stderr,/screenshot is incomplete/);
  const size=Buffer.alloc(8);
  size.writeUInt32BE(720,0);
  size.writeUInt32BE(1280,4);
  writeFileSync(screenshot,Buffer.concat([
    Buffer.from('89504e470d0a1a0a0000000d49484452','hex'),size,Buffer.from('0000000049454e44ae426082','hex'),
  ]));
  assert.match(tap('yes',680,800).stderr,/outside the Me tab area/);
  assert.match(tap('no',648,1173).stderr,/no longer the active window/);
  const readback=run('yes','--lock-owner','entry','account-current','entry-verify','--verify-own-profile');
  assert.equal(readback.status,0,readback.stderr);
  assert.equal(readback.stdout.trim(),'account_status=own_profile_unverified');
  assert.doesNotMatch(readFileSync(log,'utf8'),/input tap/);
  const entered=tap('yes',648,1173);
  assert.equal(entered.status,0,entered.stderr);
  assert.match(entered.stdout,/account_visual_tap=sent/);
  const calls=readFileSync(log,'utf8');
  assert.equal((calls.match(/input tap/g)??[]).length,1);
  assert.doesNotMatch(calls,/screencap/);
});

test('受管返回先核验当前应用并交新截图，前台变化时没有按键或取图', t => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'zj-entry-back-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const registry = join(dir, 'profiles.tsv'), adb = join(dir, 'fake-adb'), log = join(dir, 'adb.log');
  writeFileSync(registry, 'legacy\tSER1\tANY-MODEL\t719\t1279\n');
  const backMarker=join(dir,'back-sent');
  writeFileSync(adb, fakeAdb
    .replace('if [ "$APP_FOREGROUND" = yes ]; then','if [ "$APP_FOREGROUND" = yes ] && { [ "$EXIT_AFTER_BACK" != yes ] || [ ! -e "$BACK_MARKER" ]; }; then')
    .replace('  *) exit 98 ;;', `  *'shell input keyevent 4'*) : > "$BACK_MARKER" ;;
  *'shell screencap -p'*) exit 0 ;;
  *' pull '*) for path in "$@"; do :; done; printf %s image > "$path" ;;
  *) exit 98 ;;`), { mode: 0o755 });
  const env = { ...process.env, ...fixturePythonEnv({ DOUYIN_PYTHON_BIN: '/usr/bin/python3' }),
    ...phoneLockFixtureEnv(registry, join(dir, 'phone')), DOUYIN_ADB_BIN: fixtureAdb(adb),
    DOUYIN_SIPS_BIN:'/usr/bin/true', HOME: dir, ADB_LOG: log, BACK_MARKER:backMarker };
  const run = (foreground,exitAfterBack,...argv) => spawnSync('zsh', [controller,'--profile','legacy',...argv], {
    env:{...env,APP_FOREGROUND:foreground,EXIT_AFTER_BACK:exitAfterBack},encoding:'utf8',timeout:15000,
  });
  assert.equal(run('yes','no','lock-acquire-new','entry').status,0);
  const rejected = run('no','no','--lock-owner','entry','back-evidence','entry-refused','--require-app-focus');
  assert.equal(rejected.status,0,rejected.stderr);
  assert.equal(rejected.stdout.trim(),'back_status=foreground_changed');
  assert.doesNotMatch(readFileSync(log,'utf8'),/input keyevent 4|screencap/);
  const leftApp = run('yes','yes','--lock-owner','entry','back-evidence','entry-left','--require-app-focus');
  assert.equal(leftApp.status,0,leftApp.stderr);
  assert.equal(leftApp.stdout.trim(),'back_status=left_app');
  assert.doesNotMatch(readFileSync(log,'utf8'),/screencap/);
  const returned = run('yes','no','--lock-owner','entry','back-evidence','entry-returned','--require-app-focus');
  assert.equal(returned.status,0,returned.stderr);
  assert.match(returned.stdout,/entry-returned\.png/);
  assert.match(returned.stdout,/^back_status=returned_screenshot$/m);
  const calls=readFileSync(log,'utf8');
  assert.equal((calls.match(/input keyevent 4/g)??[]).length,2);
  assert.equal((calls.match(/screencap -p/g)??[]).length,1);
});
