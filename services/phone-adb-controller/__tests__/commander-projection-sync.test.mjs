// Commander 投影与三档权限对齐 + 平滑收工正规入口（Brain 任务 2fc3b6fc，决策 3c98fb36 阶段 2 补 / 018e4e84 同权 / ce4849e0）。
// #2043 只把真身 COMMANDER.md 改成三档（自动做 / Bark 请示 / 只报不做），三份投影（escort SOP / stream 哨兵 SOP / 分身唤起词）
// 仍写「无杀权 / 绝不终止 run」，escort、哨兵、分身照旧宪法行事；而「平滑收工」在真身里只有定义没有入口——Commander 想停只能
// kill（手机现场不清、锁不放、账本 lost）。这里钉两件事：
//   ① 三份投影：不得再含「无杀权」「绝不终止」；必含「三档」「平滑收工」「.stop」；平滑收工写明 touch ~/wf-runs/<TAG>.stop、禁止 kill -9；
//      Bark 请示写明命令；保留帮不拦 / 先动手后汇报 / 读不到就说读不到 / 注销权 / 心跳条款。
//   ② stop 文件机制：wf-run 起跑 export WF_STOP_FILE=~/wf-runs/<TAG>.stop；batch2 词边界、harvest-keyword 等锁与视频边界
//      检测到即按 deadline 同路径平滑收工（已采落池分拣、放锁），账本 finalize partial reason=commander_stop；无 stop 文件行为不变。
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = join(HERE, "..");
const read = (p) => readFileSync(join(SRC, p), "utf8");
const ZSH = spawnSync("bash", ["-lc", "command -v zsh"], { encoding: "utf8" }).stdout.trim();
const SKIP = !ZSH && "no zsh (CI: sudo apt-get install -y zsh)";

const PROJECTIONS = ["cmdr-escort.txt", "cmdr-stream.txt", "escort-claude-escalation.sh"];

// ── ① 投影文本守卫 ──
test("三份投影：删「无杀权」「绝不终止」，必含「三档」「平滑收工」「.stop」与三档名", () => {
  for (const p of PROJECTIONS) {
    const txt = read(p);
    assert.doesNotMatch(txt, /无杀权/, `${p} 仍写「无杀权」（与决策 018e4e84 冲突）`);
    assert.doesNotMatch(txt, /绝不终止/, `${p} 仍写「绝不终止」`);
    assert.match(txt, /三档/, `${p} 缺「三档」`);
    assert.match(txt, /平滑收工/, `${p} 缺「平滑收工」`);
    assert.match(txt, /\.stop/, `${p} 缺 stop 文件约定`);
    for (const tier of ["自动做", "Bark 请示", "只报不做"]) assert.match(txt, new RegExp(tier), `${p} 三档缺「${tier}」`);
  }
});

test("三份投影：平滑收工 = touch ~/wf-runs/<TAG>.stop，禁止 kill", () => {
  for (const p of PROJECTIONS) {
    const txt = read(p);
    assert.match(txt, /touch ~\/wf-runs\/<TAG>\.stop/, `${p} 平滑收工必须写明 touch ~/wf-runs/<TAG>.stop`);
    assert.match(txt, /禁止 kill/, `${p} 必须写明禁止 kill`);
    assert.match(txt, /kill -9/, `${p} 必须点名 kill -9 是禁区`);
  }
});

test("三份投影：Bark 请示写明命令（source bark.env → POST api.day.app/$BARK_TOKEN），禁把凭据文件内容重定向", () => {
  for (const p of PROJECTIONS) {
    const txt = read(p);
    assert.match(txt, /source ~\/\.credentials\/bark\.env/, `${p} Bark 请示缺 source bark.env`);
    assert.match(txt, /api\.day\.app\/\$BARK_TOKEN/, `${p} Bark 请示缺 POST 地址`);
    assert.match(txt, /主理人回复前不动手|回复前不动手/, `${p} Bark 请示缺「回复前不动手」`);
  }
});

test("三份投影：保留帮不拦（不判 FAIL 不扣格子）/ 先动手后汇报 / 读不到就说读不到 / 改代码只报不做", () => {
  for (const p of PROJECTIONS) {
    const txt = read(p);
    assert.match(txt, /帮不拦/, `${p} 缺帮不拦`);
    assert.match(txt, /不判 ?FAIL|绝不判 ?FAIL/, `${p} 帮不拦必须保留「不判 FAIL」`);
    assert.match(txt, /先动手后汇报/, `${p} 缺先动手后汇报`);
    assert.match(txt, /读不到/, `${p} 缺读不到就说读不到`);
    assert.match(txt, /改代码/, `${p} 只报不做档必须点名改代码`);
  }
});

