// drift-check.sh 回归测试(0929 防漂移守卫)。
// 事故: deploy.sh 只能人工触发且无对账,09-27 只手拷了 xian-m4,xian-m1 跑了一天旧版无人发现。
// 做法: 临时 git 仓库当"origin/main"(DRIFT_REF=HEAD + DRIFT_SKIP_FETCH=1),PATH 前置假 ssh——
//       假 ssh 把 <host> 映射到 $FAKE/hosts/<host> 当 HOME,本地真跑远端命令(stdin 透传),
//       notify-bark.js 调用只记日志并回 BARK_OK。清单解析直接吃仓库里真实的 deploy.sh。
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, chmodSync, mkdirSync, existsSync, rmSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = join(HERE, "..");
const SCRIPT = join(SRC, "drift-check.sh");

const FAKE_SSH = `#!/bin/bash
# 跳过 -o xxx 等选项,第一个非选项参数是 host,其余是远端命令
while [ $# -gt 0 ]; do
  case "$1" in
    -o|-p|-i|-l) shift 2;;
    -*) shift;;
    *) break;;
  esac
done
host="$1"; shift
printf '%s %s\\n' "$host" "$*" >> "$FAKE/ssh-calls.log"
case "$*" in
  *notify-bark.js*) [ -f "$FAKE/bark-fail" ] && exit 0; echo BARK_OK; exit 0;;
esac
[ -e "$FAKE/hosts/$host/UNREACHABLE" ] && { echo "ssh: connect to host $host: timed out" >&2; exit 255; }
export HOME="$FAKE/hosts/$host"
cd "$HOME" || exit 255
exec sh -c "$*"
`;

// 最小 deploy.sh: 数组形状与真实 deploy.sh 一致(多行 + 单行 + 注释)
const MINI_DEPLOY = `#!/bin/bash
MMV_JS_FILES=(
  a.js b.js  # 注释里的 fake.js 不算
)
MMV_TOPLEVEL_FILES=(sop.txt)
DEVICE_CTL_FILES=(
  ctl
)
DEVICE_CTL_DIRS=(bin-harvest .local/bin)
DEVICE_SH_FILES=(
  run.sh
)
DEVICE_NODE_FILES=(led.mjs)
`;
const FILES = { "a.js": "A1\n", "b.js": "B1\n", "sop.txt": "SOP\n", ctl: "CTL\n", "run.sh": "RUN\n", "led.mjs": "LED\n" };

function git(cwd, ...args) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

function setup() {
  const fake = mkdtempSync(join(tmpdir(), "drift-"));
  const repo = join(fake, "repo");
  const d = join(repo, "services", "phone-adb-controller");
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, "deploy.sh"), MINI_DEPLOY);
  writeFileSync(join(d, "deployment-protocol.json"),JSON.stringify({protocol:'phone-package-transaction-v1'}));
  for (const [f, c] of Object.entries(FILES)) writeFileSync(join(d, f), c);
  git(repo, "init", "-q");
  git(repo, "-c", "user.email=t@t", "-c", "user.name=t", "add", "-A");
  git(repo, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "--no-verify", "-qm", "init");
  const bin = join(fake, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "ssh"), FAKE_SSH);
  chmodSync(join(bin, "ssh"), 0o755);
  const put = (host, rel, content) => {
    const p = join(fake, "hosts", host, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, content);
  };
  // 三台全部部署成一致状态
  for (const f of ["a.js", "b.js"]) put("mmv", `.openclaw/leadgen-scripts/${f}`, FILES[f]);
  put("mmv", ".openclaw/sop.txt", FILES["sop.txt"]);
  for (const h of ["xian-m4", "xian-m1"]) {
    for (const f of ["run.sh", "led.mjs", "ctl"]) put(h, `bin-harvest/${f}`, FILES[f]);
    put(h, ".local/bin/ctl", FILES.ctl);
  }
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    FAKE: fake,
    DRIFT_REPO: repo,
    DRIFT_REF: "HEAD",
    DRIFT_SKIP_FETCH: "1",
    DRIFT_STATE_DIR: join(fake, "state"),
    DRIFT_DATE: "20260929",
    DRIFT_DEVICE_HOSTS: "xian-m4 xian-m1", // 显式额外目标仍可检查；生产默认只M4。
  };
  return {
    fake, repo, env, put,
    run(extraEnv = {}, args = []) { return spawnSync("bash", [SCRIPT, ...args], { encoding: "utf8", env: { ...env, ...extraEnv }, timeout: 60000 }); },
    barks() {
      const p = join(fake, "ssh-calls.log");
      if (!existsSync(p)) return [];
      return readFileSync(p, "utf8").split("\n").filter((l) => l.includes("notify-bark.js")).map((l) => {
        const m = l.match(/notify-bark\.js (\S+) (\S+)/);
        return { host: l.split(" ")[0], title: Buffer.from(m[1], "base64").toString(), body: Buffer.from(m[2], "base64").toString() };
      });
    },
    cleanup() { rmSync(fake, { recursive: true, force: true }); },
  };
}

