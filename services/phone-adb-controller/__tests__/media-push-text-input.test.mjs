import {fixtureAdb} from './adb-existing-route.test.mjs';
import {phoneLockFixtureEnv} from './helpers/phone-lock-fixture.mjs';
// douyin-phone-adb media-push / text-input 受控命令单元测试（1010 新建，Brain 任务 8fdeaeb4）。
//
// 背景：技能工厂首个样板「试跑 抖音·视频发布」(d4b74ac5) blocked——工位规定手机操作必须经控制器，
// 禁止裸 adb；控制器却没有素材下发/媒体扫描命令，中文输入只埋在 private-message-send 内部。
// 契约：
//   media-push  持锁才执行；推到 /sdcard/DCIM/Camera/ 相机风格文件名；回读大小一致 + 媒体库可查到才算成功；
//               输出一行可解析结果；失败带 failure_class=(empty_ok|retryable|fatal|needs_human)。
//   text-input  持锁才执行；切 ADBKeyboard 输入，焦点框回读与输入逐字一致才算成功；
//               无论成败输入法都还原为原输入法并回读确认。
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { writeFileSync, mkdtempSync, chmodSync, mkdirSync, readFileSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const SCRIPT = new URL("../douyin-phone-adb", import.meta.url).pathname;
const ORIG_IME = "com.baidu.input_huawei/.ImeService";
const RUN = "skill-factory-douyin-publish-1010";
const TEST_PYTHON_BIN = spawnSync("sh", ["-c", "command -v python3"], { encoding: "utf8" }).stdout.trim();

test("前置：zsh 与 /usr/bin/xmllint 可用", () => {
  assert.equal(spawnSync("zsh", ["-c", "exit 0"]).error, undefined, "没有 zsh，请在 CI 里装上");
  assert.equal(spawnSync("/usr/bin/xmllint", ["--version"]).error, undefined, "没有 /usr/bin/xmllint");
});

// 假 adb（node）：状态全放在 STATE_DIR，便于断言。
//   sdcard/      模拟手机存储（push 落这里，stat 读这里）
//   ime          当前默认输入法
//   typed        焦点输入框当前文字
//   calls.log    全部调用参数
// 行为开关（环境变量）：FAKE_SIZE_DELTA 回读大小偏移；FAKE_NOT_INDEXED=1 媒体库查不到；
// FAKE_TYPED_OVERRIDE 输入后框里实际文字；FAKE_IME_MISSING=1 未装 ADBKeyboard；
// FAKE_NO_FOCUS=1 没有焦点输入框；FAKE_RESTORE_STUCK=1 还原输入法无效。
const FAKE_ADB = `#!/usr/bin/env node
const fs = require("fs"), path = require("path");
const S = process.env.STATE_DIR;
const argv = process.argv.slice(2);
fs.appendFileSync(path.join(S, "calls.log"), JSON.stringify(argv) + "\\n");
let a = argv;
if (a[0] === "-H" && a[2] === "-P") a = a.slice(4);
if (a[0] === "-s") a = a.slice(2);
const sd = (p) => path.join(S, "sdcard", p);
const read = (f, d = "") => { try { return fs.readFileSync(path.join(S, f), "utf8"); } catch { return d; } };
const write = (f, v) => fs.writeFileSync(path.join(S, f), v);
const out = (s) => process.stdout.write(s);
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/\\n/g, "&#10;");
if (a[0] === "get-state") { out("device\\n"); process.exit(0); }
if (a[0] === "push") {
  const dst = sd(a[2]); fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(a[1], dst); out("1 file pushed\\n"); process.exit(0);
}
if (a[0] === "pull") {
  if (process.env.FAKE_DOUYIN_TITLE_FIXTURE) {
    const phase = read("typed") ? "typed" : read("ime").includes("adbkeyboard") ? "ready" : "before";
    let xml = fs.readFileSync(process.env.FAKE_DOUYIN_TITLE_FIXTURE, "utf8");
    if (phase !== "before" && process.env.FAKE_DOUYIN_TITLE_READY !== "page") {
      for (const [before, after] of [
        ["[0,311][1200,1393]", "[0,891][1200,1568]"],
        ["[52,363][1068,465]", "[52,943][1068,1045]"],
        ["[1081,372][1174,456]", "[1081,952][1174,1036]"],
        ["[52,465][1174,1223]", "[52,1045][1174,1398]"],
      ]) xml = xml.replace(before, after);
    }
    if (phase === "ready" && process.env.FAKE_DOUYIN_TITLE_READY === "page") {
      xml = xml.replace('text="发作品"', 'text="保存"');
    }
    if (phase === "ready" && process.env.FAKE_DOUYIN_TITLE_READY === "focus") {
      xml = xml.replace('focused="true"', 'focused="false"');
    }
    if (phase === "ready" && process.env.FAKE_DOUYIN_TITLE_READY === "geometry") {
      xml = xml.replace("[52,943][1068,1045]", "[52,944][1068,1046]");
    }
    if (phase === "typed") {
      xml = xml.replace('text="添加标题"', 'text="' + esc(read("typed")) + '"')
               .replace('text="0/20"', 'text="' + [...read("typed")].length + '/20"');
    }
    fs.writeFileSync(a[2], xml);process.exit(0);
  }
  if (process.env.FAKE_ZHIHU_SEARCH_FIXTURES) {
    const phase=read("typed") ? "typed" : read("ime").includes("adbkeyboard") ? "ready" : "before";
    let xml=fs.readFileSync(path.join(process.env.FAKE_ZHIHU_SEARCH_FIXTURES,"zhihu-search-"+phase+".xml"),"utf8");
    if(phase==="typed" && process.env.FAKE_ZHIHU_SEARCH_WRONG_TEXT==="1")xml=xml.replace("傍晚的颜色，慢一点也很好","傍晚的颜色，慢一点也很差");
    if(phase==="ready" && process.env.FAKE_ZHIHU_SEARCH_READY_DRIFT==="1")xml=xml.replace('[180,177][1109,243]','[180,177][1057,243]');
    fs.writeFileSync(a[2],xml);process.exit(0);
  }
  if (process.env.FAKE_TOUTIAO_SEARCH_FIXTURES) {
    const text=read("typed");
    const phase=text ? "typed" : read("ime").includes("adbkeyboard") ? "ready" : "before";
    let xml=fs.readFileSync(path.join(process.env.FAKE_TOUTIAO_SEARCH_FIXTURES,"toutiao-frozen-"+phase+".xml"),"utf8");
    xml=xml.replace(new RegExp('<node[^>]*resource-id="com.ss.android.article.news:id/cx"[^>]*>'),n=>{
      if(text)n=n.replace(/text="[^"]*"/,'text="'+esc(process.env.FAKE_TOUTIAO_BAD_PREFIX === "1" ? "搜索框:"+text : process.env.FAKE_TOUTIAO_PREFIX === "1" ? "搜索框，"+text : text)+'"');
      if(process.env.FAKE_TOUTIAO_UNSAFE === "1")n=n.replace('password="false"','password="true"');
      if(read("ime").includes("adbkeyboard") && process.env.FAKE_TOUTIAO_READY_DRIFT === "1")n=n.replace('[230,141][908,272]','[230,142][908,273]');
      return n;
    });
    fs.writeFileSync(a[2],xml);process.exit(0);
  }
  if (process.env.FAKE_ZHIHU_BODY_FIXTURES) {
    const phase=read("typed") ? "typed" : read("ime").includes("adbkeyboard") ? "ready" : "before";
    let xml=fs.readFileSync(path.join(process.env.FAKE_ZHIHU_BODY_FIXTURES,"zhihu-body-"+phase+".xml"),"utf8");
    if(phase==="typed" && process.env.FAKE_ZHIHU_BODY_WRONG_TEXT==="1")xml=xml.replace("傍晚最舒服的时刻","傍晚最忙碌的时刻");
    if(phase==="ready" && process.env.FAKE_ZHIHU_BODY_READY_DRIFT==="1")xml=xml.replace('bounds="[0,422][1080,602]"','bounds="[0,422][1080,603]"');
    fs.writeFileSync(a[2],xml);process.exit(0);
  }
  if (process.env.FAKE_NESTED_FOCUS_XML) {
    let xml=fs.readFileSync(process.env.FAKE_NESTED_FOCUS_XML,"utf8");
    xml=xml.replace('text="请输入标题"', 'text="'+esc(read("typed") || "请输入标题")+'"');
    if ((read("typed") && process.env.FAKE_NESTED_TARGET_DRIFT === "1") || (read("ime").includes("adbkeyboard") && process.env.FAKE_NESTED_READY_DRIFT === "1")) xml=xml.replace('com.zhihu.android:id/editArticleTitle','com.zhihu.android:id/otherTitle');
    fs.writeFileSync(a[2],xml);process.exit(0);
  }
  if (process.env.FAKE_XHS_TITLE_FIXTURE_PREFIX) {
    const typed = read("typed");
    const phase = typed ? "typed" : read("ime").includes("adbkeyboard") ? "ready" : "before";
    const xml = fs.readFileSync(process.env.FAKE_XHS_TITLE_FIXTURE_PREFIX + phase + ".xml", "utf8");
    fs.writeFileSync(a[2], typed ? xml.replace("晚风里的青蓝", esc(typed)).replace("雾色慢一点", esc(typed)) : xml);
    process.exit(0);
  }
  if (process.env.FAKE_XHS_NATIVE_INPUT === "1") {
    const title = read("typed", "") || "输入标题";
    const pkg = "com.xingin.xhs";
    const nativePhase = read("typed") ? "typed" : read("ime").includes("adbkeyboard") ? "ready" : "before";
    const protectedAttrs = nativePhase === process.env.FAKE_XHS_PROTECTED_PHASE ? (process.env.FAKE_XHS_PROTECTED_ATTRS || "") : "";
    fs.writeFileSync(a[2], '<hierarchy><node class="android.widget.EditText" package="'+pkg+'" resource-id="com.xingin.xhs:id/0_resource_name_obfuscated" text="正文占位" focused="false" bounds="[79,265][1121,2354]"/><node class="android.widget.EditText" package="'+pkg+'" resource-id="com.xingin.xhs:id/0_resource_name_obfuscated" text="'+esc(title)+'" '+protectedAttrs+' focused="false" bounds="[79,265][1121,385]"/></hierarchy>');
    process.exit(0);
  }
  const typed = read("typed");
  const focus = process.env.FAKE_NO_FOCUS === "1" ? "false" : "true";
  const xml = "<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation=\\"0\\">" +
    "<node index=\\"0\\" text=\\"\\" resource-id=\\"\\" class=\\"android.widget.FrameLayout\\" package=\\"com.ss.android.ugc.aweme\\" content-desc=\\"\\" focused=\\"false\\" bounds=\\"[0,0][1200,2664]\\">" +
    "<node index=\\"1\\" text=\\"" + esc(typed) + "\\" resource-id=\\"com.ss.android.ugc.aweme:id/caption_et\\" class=\\"android.widget.EditText\\" package=\\"com.ss.android.ugc.aweme\\" content-desc=\\"\\" focused=\\"" + focus + "\\" bounds=\\"[40,300][1160,600]\\" />" +
    "</node></hierarchy>";
  fs.writeFileSync(a[2], xml); process.exit(0);
}
if (a[0] !== "shell") process.exit(0);
const sh = a.slice(1);
const cmd = sh.join(" ");
if (sh[0] === "readlink" && process.env.FAKE_CANONICAL_MEDIA === "1") {
  out(sh[sh.length - 1].replace("/sdcard/", "/storage/emulated/0/") + "\\n"); process.exit(0);
}
if (cmd.startsWith("getprop ro.product.model")) { out("ANY-MODEL\\n"); process.exit(0); }
if (sh[0] === "stat") {
  const p = sh[sh.length - 1];
  if (p.endsWith(".xml")) { out("4096\\n"); process.exit(0); }
  if (!fs.existsSync(sd(p))) { process.stderr.write("stat: No such file\\n"); process.exit(1); }
  out(String(fs.statSync(sd(p)).size + Number(process.env.FAKE_SIZE_DELTA || 0)) + "\\n"); process.exit(0);
}
if (sh[0] === "rm") { const p = sh[sh.length - 1]; if (!p.endsWith(".xml")) fs.rmSync(sd(p), { force: true }); process.exit(0); }
if (sh[0] === "uiautomator") { out("UI hierchary dumped to: /sdcard/x.xml\\n"); process.exit(0); }
if (cmd.includes("MEDIA_SCANNER_SCAN_FILE")) { write("scanned", cmd); out("Broadcast completed: result=0\\n"); process.exit(0); }
if (sh[0] === "content" && sh[1] === "query") {
  const m = cmd.match(/_data='([^']+)'/);
  const p = m && m[1];
  if (process.env.FAKE_CANONICAL_MEDIA === "1") {
    if (!p || !p.startsWith("/storage/emulated/0/")) { out("No result found.\\n"); process.exit(0); }
    const disk = sd(p.replace("/storage/emulated/0/", "/sdcard/"));
    if (!fs.existsSync(disk) || !read("scanned")) { out("No result found.\\n"); process.exit(0); }
    out("Row: 0 _id=4242, _size=" + fs.statSync(disk).size + "\\n"); process.exit(0);
  }
  if (process.env.FAKE_NOT_INDEXED === "1" || !p || !fs.existsSync(sd(p)) || !read("scanned")) { out("No result found.\\n"); process.exit(0); }
  out("Row: 0 _id=4242, _size=" + fs.statSync(sd(p)).size + "\\n"); process.exit(0);
}
if (cmd.startsWith("settings get secure default_input_method")) { out(read("ime") + "\\n"); process.exit(0); }
if (sh[0] === "ime" && sh[1] === "enable") {
  if (process.env.FAKE_IME_MISSING === "1") { out("Unknown input method com.android.adbkeyboard/.AdbIME cannot be enabled for user #0\\n"); process.exit(0); }
  out("Input method com.android.adbkeyboard/.AdbIME: now enabled\\n"); process.exit(0);
}
if (sh[0] === "ime" && sh[1] === "set") {
  const target = sh[2];
  if (process.env.FAKE_RESTORE_STUCK === "1" && !target.includes("adbkeyboard")) process.exit(0);
  write("ime", target); out("Input method " + target + " selected for user #0\\n"); process.exit(0);
}
if (sh[0] === "pm" && sh[1] === "list") {
  out(process.env.FAKE_IME_MISSING === "1" ? "package:com.ss.android.ugc.aweme\\n" : "package:com.android.adbkeyboard\\n"); process.exit(0);
}
if (cmd.includes("ADB_CLEAR_TEXT")) { if (read("ime").includes("adbkeyboard")) write("typed", ""); process.exit(0); }
if (cmd.includes("ADB_INPUT_B64")) {
  const i = sh.indexOf("msg");
  const msg = Buffer.from(sh[i + 1], "base64").toString("utf8");
  if (read("ime").includes("adbkeyboard")) write("typed", process.env.FAKE_TYPED_OVERRIDE ?? msg);
  process.exit(0);
}
if (cmd.includes("dumpsys input_method")) {
  if (process.env.FAKE_TOUTIAO_SEARCH_FIXTURES) {
    const phase=read("typed") ? "typed" : read("ime").includes("adbkeyboard") ? "ready" : "before";
    let raw=fs.readFileSync(path.join(process.env.FAKE_TOUTIAO_SEARCH_FIXTURES,"toutiao-frozen-ime-"+phase+".txt"),"utf8");
    if(read("ime").includes("adbkeyboard") && process.env.FAKE_TOUTIAO_READY_TOKEN === "1")raw=raw.replaceAll('SearchAutoCompleteTextView{96f00b3','SearchAutoCompleteTextView{abc123');
    if(phase==="typed" && process.env.FAKE_TOUTIAO_TYPED_TOKEN === "1")raw=raw.replaceAll('EditableInputConnection@c5918a1','EditableInputConnection@abc123');
    if(phase==="typed" && process.env.FAKE_TOUTIAO_TYPED_INACTIVE === "1")raw=raw.replaceAll('mDeactivateRequested=false','mDeactivateRequested=true');
    out(raw);process.exit(0);
  }

  const pkg = process.env.FAKE_IME_EDITOR_CHANGED_ON_SWITCH === "1" && read("ime").includes("adbkeyboard") ? "com.other.app" : (process.env.FAKE_IME_EDITOR_PACKAGE || "com.xingin.xhs");
  out("  mServedView=com.xingin.capa.post.ui.UnderLineRichEdit{abc VFED..CL. 79,0-1121,120 #7f090fa2 app:id/0_resource_name_obfuscated aid=1073741825}\\n  mServedConnecting=false\\n  mCurrentEditorInfo:\\n    inputType=0x20001 imeOptions=0x48000005 privateImeOptions=null\\n    hintText=输入标题 label=null\\n    packageName="+pkg+" autofillId=1073741825 fieldId=2131300258 fieldName=null\\n  mServedInputConnection=RemoteInputConnectionImpl{connection=com.xingin.redview.richtext.RichEditTextPro$h@abc mDeactivateRequested=false mServedView=com.xingin.capa.post.ui.UnderLineRichEdit{abc}}\\n  mServedInputConnectionHandler=null\\n"); process.exit(0);
}
if (cmd.includes("dumpsys window")) { out("mCurrentFocus=Window{abc u0 " + (process.env.FAKE_XHS_NATIVE_INPUT === "1" ? "com.xingin.xhs" : "com.ss.android.ugc.aweme") + "/.MainActivity}\\n"); process.exit(0); }
process.exit(0);
`;

function setup({ lockOwner = RUN, lockAgeSec = 10 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "mpti-"));
  const state = join(dir, "state");
  mkdirSync(join(state, "sdcard"), { recursive: true });
  writeFileSync(join(state, "ime"), ORIG_IME);
  writeFileSync(join(state, "typed"), "");
  writeFileSync(join(state, "calls.log"), "");
  const reg = join(dir, "r.tsv");
  writeFileSync(reg, "legacy\tSER1\tANY-MODEL\t1199\t2663\n");
  const adb = join(dir, "fake-adb");
  writeFileSync(adb, FAKE_ADB);
  chmodSync(adb, 0o755);
  const adbPolicy = join(dir, "adb-service.json");
  writeFileSync(adbPolicy, JSON.stringify({
    schema_version: 1,
    host_id: "xian-m4",
    transport: "usb",
    endpoint: process.env.ADB_SERVER_SOCKET,
    forbidden_ports: [],
    adb_bin: fixtureAdb(adb),
  }), { mode: 0o600 });
  const tmpRoot = join(dir, "tmp");
  if (lockOwner) {
    const lock = join(tmpRoot, "locks", "SER1.lock");
    mkdirSync(lock, { recursive: true });
    writeFileSync(join(lock, "owner"), lockOwner + "\n");
    writeFileSync(join(lock, "acquired_at"), String(Math.floor(Date.now() / 1000) - lockAgeSec) + "\n");
  }
  const video = join(dir, "clip.mp4");
  writeFileSync(video, Buffer.alloc(2048, 7));
  return { dir, state, reg, adbPolicy, tmpRoot, video };
}

