import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { phoneLockFixtureEnv } from './helpers/phone-lock-fixture.mjs';

const original = '<?xml version="1.0" encoding="UTF-8"?>\n<hierarchy><node package="com.ss.android.ugc.aweme" content-desc="分享，按钮" clickable="true" text="该测试原件"/></hierarchy>\n';

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(tmpdir(),'managed-ui-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const put = (name,data,mode=0o600) => {
    const file=path.join(dir,name);
    fs.writeFileSync(file,data,{mode});
    return file;
  };
  const controller=path.join(dir,'douyin-phone-adb');
  for(const name of ['douyin-phone-adb','phone-lock-lib.sh','phone-lock-helper.py']){
    fs.copyFileSync(new URL('../'+name,import.meta.url),path.join(dir,name));
  }
  const root=path.join(dir,'phone');
  const lock=path.join(root,'locks','fixture-hardware.lock');
  fs.mkdirSync(lock,{recursive:true});
  fs.writeFileSync(path.join(lock,'owner'),'fixture-owner\n');
  fs.writeFileSync(path.join(lock,'acquired_at'),String(Math.floor(Date.now()/1000))+'\n');
  const evidence=path.join(root,'evidence','fixture');
  fs.mkdirSync(evidence,{recursive:true});
  fs.mkdirSync(path.join(dir,'remote'));
  const registry=put('registry.tsv','fixture\tfixture-hardware\tFixture\t2\t1\n');
  const trace=put('adb-calls','');
  const target=put('fresh.xml',original);
  const account=put('account.xml','<hierarchy><node text="编辑主页"/><node text="抖音号：testaccount"/></hierarchy>');
  const remoteOriginal=path.join(dir,'remote','douyin-leadgen-ui-fixture.xml');
  put('adb-existing-route.py','print(5045)\n');
  put('uiautomator',String.raw`#!/bin/sh
[ "$1" = dump ] && [ "$2" = --compressed ] || exit 9
case "$UI_MODE" in
  absent) echo 'ERROR: could not get idle state' >&2; exit 0 ;;
  crash) cp "$UI_TARGET" "$3"; exit 137 ;;
  malformed) printf '<hierarchy><node package="com.ss.android.ugc.aweme">' > "$3"; exit 0 ;;
  *) cp "$UI_TARGET" "$3" ;;
esac
if [ "$UI_MODE" = idle ]; then echo 'ERROR: could not get idle state' >&2; exit 1; fi
exit 0
`,0o700);
  put('dumpsys',String.raw`#!/bin/sh
[ "$1 $2" = 'window displays' ] || exit 8
echo poll >> "$UI_DIR/polls"
if [ "$UI_POLL_FORBID" = error ]; then exit 42; fi
if [ "$UI_POLL_FORBID" = ambiguous ] && [ "$(wc -l < "$UI_DIR/polls")" -eq 1 ]; then
  echo 'mCurrentFocus=Window{focus u0 com.ss.android.ugc.aweme/.Detail com.other.app/.Page}'
  exit 0
fi
if [ "$UI_POLL_FORBID" = 1 ] || { [ "$UI_POLL_FORBID" = late ] && [ "$(wc -l < "$UI_DIR/polls")" -lt 3 ]; }; then echo 'mCurrentFocus=Window{focus u0 com.other.app/.Page}'
else echo 'mCurrentFocus=Window{focus u0 com.ss.android.ugc.aweme/.Detail}'; fi
`,0o700);
  put('stat',String.raw`#!/bin/sh
[ "$1" = -c ] || exit 9
if [ ! -e "$3" ]; then printf "stat: '%s': No such file or directory\n" "$3" >&2; exit 1; fi
case "$2" in
  '%s') wc -c < "$3" | tr -d ' ' ;;
  '%Y') date +%s ;;
  *) exit 9 ;;
esac
`,0o700);
  const fakeClient=put('adb-managed-client.py', String.raw`#!/usr/bin/env node
const fs=require('node:fs');
const path=require('node:path');
const cp=require('node:child_process');
const a=process.argv.slice(2);
if(a[0]!=='-s'||a[1]!=='fixture-hardware') process.exit(17);
const args=a.slice(2),[kind,command,...tail]=args,dir=process.env.UI_DIR;
const prior=fs.readFileSync(process.env.UI_TRACE,'utf8').split('\n').filter(Boolean).map(JSON.parse);
fs.appendFileSync(process.env.UI_TRACE,JSON.stringify(args)+'\n');
const translate=text=>text.replaceAll('/sdcard/',path.join(dir,'remote')+'/');
if(kind==='get-state'){console.log('device');process.exit(0);}
if(kind==='pull'){fs.copyFileSync(translate(command),tail[0]);process.exit(0);}
if(kind==='exec-out'&&command==='screencap'){
 process.stdout.write(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAIAAAASFvFNAAAAC0lEQVR4nGNgwAQAABQAAX3+Hu4AAAAASUVORK5CYII=','base64'));
 process.exit(0);
}
if(kind!=='shell')process.exit(18);
if(command==='getprop'){console.log('Fixture');process.exit(0);}
if(command==='dumpsys'){
 const phase=prior.filter(row=>row[0]==='shell'&&(row[1]==='dumpsys'||row[2]?.startsWith('timeout 5 sh -c '))).length+1;
 const pkg=phase===Number(process.env.UI_FOCUS_DRIFT)?'com.other.app':'com.ss.android.ugc.aweme';
 console.log('mCurrentFocus=Window{abc u0 '+pkg+'/.Detail}');
 process.exit(0);
}
if(command==='am'||command==='input')process.exit(0);
const env={...process.env};
if(env.UI_MODE==='crash-once')env.UI_MODE=command==='-T'?'crash':'ok';
const child=command==='-T'
 ? cp.spawnSync('/bin/sh',['-c',translate(tail[0])],{env})
 : command.includes(' ')
 ? cp.spawnSync('/bin/sh',['-c',translate(command)],{env})
 : cp.spawnSync(command,tail.map(translate),{env});
let stdout=child.stdout??Buffer.alloc(0);
if(command==='-T'&&!tail[0].startsWith('timeout 5 sh -c ')&&process.env.UI_WIRE==='short')stdout=stdout.subarray(0,-7);
if(command==='-T'&&!tail[0].startsWith('timeout 5 sh -c ')&&process.env.UI_WIRE==='short-body'){
 const first=stdout.indexOf(10);
 stdout=Buffer.concat([stdout.subarray(0,first+1),stdout.subarray(first+2)]);
}
if(command==='-T'&&!tail[0].startsWith('timeout 5 sh -c ')&&process.env.UI_WIRE==='wrong-turn'){
 const first=stdout.indexOf(10),fields=stdout.subarray(0,first).toString().split(' ');
 fields[1]+='changed';
 stdout=Buffer.concat([Buffer.from(fields.join(' ')+'\n'),stdout.subarray(first+1)]);
}
process.stdout.write(stdout);
process.stderr.write(child.stderr??Buffer.alloc(0));
process.exit(child.status??19);
`,0o700);
  const env={
    PATH:dir+path.delimiter+process.env.PATH,HOME:dir,NODE_TEST_CONTEXT:'child-v8',
    ...phoneLockFixtureEnv(registry,root),DOUYIN_ADB_BIN:fakeClient,
    DOUYIN_PYTHON_BIN:spawnSync('which',['python3'],{encoding:'utf8'}).stdout.trim(),
    ZJ_ADB_HOST_CONFIG:path.join(dir,'host.json'),WFR_RUN_DIR:dir,DOUYIN_MANAGED_NATIVE_UI:'1',
    UI_DIR:dir,UI_TARGET:target,UI_TRACE:trace,UI_MODE:'ok',
  };
  const call=(overrides={},args=['ui-evidence','fresh'])=>{
    fs.writeFileSync(trace,'');
    fs.rmSync(path.join(dir,'polls'),{force:true});
    const res=spawnSync('/bin/zsh',[controller,'--profile','fixture','--lock-owner','fixture-owner',...args],
      {env:{...env,...overrides},encoding:'utf8',timeout:8500});
    const calls=fs.readFileSync(trace,'utf8').split('\n').filter(Boolean).map(JSON.parse);
    return {...res,calls,polls:fs.existsSync(path.join(dir,'polls'))?fs.readFileSync(path.join(dir,'polls'),'utf8').trim().split('\n').length:0,observations:calls.filter(a=>a[0]==='shell'&&a[1]==='-T'&&!a[2]?.startsWith('timeout 5 sh -c '))};
  };
  const wave = policy => {
    fs.writeFileSync(trace,'');
    const source=fs.readFileSync(controller,'utf8');
    const functions=['_ui_evidence_wave','_is_fresh_share_detail_xml'].map(name=>{
      const pattern=new RegExp('^'+name+'\\(\\) \\{[\\s\\S]*?^\\}','m');
      return source.match(pattern)?.[0]??'';
    }).join('\n');
    const code=String.raw`
require_evidence_id() { :; }
wait_ms() { :; }
ADB="$UI_DIR/adb-managed-client.py"
PHONE_CONTROLLER_DIR="$UI_DIR"
PYTHON_BIN="$DOUYIN_PYTHON_BIN"
EVIDENCE_ROOT="$DOUYIN_PHONE_TMP_ROOT/evidence/fixture"
REMOTE_UI="/sdcard/douyin-leadgen-ui-fixture.xml"
SERIAL=fixture-hardware
DOUYIN_PACKAGE=com.ss.android.ugc.aweme
`+'\n'+functions+'\n_ui_evidence_wave private "$UI_POLICY"';
    const res=spawnSync('/bin/zsh',['-c',code],{env:{...env,UI_POLICY:policy},encoding:'utf8',timeout:5000});
    return {...res,calls:fs.readFileSync(trace,'utf8').split('\n').filter(Boolean).map(JSON.parse)};
  };
  return {call,wave,evidence,remoteOriginal,account};
}

