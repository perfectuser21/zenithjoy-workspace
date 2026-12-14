import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import YAML from 'yaml';
const workflow=YAML.parse(readFileSync(new URL('../../ci-l3-code.yml',import.meta.url),'utf8'));
const ids=['openclaw-os-packages','openclaw-pillow'];
function setup(w=workflow){return ids.map(id=>w.jobs['openclaw-scripts-test'].steps.find(s=>s.id===id));}
function validate(w){
 assert.equal(w.jobs['openclaw-scripts-test']['timeout-minutes'],20);
 for(const [i,s] of setup(w).entries()){
  assert.ok(s,`missing separately visible dependency phase ${ids[i]}`);
  assert.equal(s['timeout-minutes'],i===0?6:2);assert.equal(s['continue-on-error'],undefined);assert.equal(s.if,undefined);
  assert.match(s.run,/PREFLIGHT_START/);assert.match(s.run,/PREFLIGHT_DONE/);assert.match(s.run,new RegExp('timeout '+[300,60][i]+'s '));
 }
 assert.match(setup(w)[0].run,/for pair in zsh:zsh xmllint:libxml2-utils ffmpeg:ffmpeg/);assert.match(setup(w)[0].run,/prepare-openclaw-os-packages\.sh --runner-sources .*"\$\{missing\[@\]\}"/);
 assert.match(setup(w)[1].run,/pip install.*Pillow/);
}
test('依赖准备保留有界系统包与Pillow阶段，整组上限20分钟且保留全量检查',()=>validate(workflow));
function invoke(t,failed='',present=[],broken='',expired=false){
 validate(workflow);const top=mkdtempSync(join(tmpdir(),'ci-dependency-preflight-'));t.after(()=>rmSync(top,{recursive:true,force:true}));
 const trace=join(top,'trace');
 const put=(name,script)=>writeFileSync(join(top,name),'#!/bin/sh\n'+script+'\n',{mode:0o755});
 put('timeout','printf "timeout %s\\n" "$*" >> "$DEPENDENCY_TRACE"; if [ "$1 $2 $3" = "-k 5s 60s" ]; then shift 3; exec "$@"; fi; case "$*" in *"prepare-openclaw-os-packages.sh"*) [ "$DEPENDENCY_EXPIRED" != 1 ] || exit 124;; esac; shift; exec "$@"');put('sudo','if [ "$1" = chown ]; then exit 0; fi; if [ "$1" = -u ]; then [ "$2" = _apt ] && [ "$DEPENDENCY_FAILED" != sandbox ] || exit 1; shift 2; [ "$1" != /usr/bin/test ] || exit 0; fi; exec "$@"');
 put('env','exec /usr/bin/env "$@"');
 put('dirname','exec /usr/bin/dirname "$@"');
 const source=join(top,'ubuntu.sources'),mirrors=join(top,'apt-mirrors.txt');
 writeFileSync(source,'Types: deb\nURIs: mirror+file:/etc/apt/apt-mirrors.txt\nSuites: noble noble-updates noble-backports\nComponents: main universe restricted multiverse\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n');writeFileSync(mirrors,'https://archive.ubuntu.com/ubuntu/\n');
 put('bash','script=$1; mode=$2; printf "helper-root %s\\n" "$3" >> "$DEPENDENCY_TRACE"; shift 5; exec /bin/bash "$script" "$mode" "$DEPENDENCY_BIN" "$DEPENDENCY_SOURCE" "$DEPENDENCY_MIRRORS" "$@"');
 put('apt-get',`printf "apt %s\\n" "$*" >> "$DEPENDENCY_TRACE"
 case "$*" in *update*) phase=apt-index;; *) phase=os-packages;; esac
 case " $* " in *' --simulate '*)
   for pkg in zsh libxml2-utils ffmpeg; do
    case " $* " in *" $pkg "*) printf 'Inst %s (1.0 Ubuntu:24.04/noble [amd64])\\n' "$pkg";; esac
   done
   exit 0;;
 esac
 case " $* " in *' download '*)
   for arg in "$@"; do case "$arg" in zsh=*|libxml2-utils=*|ffmpeg=*) printf 'signed fixture\\n' > "\${arg%=*}_\${arg#*=}_amd64.deb";; esac; done
   exit 0;;
 esac
 [ "$DEPENDENCY_FAILED" != "$phase" ] || exit 43
 if [ "$phase" = os-packages ]; then
  for pair in zsh:zsh libxml2-utils:xmllint ffmpeg:ffmpeg; do
   pkg="\${pair%%:*}"; tool="\${pair#*:}"
   case " $* " in *" $pkg "*)
    printf '#!/bin/sh\n' > "$DEPENDENCY_BIN/$tool"
    printf 'printf "tool %s %%s\\n" "$*" >> "$DEPENDENCY_TRACE"\n' "$tool" >> "$DEPENDENCY_BIN/$tool"
    printf '[ "$DEPENDENCY_BROKEN" != "%s" ] || exit 44\n' "$tool" >> "$DEPENDENCY_BIN/$tool"
    /bin/chmod +x "$DEPENDENCY_BIN/$tool";;
   esac
  done
 fi`);
 put('apt-cache',`for arg in "$@"; do
  case "$arg" in
    zsh=1.0|libxml2-utils=1.0|ffmpeg=1.0)
      name=\${arg%=*}
      printf 'Package: %s\\nVersion: 1.0\\nArchitecture: amd64\\nFilename: pool/%s.deb\\nSHA256: %s\\n\\n' "$name" "$name" 98f94eb37bcac03f29525ac715a1feae25e65a167b531037d8cb963acc785ed2;;
  esac
 done`);
 put('python3','case "$1" in -|*/verify-apt-package-hashes.py) exec /usr/bin/python3 "$@";; esac; printf "python %s\\n" "$*" >> "$DEPENDENCY_TRACE"; [ "$DEPENDENCY_FAILED" != pillow ] || exit 43');
 for(const name of present)put(name,'printf "tool '+name+' %s\\n" "$*" >> "$DEPENDENCY_TRACE"; [ "$DEPENDENCY_BROKEN" != "'+name+'" ] || exit 44');
 let output='',status=0;
 for(const s of setup()){
  const r=spawnSync('/bin/bash',['-e','-o','pipefail','-c',s.run],{env:{...process.env,PATH:top,RUNNER_TEMP:join(top,'private-runner-temp'),DEPENDENCY_BIN:top,DEPENDENCY_SOURCE:source,DEPENDENCY_MIRRORS:mirrors,DEPENDENCY_TRACE:trace,DEPENDENCY_FAILED:failed,DEPENDENCY_BROKEN:broken,DEPENDENCY_EXPIRED:expired?'1':'0'},encoding:'utf8',timeout:5000});
  output+=r.stdout+r.stderr;status=r.status;if(status!==0)break;
 }
 return {status,output,trace:readFileSync(trace,'utf8')};
}
test('实际阶段命令包含所有原依赖，成功才发DONE',t=>{const r=invoke(t);assert.equal(r.status,0,r.output);assert.match(r.trace,/apt .*update/);assert.match(r.trace,/apt .*install.*zsh libxml2-utils ffmpeg/);assert.match(r.trace,/pip install.*Pillow/);assert.equal((r.output.match(/PREFLIGHT_DONE/g)||[]).length,2);});
for(const [phase,finished] of [['apt-index',0],['os-packages',0],['pillow',1]])test('依赖失败保留精确阶段且不执行后续：'+phase,t=>{
 const r=invoke(t,phase);
 assert.equal(r.status,43,r.output);
 assert.equal((r.output.match(/PREFLIGHT_DONE/g)||[]).length,finished);
 if(phase==='apt-index'){
  assert.match(r.output,/PREFLIGHT_APT_STAGE original-index start/);
  assert.doesNotMatch(r.trace,/^apt .* install -y /m);
 }
 if(phase==='os-packages')assert.match(r.output,/PREFLIGHT_APT_STAGE verified-peer-install start/);
 if(phase!=='pillow')assert.doesNotMatch(r.output,/PREFLIGHT_START pillow/);
});
test('准备阶段缺失/放行失败/扩大总时限仍被守卫拒绝',()=>{
 for(const mutate of [w=>{w.jobs['openclaw-scripts-test']['timeout-minutes']=13;},w=>{w.jobs['openclaw-scripts-test'].steps=w.jobs['openclaw-scripts-test'].steps.filter(s=>s.id!==ids[0]);},w=>{setup(w)[0]['continue-on-error']=true;}]){const w=structuredClone(workflow);mutate(w);assert.throws(()=>validate(w));}
});

