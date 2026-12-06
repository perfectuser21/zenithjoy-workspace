import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';

const source=readFileSync(new URL('../douyin-phone-adb',import.meta.url),'utf8');
const original=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAIAAAASFvFNAAAAC0lEQVR4nGNgwAQAABQAAX3+Hu4AAAAASUVORK5CYII=','base64');
const packageName='com.ss.android.ugc.aweme';

function observe(t,{before=packageName,after=packageName,mode='ok',managed=true,scoped=false}={}){
 const root=mkdtempSync(join(tmpdir(),'managed-focused-png-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const put=(name,content,mode=0o700)=>writeFileSync(join(root,name),content,{mode});
 put('original.png',original);
 put('adb-managed-client.py',`#!/bin/sh
echo call >> "$TEST_DIR/calls"
[ "$1" = -s ] && [ "$2" = fixture ] || exit 1
shift 2
case "$1" in
 shell) shift; if [ "$1" = -T ]; then shift
   case "$TEST_MODE" in
    no-marker) /bin/sh -c "$1" 2>/dev/null; exit $?;;
    extra-marker) /bin/sh -c "$1"; echo unexpected >&2; exit 0;;
   esac
   exec /bin/sh -c "$1"
  fi; exec "$@" ;;
 exec-out) shift; exec "$@" ;;
 *) exit 1 ;;
esac
`);
 put('dumpsys',`#!/bin/sh
[ "$*" = "window displays" ] || exit 1
pkg="$TEST_BEFORE"
if [ -f "$TEST_DIR/seen" ]; then pkg="$TEST_AFTER"; fi
echo 1 >> "$TEST_DIR/seen"
case "$pkg" in
 multiple) echo 'mCurrentFocus=Window{abc u0 com.ss.android.ugc.aweme/.A com.other/.B}';;
 *) echo "mCurrentFocus=Window{abc u0 $pkg/.Page}";;
esac
`);
 put('screencap',`#!/bin/sh
[ "$1" = -p ] || exit 1
echo 1 >> "$TEST_DIR/captured"
case "$TEST_MODE" in
 short) head -c 30 "$TEST_DIR/original.png";;
 extra) cat "$TEST_DIR/original.png"; printf x;;
 failed) cat "$TEST_DIR/original.png"; exit 1;;
 timeout) cat "$TEST_DIR/original.png"; exit 124;;
 *) cat "$TEST_DIR/original.png";;
esac
`);
 const names=['require_evidence_id','focused_window','_foreground_is_exact_douyin','_snapshot_matches_screen','_capture_managed_focused_png','_capture_focused_douyin_png'];
 const functions=names.map(name=>source.match(new RegExp('^'+name+'\\(\\) \\{[\\s\\S]*?^\\}','m'))?.[0]??'').join('\n');
 const env={...process.env,ADB:join(root,'adb-managed-client.py'),SERIAL:'fixture',PHONE_CONTROLLER_DIR:root,
   DOUYIN_MANAGED_PNG_CAPTURE:'1',DOUYIN_MANAGED_NATIVE_UI:managed?'1':'0',WFR_COLLECTION_LEAF_SOCKET:scoped?'/fixture/socket':'',
   WFR_RUN_DIR:root,ZJ_ADB_HOST_CONFIG:join(root,'policy.json'),DOUYIN_PACKAGE:packageName,
   SCREEN_W:'3',SCREEN_H:'2',EVIDENCE_ROOT:root,PYTHON_BIN:'python3',
   TEST_DIR:root,TEST_BEFORE:before,TEST_AFTER:after,TEST_MODE:mode,PATH:root+':'+process.env.PATH};
 put('result.png','stale');
 const result=spawnSync('/bin/zsh',['-c','setopt extendedglob\n'+functions+'\n_capture_focused_douyin_png result'],{env,timeout:6000,encoding:'utf8'});
 const count=name=>existsSync(join(root,name))?readFileSync(join(root,name),'utf8').trim().split('\n').length:0;
 return {result,path:join(root,'result.png'),calls:count('calls'),checks:count('seen'),captures:count('captured')};
}

test('受管云手机单连接读取双前台和原始 PNG，旧传输保留分次查询',t=>{
 for(const [opts,calls] of [[{},1],[{managed:false},3],[{scoped:true},3]]){
  const r=observe(t,opts);
  assert.equal(r.result.status,0,r.result.stderr);
  assert.equal(r.calls,calls);
  assert.equal(r.checks,2);
  assert.equal(r.captures,1);
  assert.deepEqual(readFileSync(r.path),original);
 }
});

test('前台不唯一、不同应用、截图不完整或远端失败都不返回成品',t=>{
 for(const [opts,captures] of [[{before:'other.app'},0],[{before:'multiple'},0],[{after:'other.app'},1],
  [{after:'multiple'},1],[{mode:'short'},1],[{mode:'extra'},1],[{mode:'timeout'},1],[{mode:'failed'},1],[{mode:'no-marker'},1],[{mode:'extra-marker'},1]]){
  const r=observe(t,opts);
  assert.notEqual(r.result.status,0,JSON.stringify(opts));
  assert.equal(r.captures,captures,JSON.stringify(opts));
  assert.equal(r.calls,1);
  assert.equal(existsSync(r.path),false);
 }
});
