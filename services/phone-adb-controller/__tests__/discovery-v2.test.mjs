import { test } from "node:test";
import assert from "node:assert/strict";

test("fetch-seen-titles: 按业务线查视频库已有标题,去空白去空值", async () => {
  const { createRequire } = await import("node:module");
  const { seenTitles } = createRequire(import.meta.url)("../fetch-seen-titles.js");
  const calls = [];
  const pool = { query: async (sql, params) => { calls.push({ sql, params }); return { rows: [{ title: " 标题 一\n第二行 " }, { title: "" }, { title: null }, { title: "标题二" }] }; } };
  assert.deepEqual(await seenTitles(pool, "jinuo"), ["标题 一 第二行", "标题二"]);
  assert.match(calls[0].sql, /FROM zenithjoy\.leadgen_videos/);
  assert.deepEqual(calls[0].params, ["jinuo"]);
});