test('实际 CLI 在 owner guard 内读回原 XML，完整普通或动态 idle 树只占一次原生取树',t=>{
  const f=fixture(t);
  for(const mode of ['ok','idle']){
    const r=f.call({UI_MODE:mode});
    assert.equal(r.status,0,r.stderr);
    assert.deepEqual(r.calls.map(a=>a.slice(0,2)),[['get-state'],['shell','-T']]);
    assert.equal(r.stdout,path.join(f.evidence,'fresh.xml')+'\n');
    assert.equal(fs.readFileSync(path.join(f.evidence,'fresh.xml'),'utf8'),original);
    if(mode==='idle')assert.match(r.stderr,/accepted fresh complete hierarchy despite dynamic-page idle warning/);
  }
});

test('暂停前后的独立前台检查仍在，错前台与无原件都不会交出旧树',t=>{
  const f=fixture(t);
  const args=['open-video','7711111111111111111','detail'];
  for(const [env,num] of [
    [{UI_FOCUS_DRIFT:'2'},0],[{UI_FOCUS_DRIFT:'3'},0],
    [{UI_MODE:'crash'},1],[{UI_MODE:'malformed'},1],
    [{UI_WIRE:'short'},1],[{UI_WIRE:'short-body'},1],[{UI_WIRE:'wrong-turn'},1],
  ]){
    const artifact=path.join(f.evidence,'detail-openvideo-w1.xml');
    fs.writeFileSync(artifact,'older file');
    fs.writeFileSync(f.remoteOriginal,'older remote file');
    const r=f.call({DOUYIN_MANAGED_VIDEO_OPEN:'1',...env},args);
    assert.notEqual(r.status,0,r.stdout);
    assert.equal(r.observations.length,num,JSON.stringify(r.calls));
    assert.doesNotMatch(r.stdout,/video_opened=1|visual_required/);
    assert.equal(r.calls.filter(a=>a.includes('127')).length,env.UI_FOCUS_DRIFT==='2'?0:1);
    if(num)assert.equal(fs.existsSync(artifact),false);
    assert.ok(!r.calls.some(a=>a.includes('85')||a.includes('126')),JSON.stringify(r.calls));
  }
});