test("--list: 从真实 deploy.sh 解析出全部部署目标(两个控制器目录/账本/SOP 都在)", () => {
  // Pilot不继承HOME；只读夹具使用自己的状态目录，不借开发机配置。
  const stateDir = mkdtempSync(join(tmpdir(), "drift-list-state-"));
  const env = { ...process.env, DRIFT_REPO: join(SRC, "..", ".."), DRIFT_REF: "HEAD", DRIFT_SKIP_FETCH: "1", DRIFT_STATE_DIR: stateDir };
  delete env.HOME;
  let r;
  try {
    r = spawnSync("bash", [SCRIPT, "--list"], { encoding: "utf8", env, timeout: 60000 });
  } finally { rmSync(stateDir, { recursive: true, force: true }); }
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.split("\n").filter(Boolean);
  // --list读取DRIFT_REF=HEAD；期望也取同一固定commit，避免把未提交工作树与HEAD混比。
  const deploy = spawnSync("git", ["-C", SRC, "show", "HEAD:services/phone-adb-controller/deploy.sh"], {encoding:"utf8"}).stdout;
  const arr = (name) => {
    const m = deploy.match(new RegExp(`^${name}=\\(([\\s\\S]*?)\\)`, "m"));
    return m ? m[1].split("\n").map((l) => l.replace(/#.*/, "")).join(" ").split(/\s+/).filter(Boolean) : [];
  };
  const expected = arr("MMV_JS_FILES").length + arr("MMV_TOPLEVEL_FILES").length + arr("MMV_PROBE_FILES").length + arr("MMV_BIN_FILES").length
    + (arr("DEVICE_SH_FILES").length + arr("DEVICE_NODE_FILES").length + arr("DEVICE_PLAN_FILES").length
      + arr("DEVICE_CTL_FILES").length * arr("DEVICE_CTL_DIRS").length)
    + arr("DEVICE_RPC_PROBE_FILES").length * 3
    + (deploy.includes("RELEASE_EVIDENCE_FILES=(") ? arr("RELEASE_EVIDENCE_FILES").length * 3 : 0);
  assert.equal(lines.length, expected);
  assert.ok(!lines.some(line=>line.includes("cmdr-escort.txt")));
  assert.ok(lines.every(line=>!line.startsWith('xian-m1 ')));
  for (const want of [
    "mmv .openclaw/leadgen-scripts/notify-bark.js notify-bark.js",
    "mmv .openclaw/cmdr-stream.txt cmdr-stream.txt",
    "mmv bin/log-bridge-liveness.sh log-bridge-liveness.sh",
    "mmv bin/escort-claude-escalation.sh escort-claude-escalation.sh",
    "xian-m4 bin-harvest/ledger.mjs ledger.mjs",
    "xian-m4 bin-harvest/harvest-cron.sh harvest-cron.sh",
    "xian-m4 bin-harvest/wf-run.sh wf-run.sh",
    "xian-m4 bin-harvest/discover-keyword.sh discover-keyword.sh",
    "xian-m4 bin-harvest/plans/keyword_acquisition.plan plans/keyword_acquisition.plan",
    "xian-m4 bin-harvest/plans/benchmark_link_acquisition.plan plans/benchmark_link_acquisition.plan",
    "xian-m4 .local/bin/douyin-phone-adb douyin-phone-adb",
    "xian-m4 bin-harvest/douyin-phone-adb douyin-phone-adb",
  ]) assert.ok(lines.includes(want), `缺 ${want}\n${r.stdout}`);
});

test('配套Skill与引用文件在设备和MMV两个正式路径都纳入漂移检查',()=>{
  const c=setup();
  try{
    const d=join(c.repo,'services','phone-adb-controller');
    const paths=['skills/douyin-leadgen-103/SKILL.md','skills/douyin-leadgen-103/references/runtime-calls.json'];
    writeFileSync(join(d,'deploy.sh'),MINI_DEPLOY+'\nDEVICE_RPC_PROBE_FILES=('+paths.join(' ')+')\n');
    git(c.repo,'-c','user.email=t@t','-c','user.name=t','add','-A');
    git(c.repo,'-c','user.email=t@t','-c','user.name=t','commit','--no-verify','-qm','skill manifest');
    const r=c.run({},['--list']);
    assert.equal(r.status,0,r.stderr);
    const lines=r.stdout.trim().split('\n');
    for(const path of paths)for(const [host,dir] of [['mmv','bin-harvest'],['mmv','.openclaw/leadgen-scripts'],['xian-m4','bin-harvest']]){
      assert.ok(lines.includes(host+' '+dir+'/'+path+' '+path),'漏检查 '+host+':'+dir+'/'+path);
    }
  }finally{c.cleanup();}
});

test("--list: 注释里的文件名不算,单行数组也能解析", () => {
  const c = setup();
  try {
    const r = c.run({}, ["--list"]);
    assert.equal(r.status, 0, r.stderr);
    const lines = r.stdout.split("\n").filter(Boolean);
    assert.equal(lines.length, 3 + 2 * 4);
    assert.ok(!r.stdout.includes("fake.js"));
    assert.ok(lines.includes("mmv .openclaw/sop.txt sop.txt"));
    assert.ok(lines.includes("xian-m1 .local/bin/ctl ctl"));
  } finally { c.cleanup(); }
});

test("三台一致: exit 0,不告警", () => {
  const c = setup();
  try {
    const r = c.run();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /DRIFT_CHECK OK/);
    assert.equal(c.barks().length, 0);
  } finally { c.cleanup(); }
});

test("不一致+缺失: exit 1,列出文件,只经 mmv 告警一次", () => {
  const c = setup();
  try {
    c.put("xian-m1", "bin-harvest/run.sh", "RUN-OLD\n");
    rmSync(join(c.fake, "hosts", "xian-m4", ".local", "bin", "ctl"));
    const r = c.run();
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /DRIFT xian-m1:bin-harvest\/run\.sh/);
    assert.match(r.stdout, /MISSING xian-m4:\.local\/bin\/ctl/);
    assert.doesNotMatch(r.stdout, /xian-m4:bin-harvest\/run\.sh/);
    const b = c.barks();
    assert.equal(b.length, 1);
    assert.equal(b[0].host, "mmv");
    assert.match(b[0].title, /漂移/);
    assert.match(b[0].body, /xian-m1:bin-harvest\/run\.sh/);
    assert.match(b[0].body, /xian-m4:\.local\/bin\/ctl/);
  } finally { c.cleanup(); }
});

