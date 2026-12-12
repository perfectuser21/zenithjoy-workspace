// 0929 获客采收误判 executor_lost 回归测试。
// 事故：harvest-cron 第 3 阶段「采收主体」（batch2）一跑 1~7 小时，服务端租约 10 分钟只靠零星的步骤上报续命，
// 两次上报间隔一超 10 分钟 sweep 就判 failed/executor_lost——西安 M4 日志证实这些批都「批完成 7~42 LEAD + 账本 finalize ok」。
// 修法：wall-report 新增 heartbeat 子命令（纯续租、不改步骤 note）；harvest-cron 在 batch2 期间起后台心跳循环，
// batch2 结束/脚本退出时停；父进程被 kill -9 时心跳自行退出，绝不替死掉的采收永久续租。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeTmp, makeFakeAdb, makePassthroughConvert, startFakeApi, makeEnv, runBash } from './wall-helpers.mjs';

const WR = new URL('../wall-report.sh', import.meta.url).pathname;
const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const wr = (env, ...args) => runBash(`"$BASH" "${WR}" ${args.map(q).join(' ')}`, env, { timeoutMs: 15_000 });

async function setup(t, opts = {}) {
  const dir = makeTmp();
  const api = await startFakeApi(opts);
  t.after(() => api.close());
  const env = makeEnv(dir, { apiBase: api.url, adb: makeFakeAdb(dir), convert: makePassthroughConvert(dir) });
  return { dir, api, env };
}

test('wall-report heartbeat：POST /heartbeat 纯续租，不发 steps（不覆盖步骤进度 note）', async (t) => {
  const { api, env } = await setup(t);
  await wr(env, 'start', 'SER1', '获客采收·AI', 'a,b,c,d');
  await wr(env, 'step', 'SER1', '3', 'doing', '词2: 学AI');
  const before = api.requests.filter((r) => /\/steps$/.test(r.url)).length;
  const r = await wr(env, 'heartbeat', 'SER1');
  assert.equal(r.status, 0);
  const hb = api.requests.filter((x) => /\/heartbeat$/.test(x.url));
  assert.equal(hb.length, 1);
  assert.equal(hb[0].url, `/api/workers/tasks/${api.taskId}/heartbeat`);
  assert.deepEqual(JSON.parse(hb[0].body.toString()), { executor_id: 'adb-wall' });
  assert.equal(api.requests.filter((x) => /\/steps$/.test(x.url)).length, before, 'heartbeat 不应该再报 step');
});

test('wall-report heartbeat：老服务端没有 /heartbeat（404）→ 退回 note 式续租（当前步 doing），租约照样续上', async (t) => {
  const { api, env } = await setup(t, { heartbeatCode: 404 });
  await wr(env, 'start', 'SER1', 't', 'a,b,c,d');
  await wr(env, 'step', 'SER1', '3', 'doing', '词1');
  await wr(env, 'heartbeat', 'SER1');
  const steps = api.requests.filter((x) => /\/steps$/.test(x.url)).map((x) => JSON.parse(x.body.toString()));
  const last = steps[steps.length - 1];
  assert.equal(steps.length, 2);
  assert.equal(last.step_index, 3);
  assert.equal(last.status, 'doing');
});

// 0929 上线实测：旧版生产 API 对未知路由先过全局鉴权，回的是 401 而不是 404——只认 404 的退回分支在 promote 前不生效
test('wall-report heartbeat：旧服务端对未知路由回 401 → 同样退回 note 式续租', async (t) => {
  const { api, env } = await setup(t, { heartbeatCode: 401 });
  await wr(env, 'start', 'SER1', 't', 'a,b,c,d');
  await wr(env, 'step', 'SER1', '3', 'doing', '词1');
  await wr(env, 'heartbeat', 'SER1');
  assert.equal(api.requests.filter((x) => /\/steps$/.test(x.url)).length, 2);
});

test('wall-report heartbeat：409（任务已结束）→ 不退回 note，执行器该停手', async (t) => {
  const { api, env } = await setup(t, { heartbeatCode: 409 });
  await wr(env, 'start', 'SER1', 't', 'a,b,c,d');
  await wr(env, 'step', 'SER1', '3', 'doing', '词1');
  await wr(env, 'heartbeat', 'SER1');
  assert.equal(api.requests.filter((x) => /\/steps$/.test(x.url)).length, 1);
});

test('wall-report heartbeat：无进行中任务 → 不发请求', async (t) => {
  const { api, env } = await setup(t);
  const r = await wr(env, 'heartbeat', 'SER1');
  assert.equal(r.status, 0);
  assert.equal(api.requests.length, 0);
});
