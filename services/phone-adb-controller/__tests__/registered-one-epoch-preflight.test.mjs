import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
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
  return {owner,invoke};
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