function run(ctx, args, extraEnv = {}, { owner = RUN } = {}) {
  const pre = owner ? ["--lock-owner", owner] : [];
  return new Promise((resolve) => {
    const p = spawn("zsh", [SCRIPT, "--profile", "legacy", ...pre, ...args], {
      env: {
        ...process.env, ...phoneLockFixtureEnv(ctx.reg, ctx.tmpRoot), STATE_DIR: ctx.state, ZJ_ADB_HOST_CONFIG: ctx.adbPolicy,
        DOUYIN_PHONE_TMP_ROOT: ctx.tmpRoot, DOUYIN_PYTHON_BIN: TEST_PYTHON_BIN, ...extraEnv,
      },
    });
    let out = "", err = "";
    p.stdout.on("data", (d) => { out += d; });
    p.stderr.on("data", (d) => { err += d; });
    p.on("close", (code) => resolve({ code, out: out.trim(), err: err.trim() }));
  });
}

const calls = (ctx) => readFileSync(join(ctx.state, "calls.log"), "utf8");
const ime = (ctx) => readFileSync(join(ctx.state, "ime"), "utf8");
const parse = (line) => Object.fromEntries(line.split(" ").filter((t) => t.includes("=")).map((t) => [t.slice(0, t.indexOf("=")), t.slice(t.indexOf("=") + 1)]));