test("同日同一组不一致不重复告警;不一致集合变化或换日再告警", () => {
  const c = setup();
  try {
    c.put("xian-m1", "bin-harvest/run.sh", "RUN-OLD\n");
    assert.equal(c.run().status, 1);
    assert.equal(c.run().status, 1);
    assert.equal(c.barks().length, 1, "同日同组只告警一次");
    c.put("mmv", ".openclaw/leadgen-scripts/a.js", "A-OLD\n");
    assert.equal(c.run().status, 1);
    assert.equal(c.barks().length, 2, "不一致集合变了要再告警");
    assert.equal(c.run({ DRIFT_DATE: "20260930" }).status, 1);
    assert.equal(c.barks().length, 3, "换日再告警");
  } finally { c.cleanup(); }
});

test("告警发送失败不记 marker,下次重试", () => {
  const c = setup();
  try {
    c.put("xian-m1", "bin-harvest/run.sh", "RUN-OLD\n");
    writeFileSync(join(c.fake, "bark-fail"), "");
    assert.equal(c.run().status, 1);
    rmSync(join(c.fake, "bark-fail"));
    assert.equal(c.run().status, 1);
    assert.equal(c.run().status, 1);
    assert.equal(c.barks().length, 2, "失败那次 + 成功那次,之后去重");
  } finally { c.cleanup(); }
});

