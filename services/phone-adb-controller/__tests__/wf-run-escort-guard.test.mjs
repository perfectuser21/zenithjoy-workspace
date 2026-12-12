import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const SRC = join(dirname(fileURLToPath(import.meta.url)), "..");

test("SOP 真身与投影：自杀条款只认本 TAG 批完成 / 进程已退，禁止凭日志停滞注销", () => {
  const sop = readFileSync(join(SRC, "cmdr-escort.txt"), "utf8");
  const law = readFileSync(join(SRC, "COMMANDER.md"), "utf8");
  for (const [name, txt] of [["cmdr-escort.txt", sop], ["COMMANDER.md", law]]) {
    assert.match(txt, /本 TAG/, `${name} 缺「本 TAG」判据`);
    assert.match(txt, /pgrep -f ["']?wf-run\.sh\.\*--tag/, `${name} 缺进程级复核`);
    assert.match(txt, /日志(读不到|停滞)[^\n]*(≠|不等于|不算)\s*收工/, `${name} 缺「日志停滞≠收工」禁令`);
    assert.match(txt, /cron list --json/, `${name} 注销前必须 --json 按 name 全等取 id`);
  }
  assert.doesNotMatch(sop, /日志出现"批完成"或起跑已超4小时→exec 跑 openclaw cron list 按消息里给的完整escort名/, "旧的宽松自杀条款必须删除");
});