test('已有ffmpeg不重复下载其依赖，确实缺zsh/xmllint仍安装',t=>{const r=invoke(t,'',['ffmpeg']);assert.equal(r.status,0,r.output);const install=r.trace.split('\n').find(l=>l.startsWith('apt ')&&l.includes(' install -y '));assert.ok(install);assert.match(install,/zsh libxml2-utils/);assert.doesNotMatch(install,/\bffmpeg\b/);});
test('三工具已存在不发apt install，但必须真实执行三种版本核验',t=>{const r=invoke(t,'',['zsh','xmllint','ffmpeg']);assert.equal(r.status,0,r.output);assert.doesNotMatch(r.trace,/apt .*install/);for(const name of ['zsh','xmllint','ffmpeg']){assert.match(r.output,new RegExp('PREFLIGHT_TOOL '+name+' path='));assert.match(r.trace,new RegExp('tool '+name+' --?version'));}});
test('只有xmllint缺失只安装libxml2-utils，不重新安装其余两种工具',t=>{const r=invoke(t,'',['zsh','ffmpeg']);assert.equal(r.status,0,r.output);const install=r.trace.split('\n').find(l=>l.startsWith('apt ')&&l.includes(' install -y '));assert.match(install,/libxml2-utils/);assert.doesNotMatch(install,/\bzsh\b|\bffmpeg\b/);});
test('install请求超时20秒/失败文件仅重试1次，外层限定300秒',t=>{const r=invoke(t);assert.equal(r.status,0,r.output);const line=r.trace.split('\n').find(l=>l.startsWith('apt ')&&l.includes(' install ')&&!l.includes('--simulate'));assert.match(r.trace,/timeout 300s bash .*prepare-openclaw-os-packages/);for(const option of ['Acquire::Retries=1','Acquire::http::Timeout=20','Acquire::https::Timeout=20','DPkg::Lock::Timeout=20'])assert.ok(line.includes(option),option);});
test('PATH可找到但真实工具不可执行时硬失败，不发OS完成或进Pillow',t=>{const r=invoke(t,'',['zsh','xmllint','ffmpeg'],'ffmpeg');assert.equal(r.status,44,r.output);assert.doesNotMatch(r.output,/PREFLIGHT_DONE os-packages|PREFLIGHT_START pillow/);assert.doesNotMatch(r.trace,/pip install/);});
test('安装失败前也保留三工具实际已有路径/缺失证据',t=>{const r=invoke(t,'os-packages',['ffmpeg']);assert.equal(r.status,43,r.output);assert.match(r.output,/PREFLIGHT_TOOL ffmpeg existing_path=\S+/);assert.match(r.output,/PREFLIGHT_TOOL zsh existing_path=missing/);assert.match(r.output,/PREFLIGHT_TOOL xmllint existing_path=missing/);assert.doesNotMatch(r.output,/PREFLIGHT_DONE os-packages/);});

