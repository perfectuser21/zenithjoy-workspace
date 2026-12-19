import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { assembleSources } from '../leadgen-foundation/assembly.mjs';
import { prepareLeadgenHost } from '../leadgen-foundation/adapter.mjs';
import { foundationFixture } from './helpers/leadgen-foundation-fixture.mjs';

test('受管 Checker 在固定预算内读回设备原生事实，未知不会借历史路径补值', async () => {
  const fixture = await foundationFixture('101');
  try {
    const prepared = await prepareLeadgenHost(fixture);
    const hostRoot = prepared.profile.cwd;
    const c = { ...prepared.context, adb_epoch: {}, foundation_state_root: path.dirname(hostRoot) };
    const files = await assembleSources({
      context: c, profile: fixture.profile, contract: fixture.run.contract, input: fixture.run.input,
      hostRoot, identity: prepared.receipt.identity, bindingKey: fixture.run.input.binding_key, initializeProof: false,
    });
    const probeDir = path.join(fixture.root, 'native-reader');
    fs.mkdirSync(probeDir);
    for (const name of ['native-probe.py', 'local_transport.py', 'epoch_phone_environment.py', 'tool_scope.py']) {
      fs.writeFileSync(path.join(probeDir, name), files[name]);
    }
    fs.copyFileSync(path.join(hostRoot, 'native-probe.py'), path.join(probeDir, 'legacy.py'));
    const code = String.raw`
import importlib.util, json, subprocess, sys
from tool_scope import phone_args

spec=importlib.util.spec_from_file_location('probe', 'native-probe.py')
probe=importlib.util.module_from_spec(spec)
spec.loader.exec_module(probe)
probe.local_environment=lambda c: {'FIXTURE': 'pinned'}
c=json.load(sys.stdin)
c['run']=c['run_tag']
try:
    phone_args(c,'preflight',['checker-native-readback'])
    raise AssertionError('managed Agent phone tool has an independent Checker entry')
except ValueError as error:
    assert str(error)=='CHECKER_NATIVE_READBACK_SCOPE', error
case='ok'
calls=[]
elapsed=0
probe.time.monotonic=lambda: elapsed

def command(argv, *, timeout, **kwargs):
    global elapsed
    if argv[0]=='/bin/ps':
        kind='ps'
    elif 'getprop' in argv:
        kind='getprop'
    else:
        kind=argv[-1]
    calls.append((kind, timeout))
    cost={'preflight':109.363, 'getprop':19, 'checker-native-readback':28, 'lock-status':0.5, 'ps':0.5}[kind]
    elapsed+=min(cost,timeout)
    if cost>timeout or kind=='checker-native-readback' and case=='timeout':
        raise subprocess.TimeoutExpired(argv,timeout)
    output={
      'checker-native-readback': (
        f"profile={c['profile']}\nserial={c['serial']}\nhardware_serial={c['serial']}\n"
        "model=Observed model\nstate=device\ncall_state=idle\nforeground=mCurrentFocus=Window{2 u0 test.app/.Home}\n"
      ),
      'lock-status':f"lock=held owner={c['local_owner']} stale=false\n",
      'ps':'PID COMMAND\n',
    }[kind]
    if kind=='checker-native-readback':
        assert argv==[c['phone_controller'],'--profile',c['profile'],kind]
        assert kwargs['env']=={'FIXTURE':'pinned','DOUYIN_CHECKER_NATIVE_READBACK':'1'}
        if case=='unknown-call':output=output.replace('call_state=idle','call_state=unknown')
        if case=='wrong-hardware':output=output.replace('hardware_serial='+c['serial'],'hardware_serial=wrong')
        if case=='wrong-profile':output=output.replace('profile='+c['profile'],'profile=wrong')
        if case=='no-time-left':elapsed+=6
    return subprocess.CompletedProcess(argv,0,output,'')

facts=probe.probe(c,run_command=command)
assert facts.get('preflight')=={
  'profile':c['profile'],'serial':c['serial'],'hardware_serial':c['serial'],'model':'Observed model',
  'state':'device','call_state':'idle','foreground':'mCurrentFocus=Window{2 u0 test.app/.Home}',
  'foreground_package':'test.app',
}, (facts,calls)
assert facts['local_lock']['owner']==c['local_owner'] and facts['local_lock']['stale']=='false', facts
assert facts['operations']=={'live_pids':[],'native_process_count':0}, facts
assert [name for name,_ in calls]==['checker-native-readback','lock-status','ps'], calls
assert sum(timeout for _,timeout in calls)<=34, calls

for case in ('unknown-call','wrong-hardware','wrong-profile','timeout'):
    calls.clear()
    facts=probe.probe(c,run_command=command)
    if case=='unknown-call':
        assert facts['preflight']['call_state']=='unknown', facts
    else:
        assert 'preflight' not in facts, (case,facts)
    assert facts['local_lock']['owner']==c['local_owner'], (case,facts)
    assert [name for name,_ in calls]==['checker-native-readback','lock-status','ps'], (case,calls)

case='no-time-left'
calls.clear()
facts=probe.probe(c,run_command=command)
assert 'preflight' in facts and 'local_lock' not in facts and 'operations' not in facts, facts
assert [name for name,_ in calls]==['checker-native-readback'], calls

import legacy
legacy.local_environment=lambda c: {}
usb_calls=[]
def usb_command(argv, **kwargs):
    if argv[0]=='/bin/ps':kind='ps'
    elif 'getprop' in argv:kind='getprop'
    else:kind=argv[-1]
    usb_calls.append(kind)
    if kind=='getprop':assert argv[-5:]==['-s',c['serial'],'shell','getprop','ro.serialno']
    return subprocess.CompletedProcess(argv,0,{
      'preflight': f"profile={c['profile']}\nserial={c['serial']}\nstate=device\ncall_state=idle\n",
      'getprop': c['serial']+'\n',
      'lock-status': f"lock=held owner={c['local_owner']} stale=false\n",
      'ps': 'PID COMMAND\n',
    }[kind],'')
del c['adb_epoch']
c['adb_serial']=c['serial']
facts=legacy.probe(c,run_command=usb_command)
assert facts['preflight']['hardware_serial']==c['serial'] and facts['preflight']['call_state']=='idle', facts
assert usb_calls==['preflight','lock-status','getprop','ps'], usb_calls
`;
    const run = spawnSync('python3', ['-c', code], {
      cwd: probeDir, input: JSON.stringify(c), encoding: 'utf8',
      env: { PATH: process.env.PATH, PYTHONDONTWRITEBYTECODE: '1' },
    });
    assert.equal(run.status, 0, run.stderr);
  } finally {
    fixture.close();
  }
});

