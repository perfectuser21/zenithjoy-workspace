// 使用合成数据验证通用探针 schema、结果汇总与未知状态，旧业务执行器已退役。
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { evaluateExpect, summarizeGate, runProbes } from "../verify-step.mjs";

const require = createRequire(import.meta.url);
const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = join(HERE, "..");
const CHECKS = join(SRC, "checks");
const { loadChecks, validateSchema } = require(join(CHECKS, "probes-lib.js"));
const FIXTURE = join(HERE, "fixtures", "synthetic-probes.yaml");

// ── ① 探针声明失败语义 ─────────────────────────────────────────────────
test("合成探针声明明确失败分类与处理方式", () => {
  const {doc,errors}=loadChecks(FIXTURE,join(CHECKS,"schema.json"));
  assert.deepEqual(errors,[]);assert.equal(doc.probes.length,6);
  for(const p of doc.probes){assert.ok(["retryable","needs_human","fatal"].includes(p.failure_class));assert.ok(["stop_run","fail_stage"].includes(p.on_fail));}
});

test("schema 拒缺 failure_class / on_fail、拒闭集外取值", () => {
  const schema = JSON.parse(readFileSync(join(CHECKS, "schema.json"), "utf8"));
  const { doc } = loadChecks(FIXTURE, join(CHECKS, "schema.json"));
  const base = JSON.parse(JSON.stringify(doc.probes[0]));
  for (const bad of [{ failure_class: undefined }, { on_fail: undefined }, { failure_class: "empty_ok" }, { on_fail: "warn" }]) {
    const p = { ...base, ...bad };
    for (const k of Object.keys(bad)) if (bad[k] === undefined) delete p[k];
    assert.ok(validateSchema({ ...doc, probes: [p] }, schema).length > 0, JSON.stringify(bad));
  }
});

// ── ② verify-step 判 pass + gate 汇总 ───────────────────────────────────
test("evaluateExpect: >= <= == 对 value/ref；not_null_all 数组/标量/空；ref 缺 → null", () => {
  assert.equal(evaluateExpect({ op: ">=", ref: "metrics.videos_pushed" }, 3, { videos_pushed: 3 }), true);
  assert.equal(evaluateExpect({ op: ">=", ref: "metrics.videos_pushed" }, 2, { videos_pushed: 3 }), false);
  assert.equal(evaluateExpect({ op: "<=", value: 0 }, 0, {}), true);
  assert.equal(evaluateExpect({ op: "<=", value: 0 }, 4, {}), false);
  assert.equal(evaluateExpect({ op: "==", value: 1 }, 1, {}), true);
  assert.equal(evaluateExpect({ op: "==", value: 1 }, 0, {}), false);
  assert.equal(evaluateExpect({ op: "not_null_all" }, ["jinuo", "yuesheng"], {}), true);
  assert.equal(evaluateExpect({ op: "not_null_all" }, ["jinuo", null], {}), false);
  assert.equal(evaluateExpect({ op: "not_null_all" }, ["jinuo", ""], {}), false);
  assert.equal(evaluateExpect({ op: "not_null_all" }, "jinuo", {}), true, "单行单列回标量");
  assert.equal(evaluateExpect({ op: "not_null_all" }, [], {}), true);
  assert.equal(evaluateExpect({ op: ">=", ref: "metrics.nope" }, 3, {}), null);
  assert.equal(evaluateExpect({ op: ">=", value: 1 }, "abc", {}), null, "非数字 observed 判不了");
});

test("summarizeGate: 全过 → continue；有 stop_run 失败 → stop_run；只有 fail_stage 失败 → fail_stage；needs_human/fatal 失败才告警；读不回 → unknown/fail_stage；无探针 → none", () => {
  const P = (key, pass, failure_class = "retryable", on_fail = "fail_stage") => ({ key, pass, failure_class, on_fail });
  assert.deepEqual(summarizeGate([]), { verdict: "none", action: "continue", failed: [], unknown: [], alert: false });
  assert.equal(summarizeGate([P("a", true)]).action, "continue");
  const g1 = summarizeGate([P("a", false, "needs_human", "stop_run"), P("b", false)]);
  assert.deepEqual([g1.verdict, g1.action, g1.alert], ["fail", "stop_run", true]);
  assert.deepEqual(g1.failed, ["a", "b"]);
  const g2 = summarizeGate([P("a", false), P("b", true)]);
  assert.deepEqual([g2.verdict, g2.action, g2.alert], ["fail", "fail_stage", false]);
  const g3 = summarizeGate([P("a", null), P("b", true)]);
  assert.deepEqual([g3.verdict, g3.action, g3.alert, g3.unknown], ["unknown", "fail_stage", false, ["a"]]);
});

test("runProbes: 合成指标返回 pass 和 gate，缺指标明确 unknown", async () => {
  const {doc}=loadChecks(FIXTURE,join(CHECKS,"schema.json"));
  const ok=await runProbes({doc,stage:"cleanup",params:{metrics:{lock_released:1,safe_desktop_visible:1}}});
  assert.ok(ok.probes.every(p=>p.pass===true));assert.equal(ok.gate.action,"continue");
  const bad=await runProbes({doc,stage:"cleanup",params:{metrics:{lock_released:0,safe_desktop_visible:1}}});
  assert.deepEqual([bad.gate.verdict,bad.gate.action,bad.gate.failed],["fail","fail_stage",["metric_one"]]);
  const missing=await runProbes({doc,stage:"cleanup",params:{metrics:{lock_released:1}}});
  assert.deepEqual([missing.gate.verdict,missing.gate.action,missing.gate.unknown],["unknown","fail_stage",["metric_two"]]);
});

test("verify-step CLI: --metrics 直接收 JSON（执行机工件不在 mmv 上）", () => {
  const r = spawnSync(process.execPath, [join(SRC, "verify-step.mjs"), "--stage", "cleanup", "--checks", FIXTURE, "--metrics", JSON.stringify({ close_app_attempts: 1, lock_released: 1, safe_desktop_visible: 0 })], { encoding: "utf8" });
  const out = JSON.parse(r.stdout.trim().split("\n").pop());
  assert.deepEqual(out.gate.failed, ["metric_two"]);
  assert.equal(out.gate.alert, true, "cleanup needs_human 告警");
});