test('仅OS安装采用300秒外层与6分钟step，其余阶段预算保持',()=>{const steps=setup();assert.equal(steps[0]['timeout-minutes'],6);assert.match(steps[0].run,/timeout 300s /);assert.equal(workflow.jobs['openclaw-scripts-test']['timeout-minutes'],20);assert.equal(steps[1]['timeout-minutes'],2);});
test('实际bash中OS外层300秒耗尽仍硬失败且不执行Pillow/测试',t=>{const r=invoke(t,'',[], '',true);assert.equal(r.status,124,r.output);assert.doesNotMatch(r.output,/PREFLIGHT_DONE os-packages|PREFLIGHT_START pillow/);assert.doesNotMatch(r.trace,/pip install/);assert.match(r.trace,/timeout 300s bash .*prepare-openclaw-os-packages/);});

test('缺工具时校验两个签名源并从已验对照源安装，已有工具时不调用APT',t=>{
 for(const step of workflow.jobs['openclaw-scripts-test'].steps){
  assert.doesNotMatch(step.run??'',/apt-get[^\n]*\bupdate\b/);
 }
 const missing=invoke(t,'',['zsh','ffmpeg']);
 assert.equal(missing.status,0,missing.output);
 assert.match(missing.trace,/^helper-root \/tmp$/m);
 const apt=missing.trace.split('\n').filter(line=>line.startsWith('apt '));
 const updates=apt.filter(line=>line.endsWith(' update'));
 assert.equal(updates.length,2);
 assert.ok(updates.some(line=>line.includes('/original.sources') && line.includes('/original-lists')));
 assert.ok(updates.some(line=>line.includes('/ubuntu.sources') && line.includes('/lists')));
 assert.ok(updates.every(line=>line.includes('APT::Update::Error-Mode=any')));
 assert.match(missing.output,/PREFLIGHT_APT_PACKAGE_HASHES identical packages=1/);
 assert.match(missing.output,/PREFLIGHT_APT_ARCHIVES verified packages=1/);
 const installs=apt.filter(line=>line.includes(' install -y '));
 assert.equal(installs.length,1);
 assert.match(installs[0],/\/ubuntu\.sources.* --no-install-recommends.* --no-download --no-remove install -y libxml2-utils$/);
 const present=invoke(t,'',['zsh','xmllint','ffmpeg']);
 assert.equal(present.status,0,present.output);
 assert.doesNotMatch(present.trace,/^apt /m);
});

test('软件包准备拒绝 _apt 无法访问的工作目录，避免退回 root 下载',t=>{
 const r=invoke(t,'sandbox');
 assert.equal(r.status,1,r.output);
 assert.match(r.output,/APT_SANDBOX_PATH_INACCESSIBLE/);
 assert.doesNotMatch(r.trace,/^apt /m);
});