test('Checker 专用原生命令仅查当前硬件、型号、通话和前台，拒绝错设备与缺入口授权', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'checker-native-readback-'));
  try {
    const controller = path.join(dir, 'douyin-phone-adb');
    fs.copyFileSync(new URL('../douyin-phone-adb', import.meta.url), controller);
    const registry = path.join(dir, 'registry.tsv');
    fs.writeFileSync(registry, 'fixture\tfixture-hardware\tFixture model\t1079\t1919\n');
    const trace = path.join(dir, 'trace');
    const write = (name, source) => fs.writeFileSync(path.join(dir, name), source, { mode: 0o700 });
    write('adb-managed-client.py', String.raw`#!/bin/sh
printf 'admitted shell\n' >> "$CHECKER_TRACE"
[ "$#" = 4 ] && [ "$1" = '-s' ] && [ "$2" = fixture-hardware ] && [ "$3" = shell ] || exit 7
exec /bin/sh -c "$4"
`);
    write('adb-existing-route.py', "print(5045)\n");
    write('getprop', String.raw`#!/bin/sh
printf 'getprop %s\n' "$*" >> "$CHECKER_TRACE"
case "$*" in
  ro.serialno) printf '%s\n' "$CHECKER_HARDWARE" ;;
  ro.product.model) printf '%s\n' "$CHECKER_MODEL" ;;
  *) exit 8 ;;
esac
`);
    write('dumpsys', String.raw`#!/bin/sh
printf 'dumpsys %s\n' "$*" >> "$CHECKER_TRACE"
case "$*" in
  telephony.registry) printf '%s\n' "$CHECKER_CALLS"; exit "$CHECKER_CALL_EXIT" ;;
  'window displays') printf '%s\n' "$CHECKER_WINDOWS"; exit "$CHECKER_WINDOW_EXIT" ;;
  *) exit 9 ;;
esac
`);
    const env = {
      PATH: dir + path.delimiter + process.env.PATH, HOME: dir, NODE_TEST_CONTEXT: 'child-v8',
      DOUYIN_PHONE_LOCK_TEST_MODE: '1', DOUYIN_PHONE_TMP_ROOT: dir, DOUYIN_PHONE_REGISTRY: registry,
      DOUYIN_PYTHON_BIN: spawnSync('which', ['python3'], { encoding: 'utf8' }).stdout.trim(),
      ZJ_ADB_HOST_CONFIG: path.join(dir, 'fixture-host.json'), WFR_RUN_DIR: dir,
      DOUYIN_CHECKER_NATIVE_READBACK: '1', CHECKER_TRACE: trace, CHECKER_HARDWARE: 'fixture-hardware',
      CHECKER_MODEL: 'Fixture model', CHECKER_CALLS: '   mCallState=0', CHECKER_CALL_EXIT: '0',
      CHECKER_WINDOWS: '   mFocusedApp=ActivityRecord{1 u0 old.app/.App}\n   mCurrentFocus=Window{2 u0 test.app/.Home}',
      CHECKER_WINDOW_EXIT: '0',
    };
    const run = (override = {}, args = []) => {
      fs.writeFileSync(trace, '');
      const result = spawnSync('/bin/zsh', [controller, '--profile', 'fixture', 'checker-native-readback', ...args],
        { env: { ...env, ...override }, encoding: 'utf8', timeout: 5000 });
      return { ...result, trace: fs.readFileSync(trace, 'utf8').trim().split('\n').filter(Boolean) };
    };
    const expectedTrace = [
      'admitted shell', 'getprop ro.serialno', 'getprop ro.product.model',
      'dumpsys telephony.registry', 'dumpsys window displays',
    ];
    const good = run();
    assert.equal(good.status, 0, good.stderr);
    assert.deepEqual(good.trace, expectedTrace);
    assert.match(good.stdout, /^hardware_serial=fixture-hardware$/m);
    assert.match(good.stdout, /^model=Fixture model$/m);
    assert.match(good.stdout, /^state=device$/m);
    assert.match(good.stdout, /^call_state=idle$/m);
    assert.match(good.stdout, /^foreground= *mCurrentFocus=Window\{2 u0 test\.app\/\.Home\}$/m);
    assert.doesNotMatch(good.stdout, /old\.app/);

    const busy = run({ CHECKER_CALLS: 'mCallState=0\nmCallState=2' });
    assert.match(busy.stdout, /^call_state=offhook$/m);
    for (const override of [{ CHECKER_CALLS: 'unavailable' }, { CHECKER_CALL_EXIT: '6' }]) {
      assert.match(run(override).stdout, /^call_state=unknown$/m);
    }
    assert.doesNotMatch(run({ CHECKER_WINDOW_EXIT: '6' }).stdout, /^foreground=/m);
    for (const override of [{ CHECKER_HARDWARE: 'another-device' }, { CHECKER_MODEL: 'Different model' }]) {
      const mismatch = run(override);
      assert.equal(mismatch.status, 2, mismatch.stderr);
      assert.equal(mismatch.stdout, '');
    }
    for (const rejected of [run({ DOUYIN_CHECKER_NATIVE_READBACK: '' }), run({}, ['extra'])]) {
      assert.equal(rejected.status, 2, rejected.stderr);
      assert.deepEqual(rejected.trace, []);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