test('原 USB 输入保留逐条输入法调用顺序', async () => {
  const ctx = setup();
  const result = await run(ctx, ['text-input', '保留顺序']);
  assert.equal(result.code, 0, result.err);
  const operations = calls(ctx).trim().split('\n').map(line => JSON.parse(line));
  const imeCommands = operations.map(argv => argv.slice(argv.indexOf('shell') + 1))
    .filter(([command]) => command === 'settings' || command === 'ime');
  const readIme = ['settings', 'get', 'secure', 'default_input_method'];
  assert.deepEqual(imeCommands, [readIme,
    ['ime', 'enable', 'com.android.adbkeyboard/.AdbIME'], ['ime', 'set', 'com.android.adbkeyboard/.AdbIME'],
    readIme, ['ime', 'set', ORIG_IME], readIme]);
});

// ── media-push ─────────────────────────────────────────────────────────

test("media-push 查询媒体库使用 /sdcard 的真实路径，避免已上传文件被误删", async () => {
  const ctx = setup();
  const r = await run(ctx, ["media-push", ctx.video, "--name", "VID_20261010_170000.mp4"], { FAKE_CANONICAL_MEDIA: "1", DOUYIN_MEDIA_SCAN_POLLS: "1" });
  assert.equal(r.code, 0, `err=${r.err}`);
  assert.equal(parse(r.out).path, "/sdcard/DCIM/Camera/VID_20261010_170000.mp4");
  assert.match(calls(ctx), /_data='\/storage\/emulated\/0\/DCIM\/Camera\/VID_20261010_170000.mp4'/);
  assert.ok(existsSync(join(ctx.state, "sdcard", parse(r.out).path)));
});