test('旧 USB 路径保留原有 rm、dump、stat、pull',t=>{
  const f=fixture(t);
  for(const overrides of [{DOUYIN_MANAGED_NATIVE_UI:''},{WFR_COLLECTION_LEAF_SOCKET:'/fixture/old-usb'}]){
    const r=f.call(overrides);
    assert.equal(r.status,0,r.stderr);
    assert.deepEqual(r.calls.map(a=>a.slice(0,2)),[
      ['get-state'],['shell','rm'],['shell','uiautomator'],['shell','stat'],['pull','/sdcard/douyin-leadgen-ui-fixture.xml'],
    ]);
    assert.equal(fs.readFileSync(path.join(f.evidence,'fresh.xml'),'utf8'),original);
  }
});

test('137 落盘的坏原件拒绝，后继依旧凭独立旧时间戳与前台恢复；真缺失可交接视觉',t=>{
  const f=fixture(t);
  const recovered=f.call({UI_MODE:'crash-once'});
  assert.equal(recovered.status,0,recovered.stderr);
  assert.equal(recovered.observations.length,1);
  assert.deepEqual(recovered.calls.slice(2).map(a=>a[1]),[
    'rm',"if [ ! -e '/sdcard/douyin-leadgen-ui-fixture.xml' ] && [ ! -L '/sdcard/douyin-leadgen-ui-fixture.xml' ]; then printf '%s' 'REMOTE_UI_ABSENT_V1'; else exit 1; fi",
    'date','uiautomator','stat','dumpsys','stat','/sdcard/douyin-leadgen-ui-fixture.xml',
  ]);
  assert.equal(fs.readFileSync(path.join(f.evidence,'fresh.xml'),'utf8'),original);
  const absent=f.call({DOUYIN_MANAGED_VIDEO_OPEN:'1',UI_MODE:'absent'},['open-video','7711111111111111111','absent']);
  assert.equal(absent.status,0,absent.stderr);
  assert.match(absent.stdout,/^video_open_status=visual_required$/m);
  assert.match(absent.stdout,/^evidence=.*-video-observation\.png$/m);
  assert.equal(absent.observations.length,1);
  assert.equal(fs.existsSync(path.join(f.evidence,'absent-openvideo-w1.xml')),false);
  assert.equal(absent.calls.filter(a=>a[0]==='exec-out').length,1);
  assert.ok(!absent.calls.some(a=>a.includes('85')||a.includes('126')||a[0]==='pull'));
});

