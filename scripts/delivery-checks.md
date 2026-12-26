# 并行检查交付

在仓库根目录运行，需要 Node.js 22、Git 和已登录且能读取 Actions 与分支保护的 gh。Brain 从 localhost:5221 只读查询。不会触发工作流或发送通知。

```sh
node scripts/delivery-audit.mjs --task 22691dbb-2664-4836-b1e4-3381c4a52341
node scripts/delivery-audit.mjs --only C,E --concurrency 2 --timeout-ms 30000 --json
node --test scripts/delivery-audit.test.mjs
```

默认全部运行，最多同时三项，每项总限时 20000 毫秒。可选 1–5 项并发，限时 1–300000 毫秒。退出码 0 表示所选检查通过，1 表示失败或缺证，2 表示参数无效。未选项显示未运行。数据源不可用或超时仅影响所在项。

- A 用 --task 指定原单 UUID，核对冻结验收、候选、合并、待验项及交接。未指定即缺证。
- B 对照 main 的 14 项已知门禁。最近 100 条 PR 运行中按工作流取最长三例，秒数从开始到末次更新，仅估算耗时。进行中、跳过或未知结论计缺证。同工作流同 SHA 多个运行 ID 提示复核，可能包含合法重复。
- C 核对 main 最新 API 和 Dashboard 预发运行的提交及验收触发记录。按 Staging 运行号/尝试号匹配最近 30 条记录，验收触发自身的提交可能随主干前进。
- D 读取两个 Staff Hub 退役流程状态，列出本地 HEAD 的 API、Dashboard 和 services 代码引用线索。需另核实实际流量。
- E 按流程查看 main 最近 30 条预发验收、手机巡检、Pilot 与会话健康记录，样本内至少两次失败或超时即报反复失败。用 --api-run 和 --dashboard-run 分别传入 Brain 预发验收 run_key，与最新部署版本核对。工作流成功不能替代业务原件。

报告只覆盖采样范围，不构成发布授权。