test("media-push 成功：相机风格默认文件名、大小回读一致、媒体库可查到，输出一行可解析结果", async () => {
  const ctx = setup();
  const r = await run(ctx, ["media-push", ctx.video]);
  assert.equal(r.code, 0, `err=${r.err}`);
  const lines = r.out.split("\n");
  assert.equal(lines.length, 1, `必须只输出一行: ${r.out}`);
  const kv = parse(lines[0]);
  assert.equal(kv.media_push, "ok");
  assert.match(kv.name, /^VID_\d{8}_\d{6}\.mp4$/, "缺省文件名必须是 VID_yyyymmdd_hhmmss.mp4");
  assert.equal(kv.path, `/sdcard/DCIM/Camera/${kv.name}`);
  assert.equal(kv.size, "2048");
  assert.equal(kv.scan, "indexed");
  assert.equal(kv.media_id, "4242");
  assert.ok(existsSync(join(ctx.state, "sdcard", kv.path)), "文件必须真的落到相册目录");
  assert.match(calls(ctx), /MEDIA_SCANNER_SCAN_FILE/, "必须触发媒体扫描");
});

test("media-push --name 显式文件名原样使用", async () => {
  const ctx = setup();
  const r = await run(ctx, ["media-push", ctx.video, "--name", "VID_20261010_153000.mp4"]);
  assert.equal(r.code, 0, `err=${r.err}`);
  assert.equal(parse(r.out).path, "/sdcard/DCIM/Camera/VID_20261010_153000.mp4");
});

test("media-push --name 非相机风格文件名 → fatal 拒绝，不碰设备", async () => {
  const ctx = setup();
  for (const bad of ["clip.mp4", "VID_2026_1530.mp4", "VID_20261010_153000.mov", "../VID_20261010_153000.mp4", "IMG_20261010_153000.mp4"]) {
    const r = await run(ctx, ["media-push", ctx.video, "--name", bad]);
    assert.notEqual(r.code, 0, `${bad} 不应被接受`);
    assert.match(r.err, /failure_class=fatal/, `${bad}: ${r.err}`);
  }
  assert.doesNotMatch(calls(ctx), /"push"/, "文件名非法时绝不能 push");
});

test("media-push 已存在同名文件 → 拒绝覆盖", async () => {
  const ctx = setup();
  const first = await run(ctx, ["media-push", ctx.video, "--name", "VID_20261010_153002.mp4"]);
  assert.equal(first.code, 0, `err=${first.err}`);
  const r = await run(ctx, ["media-push", ctx.video, "--name", "VID_20261010_153002.mp4"]);
  assert.notEqual(r.code, 0);
  assert.match(r.out, /reason=remote_name_taken/);
});