test("机器连不上: 记 UNREACHABLE 并告警", () => {
  const c = setup();
  try {
    writeFileSync(join(c.fake, "hosts", "xian-m1", "UNREACHABLE"), "");
    const r = c.run();
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /UNREACHABLE xian-m1/);
    assert.equal(c.barks().length, 1);
  } finally { c.cleanup(); }
});

test('默认只对账M4与MMV，零手机的M1离线不告警也不访问',()=>{
 const c=setup();try{
  writeFileSync(join(c.fake,'hosts','xian-m1','UNREACHABLE'),'');
  const r=c.run({DRIFT_DEVICE_HOSTS:''});assert.equal(r.status,0,r.stdout+r.stderr);
  assert.equal(c.barks().length,0);
  assert.doesNotMatch(readFileSync(join(c.fake,'ssh-calls.log'),'utf8'),/^xian-m1 /m);
 }finally{c.cleanup();}
});

// 新SQL附件使用真实Git源字节；三个执行副本进入原drift路径，缺失/篡改都必须拒绝。
test("固定源SQL附件三副本均参与真实drift，缺失或篡改拒绝", () => {
 const c=setup();
 try {
  const source="apps/api/db/migrations/20261014_130000_leadgen_outreach_bridge.sql";
  const destination="release-evidence/20261014_130000_leadgen_outreach_bridge.sql";
  const data=readFileSync(join(SRC,"../..",source));
  const path=join(c.repo,source);mkdirSync(dirname(path),{recursive:true});writeFileSync(path,data);
  writeFileSync(join(c.repo,"services/phone-adb-controller/deploy.sh"),MINI_DEPLOY+`\nRELEASE_EVIDENCE_FILES=(\n ${source}=${destination}\n)\n`);
  git(c.repo,"add",".");git(c.repo,"-c","user.email=t@t","-c","user.name=t","commit","--no-verify","-qm","SQL evidence");
  const targets=[["mmv",`bin-harvest/${destination}`],["mmv",`.openclaw/leadgen-scripts/${destination}`],["xian-m4",`bin-harvest/${destination}`]];
  for(const [host,path] of targets)c.put(host,path,data);
  assert.equal(c.run({DRIFT_DEVICE_HOSTS:"xian-m4"}).status,0);
  for(const [host,path] of targets){
   const actual=join(c.fake,"hosts",host,path);rmSync(actual);
   assert.equal(c.run({DRIFT_DEVICE_HOSTS:"xian-m4"}).status,1);
   c.put(host,path,"tampered");assert.equal(c.run({DRIFT_DEVICE_HOSTS:"xian-m4"}).status,1);
   c.put(host,path,data);assert.equal(c.run({DRIFT_DEVICE_HOSTS:"xian-m4"}).status,0);
  }
 } finally {c.cleanup();}
});