test('受管账号保留本人判据并单次取回树，空闲缺树仅交回视觉',t=>{
  const f=fixture(t);
  for(const mode of ['--single-dump','--verify-own-profile']){
    const account=f.call({UI_TARGET:f.account},['account-current','fixture-owner-account',mode]);
    assert.equal(account.status,0,account.stderr);
    assert.match(account.stdout,/^douyin_id=testaccount$/m);
    assert.equal(account.observations.length,1);
    assert.equal(account.calls.filter(a=>a[1]==='dumpsys').length,1);
    assert.ok(!account.calls.some(a=>a[0]==='pull'||a.includes('tap')));
  }
  const absent=f.call({UI_MODE:'absent'},['account-current','fixture-owner-no-tree','--single-dump']);
  assert.equal(absent.status,0,absent.stderr);
  assert.equal(absent.stdout.trim(),'account_status=visual_required');
  assert.equal(absent.observations.length,1);
  for (const bad of ['malformed','crash']){
    const rejected=f.call({UI_MODE:bad},['account-current','fixture-owner-bad','--single-dump']);
    assert.notEqual(rejected.status,0);
    assert.doesNotMatch(rejected.stdout,/douyin_id=|visual_required/);
  }
});

test('同一行出现多个前台组件时继续等待下一次唯一结果',t=>{
  const f=fixture(t);
  const res=f.call({UI_POLL_FORBID:'ambiguous',DOUYIN_MANAGED_VIDEO_OPEN:'1',UI_MODE:'absent'},['open-video','7711111111111111111','ambiguous']);
  assert.equal(res.status,0,res.stderr);
  assert.equal(res.polls,2);
  assert.equal(res.calls.filter(a=>a.at(-1).startsWith('timeout 5 sh -c ')).length,1);
});

test('固定云机一次等待视频前台，只读前台并在应用匹配后继续',t=>{
  const f=fixture(t);
  const moving=f.call({UI_POLL_FORBID:'late',DOUYIN_MANAGED_VIDEO_OPEN:'1',UI_MODE:'absent'},['open-video','7711111111111111111','moving']);
  assert.equal(moving.status,0,moving.stderr);
  assert.equal(moving.polls,3);
  assert.equal(moving.calls.filter(a=>a.at(-1).startsWith('timeout 5 sh -c ')).length,1);
  const error=f.call({UI_POLL_FORBID:'error',DOUYIN_MANAGED_VIDEO_OPEN:'1'},['open-video','7711111111111111111','error']);
  assert.notEqual(error.status,0);
  assert.match(error.stderr,/bounded device foreground read failed/);
  const failed=f.call({UI_POLL_FORBID:'1',DOUYIN_MANAGED_VIDEO_OPEN:'1'},['open-video','7711111111111111111','poll']);
  assert.notEqual(failed.status,0,failed.stdout);
  const waits=failed.calls.filter(a=>a[0]==='shell'&&a.at(-1).startsWith('timeout 5 sh -c '));
  assert.equal(waits.length,1);
  assert.ok(!failed.calls.some(a=>a.includes('input')||a.includes('uiautomator')));
});