test("media-push 未持锁（锁空闲）→ 拒绝，不 push", async () => {
  const ctx = setup({ lockOwner: null });
  const r = await run(ctx, ["media-push", ctx.video]);
  assert.notEqual(r.code, 0);
  assert.match(r.err, /lock/i);
  assert.match(r.out, /^media_push=fail class=fatal reason=lock_not_held/);
  assert.doesNotMatch(calls(ctx), /"push"/);
});

test("media-push 锁被别的 run 持有 → 拒绝，不 push", async () => {
  const ctx = setup({ lockOwner: "other-run-123" });
  const r = await run(ctx, ["media-push", ctx.video]);
  assert.notEqual(r.code, 0);
  assert.match(r.out, /reason=lock_not_held/);
  assert.doesNotMatch(calls(ctx), /"push"/);
});

test("media-push 锁已过期（超 TTL）→ 拒绝，不 push", async () => {
  const ctx = setup({ lockAgeSec: 4000 });
  const r = await run(ctx, ["media-push", ctx.video]);
  assert.notEqual(r.code, 0);
  assert.match(r.out, /reason=lock_stale/);
  assert.doesNotMatch(calls(ctx), /"push"/);
});

test("media-push 未带 --lock-owner → 拒绝，不 push", async () => {
  const ctx = setup();
  const r = await run(ctx, ["media-push", ctx.video], {}, { owner: null });
  assert.notEqual(r.code, 0);
  assert.match(r.out, /reason=lock_owner_required/);
  assert.doesNotMatch(calls(ctx), /"push"/);
});

test("media-push 回读大小不一致 → retryable 失败，并清掉手机上的残缺文件", async () => {
  const ctx = setup();
  const r = await run(ctx, ["media-push", ctx.video, "--name", "VID_20261010_153001.mp4"], { FAKE_SIZE_DELTA: "-100" });
  assert.notEqual(r.code, 0);
  assert.match(r.out, /^media_push=fail class=retryable reason=size_mismatch/);
  assert.ok(!existsSync(join(ctx.state, "sdcard", "sdcard/DCIM/Camera/VID_20261010_153001.mp4")), "残缺文件必须删除");
});

test("media-push 媒体库查不到 → retryable 失败，不报成功", async () => {
  const ctx = setup();
  const r = await run(ctx, ["media-push", ctx.video], { FAKE_NOT_INDEXED: "1", DOUYIN_MEDIA_SCAN_POLLS: "2" });
  assert.notEqual(r.code, 0);
  assert.match(r.out, /^media_push=fail class=retryable reason=media_not_indexed/);
});

test("media-push 本地文件不存在 → fatal", async () => {
  const ctx = setup();
  const r = await run(ctx, ["media-push", join(ctx.dir, "nope.mp4")]);
  assert.notEqual(r.code, 0);
  assert.match(r.out, /class=fatal reason=local_file_missing/);
});

// ── text-input ─────────────────────────────────────────────────────────

test("text-input 成功：经 ADBKeyboard 输入，焦点框回读一致，输入法还原并回读确认", async () => {
  const ctx = setup();
  const text = "今天发一条测试视频 #AI 学姐 & <好>";
  const r = await run(ctx, ["text-input", text]);
  assert.equal(r.code, 0, `err=${r.err}`);
  const lines = r.out.split("\n");
  assert.equal(lines.length, 1, `必须只输出一行: ${r.out}`);
  const kv = parse(lines[0]);
  assert.equal(kv.text_input, "ok");
  assert.equal(kv.bytes, String(Buffer.byteLength(text)));
  assert.equal(kv.field, "com.ss.android.ugc.aweme:id/caption_et");
  assert.equal(kv.ime_restored, ORIG_IME);
  assert.equal(ime(ctx), ORIG_IME, "输入法必须还原");
  assert.equal(readFileSync(join(ctx.state, "typed"), "utf8"), text);
  assert.match(calls(ctx), /ADB_INPUT_B64/);
});

test("text-input 回读不一致 → 判失败(retryable)，且输入法仍被还原", async () => {
  const ctx = setup();
  const r = await run(ctx, ["text-input", "你好世界"], { FAKE_TYPED_OVERRIDE: "你好" });
  assert.notEqual(r.code, 0, "回读不一致绝不能判成功");
  assert.match(r.out, /^text_input=fail class=retryable reason=readback_mismatch/);
  assert.equal(ime(ctx), ORIG_IME, "失败时输入法也必须还原");
});

test("text-input 未安装 ADBKeyboard → 明确 die(needs_human)，输入法不变", async () => {
  const ctx = setup();
  const r = await run(ctx, ["text-input", "你好"], { FAKE_IME_MISSING: "1" });
  assert.notEqual(r.code, 0);
  assert.match(r.err, /AdbIME 未安装/);
  assert.match(r.out, /class=needs_human reason=adbkeyboard_not_installed/);
  assert.equal(ime(ctx), ORIG_IME);
});

test("text-input 输入法还原不生效 → needs_human，不报成功", async () => {
  const ctx = setup();
  const r = await run(ctx, ["text-input", "你好"], { FAKE_RESTORE_STUCK: "1" });
  assert.notEqual(r.code, 0);
  assert.match(r.out, /class=needs_human reason=ime_restore_failed/);
});

test("text-input 未持锁 → 拒绝，不切输入法", async () => {
  const ctx = setup({ lockOwner: "other-run-123" });
  const r = await run(ctx, ["text-input", "你好"]);
  assert.notEqual(r.code, 0);
  assert.match(r.out, /^text_input=fail class=fatal reason=lock_not_held/);
  assert.doesNotMatch(calls(ctx), /"ime"/);
});

test("text-input 没有焦点输入框 → retryable，不切输入法", async () => {
  const ctx = setup();
  const r = await run(ctx, ["text-input", "你好"], { FAKE_NO_FOCUS: "1" });
  assert.notEqual(r.code, 0);
  assert.match(r.out, /class=retryable reason=no_focused_input/);
  assert.doesNotMatch(calls(ctx), /"ime","set"/);
});