test("缺失Git基准时在远端读取和通知前exit 2", () => {
  const c = setup();
  try {
    git(c.repo, "rm", "services/phone-adb-controller/a.js");
    git(c.repo, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "--no-verify", "-qm", "missing baseline");
    const r = c.run();
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.equal(existsSync(join(c.fake, "ssh-calls.log")), false, "不得读取远端或发送告警");
  } finally { c.cleanup(); }
});

test("迁走基准从固定ref加载器读取原始字节，忽略工作树加载器", () => {
  const c = setup();
  try {
    const loader = join(c.repo, "scripts", "skills-source.py");
    mkdirSync(dirname(loader), { recursive: true });
    writeFileSync(loader, `import sys,subprocess\nfixed=subprocess.check_output(['git','-C',sys.argv[3],'rev-parse','HEAD'],text=True).strip()\nassert sys.argv[1:] == ['cat', '--workspace', ${JSON.stringify(c.repo)}, '--ref', fixed, '--path', 'services/phone-adb-controller/a.js']\nsys.stdout.buffer.write(b'A1\\n')\n`);
    git(c.repo, "rm", "services/phone-adb-controller/a.js");
    git(c.repo, "add", "scripts/skills-source.py");
    git(c.repo, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "--no-verify", "-qm", "migrated baseline");
    writeFileSync(loader, "raise Exception('working tree must not execute')\n");
    const r = c.run();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /DRIFT_CHECK OK/);
    assert.equal(c.barks().length, 0);
  } finally { c.cleanup(); }
});

test("中心基准校验失败丢弃部分输出并在远端访问前exit 2", () => {
  const c = setup();
  try {
    const loader = join(c.repo, "scripts", "skills-source.py");
    mkdirSync(dirname(loader), { recursive: true });
    writeFileSync(loader, "import sys\nsys.stdout.buffer.write(b'A1\\n')\nsys.exit(1)\n");
    git(c.repo, "rm", "services/phone-adb-controller/a.js");
    git(c.repo, "add", "scripts/skills-source.py");
    git(c.repo, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "--no-verify", "-qm", "broken source");
    const r = c.run();
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.equal(existsSync(join(c.fake, "ssh-calls.log")), false);
  } finally { c.cleanup(); }
});

test('旧宿主漂移检查以旧方法字节为基准，其余组件继续核当前提交',t=>{
  const c=setup(); t.after(c.cleanup);
  const prefix='services/phone-adb-controller', d=join(c.repo,prefix);
  const rel='skills/douyin-leadgen-activity-104-send-dm/SKILL.md';
  const commit=message=>{git(c.repo,'add','-A');git(c.repo,'-c','user.email=t@t','-c','user.name=t','commit','--no-verify','-qm',message);};
  mkdirSync(dirname(join(d,rel)),{recursive:true});
  writeFileSync(join(d,'deploy.sh'),MINI_DEPLOY.replace('a.js b.js','a.js b.js '+rel));
  writeFileSync(join(d,rel),'archived method');
  commit('archived host');
  const revision=git(c.repo,'rev-parse','HEAD').trim();
  writeFileSync(join(d,rel),'new native method');
  writeFileSync(join(d,'a.js'),'current component');
  writeFileSync(join(d,'legacy-host-skill-archive.json'),JSON.stringify({revision,paths:[prefix+'/'+rel]}));
  commit('new native source');
  c.put('mmv','.openclaw/leadgen-scripts/'+rel,'archived method');
  c.put('mmv','.openclaw/leadgen-scripts/a.js','current component');
  const ok=c.run(); assert.equal(ok.status,0,ok.stderr);
  c.put('mmv','.openclaw/leadgen-scripts/'+rel,'new native method');
  assert.equal(c.run().status,1);
});