test("cmdr-escort.txt：注销权只归 run 收尾 + 心跳条款仍在；cmdr-stream.txt 分身描述不再写「同样无杀权」", () => {
  const sop = read("cmdr-escort.txt");
  assert.match(sop, /本 TAG/, "注销条款：只认本 TAG 批完成");
  assert.match(sop, /commander-heartbeat/, "心跳条款必须保留");
  assert.match(sop, /禁止 openclaw cron rm/, "日志停滞≠收工禁令必须保留");
  const stream = read("cmdr-stream.txt");
  assert.doesNotMatch(stream, /同样无杀权/);
  assert.match(stream, /三档/);
  const esc = read("escort-claude-escalation.sh");
  assert.match(esc, /救活权/, "分身唤起词必须保留救活权例外");
  assert.match(esc, /docker inspect/, "救活权三前提（取证）必须保留");
  assert.equal(spawnSync(ZSH || "zsh", ["-n", join(SRC, "escort-claude-escalation.sh")], { encoding: "utf8" }).status, 0, "唤起词脚本必须过 zsh -n");
});

test("真身同步：历史 COMMANDER 保留 stop 文件，新通用 Commander 使用绑定 child 终止读回", () => {
  const law = read("COMMANDER.md");
  assert.match(law, /wf-runs\/<TAG>\.stop/, "宪法平滑收工定义必须写明 stop 文件入口");
  assert.match(law, /平滑收工[^\n]*(放锁)[^\n]*(落池)[^\n]*(回桌面)[^\n]*(finalize)/, "四步定义行保持不动（commander-positioning 守卫）");
  assert.match(read("commander/AGENTS.md"), /agent\.wait/, "正式 Commander 按官方 child 监督");
  assert.match(read("commander/skills/workflow-commander/SKILL.md"), /sessions\.abort[^\n]*终态读回独立/, "正式收尾取消与终态确认独立");
});

// ── ② stop 文件机制 ──
const LIB = join(SRC, "wf-limits.sh");
const lib = (cmd, env = {}) => spawnSync(ZSH, ["-c", `source ${LIB} || exit 99; ${cmd}`], { encoding: "utf8", env: { ...process.env, ...env }, timeout: 15000 });

test("wf_stop_requested / wf_stop_reason：stop 文件存在 → rc 0 / commander_stop；缺 WF_STOP_FILE 或文件不存在 → rc 1 / 空；到点优先报 deadline", { skip: SKIP }, () => {
  const home = mkdtempSync(join(tmpdir(), "wfstop-"));
  const stop = join(home, "t.stop");
  const base = { ...process.env }; delete base.WF_STOP_FILE; delete base.WF_RUN_START_TS; delete base.WF_NOW_TS;
  const noFile = spawnSync(ZSH, ["-c", `source ${LIB} || exit 99; wf_stop_requested; echo rc=$?; wf_stop_reason; echo`], { encoding: "utf8", env: base });
  assert.equal(noFile.stdout, "rc=1\n\n", "未设 WF_STOP_FILE 恒不停");
  const absent = lib("wf_stop_requested; echo rc=$?", { WF_STOP_FILE: stop });
  assert.equal(absent.stdout, "rc=1\n");
  writeFileSync(stop, "");
  const present = lib("wf_stop_requested; echo rc=$?; wf_stop_reason", { WF_STOP_FILE: stop });
  assert.equal(present.stdout, "rc=0\ncommander_stop\n", present.stderr);
  const both = lib("wf_stop_reason", { WF_STOP_FILE: stop, WF_RUN_START_TS: "1000", WF_NOW_TS: "99999", WF_RUN_MAX_SECONDS: "10" });
  assert.equal(both.stdout, "deadline\n", "到点与 stop 同时成立时报 deadline（总时限是硬上限）");
  const dl = lib("wf_stop_reason", { WF_RUN_START_TS: "1000", WF_NOW_TS: "99999", WF_RUN_MAX_SECONDS: "10" });
  assert.equal(dl.stdout, "deadline\n");
});