test("text-input 空文本 → empty_ok，退出码 0，不碰输入法", async () => {
  const ctx = setup();
  const r = await run(ctx, ["text-input", ""]);
  assert.equal(r.code, 0, `err=${r.err}`);
  assert.equal(r.out, "text_input=empty_ok bytes=0");
  assert.doesNotMatch(calls(ctx), /"ime"/);
});

const NATIVE_INPUT_ENV = {
  FAKE_XHS_NATIVE_INPUT: "1",
  DOUYIN_PYTHON_BIN: spawnSync("sh", ["-c", "command -v python3"], { encoding: "utf8" }).stdout.trim(),
};

// 真机判例：小红书长文 UnderLineRichEdit 实际输入已连通，UI focused 仍为 false。
// 移除有效 IME 连接匹配或精确回读，应使成功例失败；放宽包名检查应使拒绝例失败。
test("text-input 小红书原生长文标题在有效IME连接下精确回读，尽管UI焦点为false", async () => {
  const ctx=setup();
  const r=await run(ctx,["text-input","傍晚的颜色"],{...NATIVE_INPUT_ENV});
  assert.equal(r.code,0, r.err);
  assert.equal(readFileSync(join(ctx.state,"typed"),"utf8"),"傍晚的颜色");
  assert.equal(ime(ctx),ORIG_IME);
});
test("text-input 小红书无障碍缺焦点且IME连接属于其它App时拒绝，不能清空或输入", async () => {
  const ctx=setup();
  const r=await run(ctx,["text-input","傍晚的颜色"],{...NATIVE_INPUT_ENV,FAKE_IME_EDITOR_PACKAGE:"com.other.app"});
  assert.equal(r.code,2);
  assert.doesNotMatch(calls(ctx), /ADB_CLEAR_TEXT|ADB_INPUT_B64/);
});

test("text-input 小红书原生标题读回错误必须失败并还原输入法", async () => {
  const ctx=setup();
  const r=await run(ctx,["text-input","傍晚的颜色"],{...NATIVE_INPUT_ENV,FAKE_TYPED_OVERRIDE:"错误文本"});
  assert.equal(r.code,2);
  assert.match(r.err,/readback_mismatch|readback did not exactly match/);
  assert.equal(ime(ctx),ORIG_IME);
});

test("text-input 切换输入法后原生连接换到其它App时停止，不能发送并还原输入法", async () => {
  const ctx=setup();
  const r=await run(ctx,["text-input","傍晚的颜色"],{...NATIVE_INPUT_ENV,FAKE_IME_EDITOR_CHANGED_ON_SWITCH:"1"});
  assert.equal(r.code,2);
  assert.doesNotMatch(calls(ctx),/ADB_CLEAR_TEXT|ADB_INPUT_B64/);
  assert.equal(ime(ctx),ORIG_IME);
});

test("text-input 原生连接变化且输入法无法恢复时必须needs_human，不能报可重试", async () => {
  const ctx=setup();
  const r=await run(ctx,["text-input","傍晚的颜色"],{...NATIVE_INPUT_ENV,FAKE_IME_EDITOR_CHANGED_ON_SWITCH:"1",FAKE_RESTORE_STUCK:"1"});
  assert.equal(r.code,2);
  assert.doesNotMatch(calls(ctx),/ADB_CLEAR_TEXT|ADB_INPUT_B64/);
  assert.match(r.err,/failure_class=needs_human/);
});

const nestedFixture=new URL('./fixtures/zhihu-article-nested-focus.xml',import.meta.url).pathname;
test("text-input 真实知乎focused WebView容器不能遮蔽唯一标准EditText",async()=>{
 const ctx=setup();const r=await run(ctx,["text-input","傍晚的颜色"],{FAKE_NESTED_FOCUS_XML:nestedFixture});
 assert.equal(r.code,0,r.err);assert.equal(ime(ctx),ORIG_IME);
 assert.match(r.out,/field=com.zhihu.android:id\/editArticleTitle/);
});
test("text-input nested焦点成功输入后目标id变化必须失败并恢复IME",async()=>{
 const ctx=setup();const r=await run(ctx,["text-input","傍晚的颜色"],{FAKE_NESTED_FOCUS_XML:nestedFixture,FAKE_NESTED_TARGET_DRIFT:"1"});
 assert.equal(r.code,2);assert.match(r.out,/readback_mismatch/);assert.equal(ime(ctx),ORIG_IME);
});

for (const [name, change] of [
  ["多编辑框", x => x.replace('</hierarchy>', '<node class="android.widget.EditText" focused="true"/></hierarchy>')],
  ["password", x => x.replace(/<node[^>]*resource-id="com.zhihu.android:id\/editArticleTitle"[^>]*>/, n => n.replace('password="false"', 'password="true"'))],
  ["disabled", x => x.replace(/<node[^>]*resource-id="com.zhihu.android:id\/editArticleTitle"[^>]*>/, n => n.replace('enabled="true"', 'enabled="false"'))],
]) test('text-input 标准焦点'+name+'不降级native且不发送', async () => {
  const ctx=setup();const fixture=join(ctx.dir,'unsafe.xml');writeFileSync(fixture,change(readFileSync(nestedFixture,'utf8')));
  const r=await run(ctx,['text-input','测试'],{FAKE_NESTED_FOCUS_XML:fixture});
  assert.notEqual(r.code,0);assert.equal(ime(ctx),ORIG_IME);
  assert.doesNotMatch(calls(ctx),/ADB_CLEAR_TEXT|ADB_INPUT_B64|dumpsys input_method|"ime","set"/);
});
test('text-input 切IME后标准目标变化不clear不输入且恢复IME',async()=>{
  const ctx=setup();const r=await run(ctx,['text-input','测试'],{FAKE_NESTED_FOCUS_XML:nestedFixture,FAKE_NESTED_READY_DRIFT:'1'});
  assert.notEqual(r.code,0);assert.equal(parse(r.out).reason,'no_focused_input');assert.equal(ime(ctx),ORIG_IME);
  assert.doesNotMatch(calls(ctx),/ADB_CLEAR_TEXT|ADB_INPUT_B64/);
});