test('对账目标和告警入口由同一 Git 版本决定，协议缺失或未知时不联系任何主机',t=>{
 const c=setup();t.after(()=>c.cleanup());
 const file=join(c.repo,'services/phone-adb-controller/deployment-protocol.json');
 const commit=()=>{
  git(c.repo,'add','-A');
  const tree=git(c.repo,'write-tree').trim();
  c.env.DRIFT_REF=git(c.repo,'-c','user.email=t@t','-c','user.name=t','commit-tree',tree,'-m','protocol fixture').trim();
 };
 const calls=join(c.fake,'ssh-calls.log');
 for(const value of ['{"protocol":"unknown"}','{"protocol":"phone-package-transaction-v2","force":true}',null]){
  if(value===null)rmSync(file);else writeFileSync(file,value);
  commit();assert.equal(c.run().status,2);assert.equal(existsSync(calls),false);
 }
 writeFileSync(file,'{"protocol":"phone-package-transaction-v2"}');commit();
 writeFileSync(file,'{"protocol":"phone-package-transaction-v1"}');
 const root='.local/share/zenithjoy/leadgen-scripts';
 const list=c.run({},['--list']);assert.equal(list.status,0,list.stderr);
 assert.doesNotMatch(list.stdout,/openclaw/);
 assert.ok(list.stdout.includes('mmv '+root+'/a.js a.js'));
 assert.doesNotMatch(list.stdout,/leadgen-sops|sop\.txt/);
 const paths=list.stdout.trim().split('\n').filter(line=>line.startsWith('mmv '));
 const names=Object.keys(FILES).filter(f=>f!=='sop.txt');
 assert.equal(paths.length,names.length*2);
 for(const directory of [root,'bin-harvest'])for(const name of names){
  assert.ok(paths.includes('mmv '+directory+'/'+name+' '+name));
  c.put('mmv',directory+'/'+name,FILES[name]);
 }
 assert.equal(c.run().status,0);
 c.put('mmv','bin-harvest/run.sh','different');
 assert.equal(c.run().status,1);
 c.put('mmv','bin-harvest/run.sh',FILES['run.sh']);
 c.put('mmv',root+'/a.js','different');
 assert.equal(c.run().status,1);
 assert.ok(readFileSync(calls,'utf8').includes('/'+root+'/notify-bark.js'));
 assert.doesNotMatch(readFileSync(calls,'utf8'),/openclaw/);
});

test('新版对账逐项覆盖两台主机真实清单中的静态文件，每个落点只查一次',async t=>{
 const {buildWriteSet,parseDeployArrays}=await import('../deployment-write-set.mjs');
 const c=setup();t.after(()=>c.cleanup());
 const directory=join(c.repo,'services/phone-adb-controller');
 const deploy=readFileSync(join(SRC,'deploy.sh'),'utf8');
 const protocol='phone-package-transaction-v2';
 writeFileSync(join(directory,'deploy.sh'),deploy);
 writeFileSync(join(directory,'deployment-protocol.json'),JSON.stringify({protocol}));
 git(c.repo,'add','-A');
 const sha=git(c.repo,'-c','user.email=t@t','-c','user.name=t','commit-tree',git(c.repo,'write-tree').trim(),'-m','v2').trim();
 const set=buildWriteSet({protocol,sha,groups:parseDeployArrays(deploy),homes:{mmv:'/Users/mmv'},
  read:path=>/\/commander\/wf-agent-(handoff|lib)\.py$/.test(path)
    ?readFileSync(join(SRC,'../..',path)):Buffer.from(path),mode:()=>0o644});
 const list=c.run({DRIFT_REF:sha,DRIFT_DEVICE_HOSTS:'xian-m4'},['--list']);
 assert.equal(list.status,0,list.stderr);
 const lines=list.stdout.trim().split('\n');
 for(const [host,entries] of Object.entries(set)){
  const paths=lines.filter(l=>l.startsWith(host+' ')).map(l=>l.split(' ')[1]);
  const expected=entries.filter(e=>e.after.kind==='file').map(e=>e.path);
  assert.deepEqual(paths.sort(),expected.sort(),host);
 }
 assert.ok(lines.includes('xian-m4 bin-harvest/_components/scripts/phone-account-patrol/ocr.swift scripts/phone-account-patrol/ocr.swift'));
});