test('verified-share 保留原专用读回',t=>{
  const f=fixture(t);
  const share=f.wave('verified-seed-share');
  assert.equal(share.status,0,share.stderr);
  assert.deepEqual(share.calls.map(a=>a.slice(0,2)),[
    ['shell','rm'],['shell','uiautomator'],['shell','stat'],['pull','/sdcard/douyin-leadgen-ui-fixture.xml'],
  ]);
  assert.equal(fs.readFileSync(path.join(f.evidence,'private.xml'),'utf8'),original);
});

test('受管 TCP 用完整树定位筛选时省掉入口截图，缺控件及旧路径保留截图',t=>{
 const temp=fs.mkdtempSync(path.join(tmpdir(),'managed-filter-replay-'));
 t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
 const source=fs.readFileSync(new URL('../douyin-phone-adb',import.meta.url),'utf8');
 const functions=['search_time_layer','results_controls_from_xml','_node_center_by_regex','filter_option_grid_index']
  .map(name=>{
   const start=source.indexOf('\n'+name+'() {');
   assert.ok(start>=0,name);
   return source.slice(start,source.indexOf('\n}\n',start)+2);
  }).join('\n');
 const adb=path.join(temp,'adb-managed-client.py'), trace=path.join(temp,'trace');
 fs.writeFileSync(adb,'#!/bin/sh\nexit 0\n',{mode:0o700});
 const tree=fs.readFileSync(new URL('./fixtures/real-search-results-tabbar.xml',import.meta.url),'utf8');
 const sourceTree=path.join(temp,'source.xml');
 const code=String.raw`
ADB="$TMP_FIXTURE/adb-managed-client.py"
PHONE_CONTROLLER_DIR="$TMP_FIXTURE"
EVIDENCE_ROOT="$TMP_FIXTURE"
DOUYIN_PACKAGE=com.ss.android.ugc.aweme
SERIAL=fixture
require_evidence_id() { :; }
die() { print -u2 -- "$1"; exit 2; }
foreground_package() { print -- com.ss.android.ugc.aweme; }
_ui_evidence_wave() { /bin/cp "$TMP_FIXTURE/source.xml" "$EVIDENCE_ROOT/$1.xml"; print -r -- "$EVIDENCE_ROOT/$1.xml"; }
snapshot_evidence() { print -r -- "$1" >> "$TRACE"; print -r -- "$EVIDENCE_ROOT/$1.png"; }
locate_cached() { print -r -- "vision-$1" >> "$TRACE"; print -- '100 100'; }
tap_filter_option() { :; }
verify_filter_visual() { print -r -- "checked-$1" >> "$TRACE"; }
locate_filter_action_button() { print -- '120 120'; }
wait_ms() { :; }
print_jpg_line() { :; }
`+'\n'+functions+'\nsearch_time_layer six_months fixture-filter';
 for(const [label,mode,input,expected] of [
  ['managed tree','1',tree,[]],
  ['managed visual','1',tree.replace(/<node[^>]*content-desc="筛选，按钮"[^>]*\/>/,''),['fixture-filter-pretab','vision-vtab','vision-fbtn']],
  ['legacy tree','0',tree,['fixture-filter-pretab']],
 ]){
  fs.writeFileSync(sourceTree,input);
  fs.writeFileSync(trace,'');
  const run=spawnSync('/bin/zsh',['-c',code],{encoding:'utf8',timeout:5000,env:{
   TMP_FIXTURE:temp,TRACE:trace,PATH:process.env.PATH,DOUYIN_MANAGED_NATIVE_UI:mode,
   WFR_RUN_DIR:temp,ZJ_ADB_HOST_CONFIG:path.join(temp,'policy.json'),
  }});
  assert.equal(run.status,0,run.stderr);
  assert.equal(fs.readFileSync(path.join(temp,'fixture-filter-pretab-guard.xml'),'utf8'),input,label);
  const events=fs.readFileSync(trace,'utf8').trim().split('\n');
  assert.deepEqual(events,[
   ...expected,'fixture-filter-panel1','checked-panel','fixture-filter-selected','checked-selected',
   'fixture-filter-results','checked-results',
  ],label);
 }
});