const douyinTitleEnv = {
  FAKE_DOUYIN_TITLE_FIXTURE: new URL("./fixtures/douyin-composer-title-before.xml", import.meta.url).pathname,
};
test("text-input 抖音发布标题随输入法切换平移，单次输入并精确读回", async () => {
  const ctx = setup();
  const title = "轻量验收样本";
  const r = await run(ctx, ["text-input", title], douyinTitleEnv);
  assert.equal(r.code, 0, r.err);
  assert.equal(parse(r.out).field, "com.ss.android.ugc.aweme:id/ij+");
  assert.equal(parse(r.out).source_sha256, parse(r.out).actual_sha256);
  assert.equal(readFileSync(join(ctx.state, "typed"), "utf8"), title);
  assert.equal((calls(ctx).match(/ADB_INPUT_B64/g) || []).length, 1);
  assert.equal(ime(ctx), ORIG_IME);
});

for (const change of ["page", "focus", "geometry"]) test("text-input 抖音发布标题拒绝切IME后漂移: " + change, async () => {
  const ctx = setup();
  const r = await run(ctx, ["text-input", "轻量验收样本"], { ...douyinTitleEnv, FAKE_DOUYIN_TITLE_READY: change });
  assert.equal(r.code, 2);
  assert.equal(parse(r.out).reason, "no_focused_input");
  assert.doesNotMatch(calls(ctx), /ADB_CLEAR_TEXT|ADB_INPUT_B64/);
  assert.equal(ime(ctx), ORIG_IME);
});

test("text-input 抖音发布标题实字读回不符时失败，不重输", async () => {
  const ctx = setup();
  const r = await run(ctx, ["text-input", "轻量验收样本"], { ...douyinTitleEnv, FAKE_TYPED_OVERRIDE: "错误标题" });
  assert.equal(r.code, 2);
  assert.equal(parse(r.out).reason, "readback_mismatch");
  assert.equal((calls(ctx).match(/ADB_INPUT_B64/g) || []).length, 1);
  assert.equal(ime(ctx), ORIG_IME);
});

const zhBodyFixtures=new URL('./fixtures/',import.meta.url).pathname;
const zhSource=JSON.parse(readFileSync(join(zhBodyFixtures,'zhihu-body-content-variants.json'),'utf8')).article.split('\n\n').slice(1).join('\n\n');
test('text-input 真实知乎正文布局增长与五个空行折叠精确验收且恢复IME',async()=>{
 const c=setup();const r=await run(c,['text-input',zhSource],{FAKE_ZHIHU_BODY_FIXTURES:zhBodyFixtures});
 assert.equal(r.code,0,r.err);assert.match(r.out,/comparison_mode=zhihu_article_paragraphs source_bytes=1150/);assert.equal(ime(c),ORIG_IME);
 assert.match(r.out,/actual_bytes=1145 actual_sha256=07f26ffe1b35d1aa938c45731685e4bdd76b18d758297e2cf574a689a0f6b541 paragraphs=6/);
 assert.equal(readFileSync(join(c.state,'typed'),'utf8'),zhSource);
 assert.equal((calls(c).match(/ADB_INPUT_B64/g)||[]).length,1);
});
test('text-input 知乎正文实字变化仍失败并恢复IME，不重输',async()=>{
 const c=setup();const r=await run(c,['text-input',zhSource],{FAKE_ZHIHU_BODY_FIXTURES:zhBodyFixtures,FAKE_ZHIHU_BODY_WRONG_TEXT:'1'});
 assert.equal(r.code,2);assert.match(r.out,/readback_mismatch/);assert.equal(ime(c),ORIG_IME);
 assert.equal((calls(c).match(/ADB_INPUT_B64/g)||[]).length,1);
});
test('text-input 知乎正文ready的bounds漂移不clear不输入且恢复IME',async()=>{
 const c=setup();const r=await run(c,['text-input',zhSource],{FAKE_ZHIHU_BODY_FIXTURES:zhBodyFixtures,FAKE_ZHIHU_BODY_READY_DRIFT:'1'});
 assert.equal(r.code,2);assert.match(r.out,/no_focused_input/);assert.equal(ime(c),ORIG_IME);assert.doesNotMatch(calls(c),/ADB_CLEAR_TEXT|ADB_INPUT_B64/);
});

const TT_SEARCH_ENV={FAKE_TOUTIAO_SEARCH_FIXTURES:zhBodyFixtures};
// XML and before/ready IME are real originals; typed IME is an explicitly synthetic ready-copy model.
test('text-input 头条真实前置和模拟精确typed成功且恢复IME',async()=>{
 const c=setup();const title='傍晚的颜色，慢一点也很好';const r=await run(c,['text-input',title],TT_SEARCH_ENV);
 assert.equal(r.code,0,r.err);assert.match(r.out,/field=com.ss.android.article.news:id\/cx/);assert.match(r.out,/comparison_mode=exact/);assert.equal(ime(c),ORIG_IME);
 assert.equal((calls(c).match(/ADB_INPUT_B64/g)||[]).length,1);
});
for(const [name,env] of [['ready XML变化',{FAKE_TOUTIAO_READY_DRIFT:'1'}],['ready实例变化',{FAKE_TOUTIAO_READY_TOKEN:'1'}]])test('text-input 头条'+name+'不clear不输入且恢复IME',async()=>{
 const c=setup();const r=await run(c,['text-input','测试'],{...TT_SEARCH_ENV,...env});
 assert.equal(r.code,2);assert.match(r.out,/no_focused_input/);assert.doesNotMatch(calls(c),/ADB_CLEAR_TEXT|ADB_INPUT_B64/);assert.equal(ime(c),ORIG_IME);
});
test('text-input 头条不安全XML在切IME前拒绝',async()=>{
 const c=setup();const r=await run(c,['text-input','测试'],{...TT_SEARCH_ENV,FAKE_TOUTIAO_UNSAFE:'1'});
 assert.equal(r.code,2);assert.doesNotMatch(calls(c),/ADB_CLEAR_TEXT|ADB_INPUT_B64|"ime","set"/);assert.equal(ime(c),ORIG_IME);
});
test('text-input TT literal accessibility wrapper saves distinct raw/source hashes and restores IME (synthetic typed IME)',async()=>{
 const c=setup();const r=await run(c,['text-input','傍晚的颜色，慢一点也很好'],{...TT_SEARCH_ENV,FAKE_TOUTIAO_PREFIX:'1'});
 assert.equal(r.code,0,r.err);assert.match(r.out,/comparison_mode=toutiao_search_accessibility_prefix source_bytes=36/);assert.match(r.out,/actual_bytes=48/);assert.equal(ime(c),ORIG_IME);
 const evidence=join(c.tmpRoot,'evidence','legacy');
 const comparison=JSON.parse(readFileSync(readdirSync(evidence).filter(x=>x.endsWith('-comparison.json')).map(x=>join(evidence,x))[0],'utf8'));
 assert.equal(comparison.raw.bytes,48);assert.notEqual(comparison.raw.sha256,comparison.source.sha256);
 assert.ok(readdirSync(evidence).some(x=>x.endsWith('-ime-typed.txt')));
 assert.equal((calls(c).match(/dumpsys.*input_method/g)||[]).length,3);
 assert.equal((calls(c).match(/ADB_INPUT_B64/g)||[]).length,1);
});
for(const [name,env] of [['bad prefix',{FAKE_TOUTIAO_BAD_PREFIX:'1'}],['typed token',{FAKE_TOUTIAO_TYPED_TOKEN:'1'}],['typed inactive',{FAKE_TOUTIAO_TYPED_INACTIVE:'1'}]])test('text-input TT '+name+' rejects after one broadcast and restores IME',async()=>{
 const c=setup();const r=await run(c,['text-input','测试'],{...TT_SEARCH_ENV,...env});
 assert.equal(r.code,2);assert.match(r.out,/readback_mismatch/);assert.equal(ime(c),ORIG_IME);assert.equal((calls(c).match(/ADB_INPUT_B64/g)||[]).length,1);
});
test('text-input 头条身份变化且IME无法恢复时needs_human',async()=>{
 const c=setup();const r=await run(c,['text-input','测试'],{...TT_SEARCH_ENV,FAKE_TOUTIAO_READY_TOKEN:'1',FAKE_RESTORE_STUCK:'1'});
 assert.equal(r.code,2);assert.match(r.err,/failure_class=needs_human/);assert.doesNotMatch(calls(c),/ADB_CLEAR_TEXT|ADB_INPUT_B64/);
});

const ZH_SEARCH_ENV={FAKE_ZHIHU_SEARCH_FIXTURES:zhBodyFixtures};
test('text-input 真实知乎短标题原三XML清除按钮收窄精确回读并恢复IME',async()=>{
 const c=setup();const r=await run(c,['text-input','傍晚的颜色，慢一点也很好'],ZH_SEARCH_ENV);
 assert.equal(r.code,0,r.err);assert.match(r.out,/comparison_mode=exact source_bytes=36/);assert.match(r.out,/actual_bytes=36/);assert.equal(ime(c),ORIG_IME);
 assert.equal((calls(c).match(/ADB_INPUT_B64/g)||[]).length,1);
});
test('text-input 知乎搜索ready收窄必须在clear/input前拒绝并恢复IME',async()=>{
 const c=setup();const r=await run(c,['text-input','傍晚的颜色，慢一点也很好'],{...ZH_SEARCH_ENV,FAKE_ZHIHU_SEARCH_READY_DRIFT:'1'});
 assert.equal(r.code,2);assert.match(r.out,/no_focused_input/);assert.doesNotMatch(calls(c),/ADB_CLEAR_TEXT|ADB_INPUT_B64/);assert.equal(ime(c),ORIG_IME);
});
test('text-input 知乎搜索实字变化拒绝并恢复IME，不重输',async()=>{
 const c=setup();const r=await run(c,['text-input','傍晚的颜色，慢一点也很好'],{...ZH_SEARCH_ENV,FAKE_ZHIHU_SEARCH_WRONG_TEXT:'1'});
 assert.equal(r.code,2);assert.match(r.out,/readback_mismatch/);assert.equal(ime(c),ORIG_IME);assert.equal((calls(c).match(/ADB_INPUT_B64/g)||[]).length,1);
});

// REVIEW165: complete bootstrap, real flock/owner guard and real focus helper; fake device only.
for (const [name, attrs] of [
  ["disabled", 'enabled="false"'], ["unfocusable", 'focusable="false"'],
  ["readonly", 'editable="false"'], ["password", 'password="true"'],
  ["combined", 'enabled="false" focusable="false" editable="false" password="true"'],
]) for (const phase of ["before", "ready", "typed"]) test('text-input XHS native protected '+name+' at '+phase, async()=>{
 const c=setup();const r=await run(c,['text-input','验收标题'],{...NATIVE_INPUT_ENV,FAKE_XHS_PROTECTED_PHASE:phase,FAKE_XHS_PROTECTED_ATTRS:attrs});
 assert.equal(r.code,2,r.out);assert.equal(ime(c),ORIG_IME);
 if(phase==='typed') {assert.match(r.out,/readback_mismatch/);assert.equal((calls(c).match(/ADB_INPUT_B64/g)||[]).length,1);}
 else {assert.match(r.out,/no_focused_input/);assert.doesNotMatch(calls(c),/ADB_CLEAR_TEXT|ADB_INPUT_B64/);}
 if(phase==='before')assert.doesNotMatch(calls(c),/"ime","set"/);
});


for (const [label, kind, title] of [["图文", "image", "晚风里的青蓝"], ["视频", "video", "雾色慢一点"]]) {
  test("text-input 小红书" + label + "标题框写后缩宽，单次输入逐字回读且恢复输入法", async () => {
    const ctx = setup();
    const result = await run(ctx, ["text-input", title], {
      FAKE_XHS_TITLE_FIXTURE_PREFIX: new URL("./fixtures/xhs-" + kind + "-note-title-", import.meta.url).pathname,
    });
    assert.equal(result.code, 0, result.err);
    const receipt = parse(result.out);
    assert.equal(receipt.comparison_mode, "exact");
    assert.equal(receipt.source_sha256, receipt.actual_sha256);
    assert.equal(readFileSync(join(ctx.state, "typed"), "utf8"), title);
    assert.equal((calls(ctx).match(/ADB_INPUT_B64/g) || []).length, 1);
    assert.equal(ime(ctx), ORIG_IME);
  });
}
