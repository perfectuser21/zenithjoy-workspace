# 并行检查交付

在仓库根目录运行，需要 Node.js 22、Git 和已登录且能读取 Actions 与分支保护的 gh。C 另需 Python 3 在内存中读取 ZIP 工件。Brain 从 localhost:5221 只读查询。不会触发工作流或发送通知。

```sh
node scripts/delivery-audit.mjs --help
node scripts/delivery-audit.mjs --task db01bd79-3c76-4be6-adc5-c885b3b2ae0d --task 08c7e018-f939-49f5-995b-f713eb1ebfea --task 21af9d98-22a2-4b49-b9df-c33ec6698bbf
node scripts/delivery-audit.mjs --only C,E --concurrency 2 --timeout-ms 30000 --json
node --test scripts/delivery-audit.test.mjs
```

重复传入 `--task UUID` 时按首次出现顺序去重，忽略大小写。每张原单独占一行 A，JSON 的 `task` 标识原单，批量问题用 `A/UUID` 定位。B 至 E 各执行一次，与 A 共享并发上限。

默认全部运行，最多同时三项，每项总限时 20000 毫秒。可选 1–5 项并发，限时 1–300000 毫秒。退出码 0 表示所选检查通过，1 表示失败或缺证，2 表示参数无效。未选项显示未运行。数据源不可用或超时仅影响所在项。GitHub 和 Brain 的只读请求遇到短暂网络错误或 HTTP 408、429、500、502、503、504，最多再试两次，分别等待 100 和 200 毫秒。等待与重试共用原时限和并发槽。权限拒绝、原件缺失、解析或摘要校验失败均不重试。

- A 用 --task 指定原单 UUID，核对冻结验收、候选、合并、待验项及交接。未指定、判据空白或重复、冻结执行者与候选或终态不符均计缺证。通过 GitHub 核实仓库、分支、PR 编号和链接、HEAD 与合并 SHA。原单的 `payload.branch` 必须非空且与 GitHub PR 的 `head.ref` 一致。候选可省略 `branch`，提供时必须与原单一致。仅“同 HEAD 原生 CI、独立验证、按保护合并后读回 main 和原单交接”可用 `MERGED <合并 SHA>，14/14` 回执。该判据无论绑定哪种通过结果，都须有同一基线与 HEAD 的独立报告，以及合并前已通过的 14 项 GitHub Actions 门禁。检查记录每页 100 条，最多读取 10 页。总数超限或变化、页内条数不符、多页记录的 ID 无效或重复均计缺证。其他判据只接受绑定的 PASS 或 PASS+NOTES。
- B 对照 main 的 14 项已知门禁。最近 100 条 PR 运行中按工作流取最长三例，秒数从开始到末次更新，仅估算耗时。按运行号分别列出进行中、取消、整次跳过、未知状态或耗时无效的样本，均计缺证。成功工作流内的条件跳过作业不单独告警。同工作流同 SHA 多个运行 ID 提示复核，可能包含合法重复。
- C 核对 main 最新 API 和 Dashboard 预发运行的提交及验收触发记录。按 Staging 运行号/尝试号匹配最近 30 条记录，验收触发自身的提交可能随主干前进。核对同仓 main 工作流来源、验收工件归属和 SHA-256 摘要，从工件 JSON 核对目标、部署 SHA、运行号与尝试号。工件过期、缺失、目标必需检查不全或不匹配计缺证。
- D 读取两个 Staff Hub 退役流程状态，列出本地 HEAD 的 API、Dashboard 和 services 代码引用线索。仅在指定文件中唯一命中已核实整行时，将 env-registry 的环境变量说明、knowledge 的数据标签和 staff-health 的 User-Agent 计为静态说明。同文件出现其他命中仍记缺证。静态扫描不能证明无流量。
- E 按流程查看 main 最近 30 条预发验收、手机巡检、Pilot 与会话健康记录，除 Pilot 外，样本内至少两次失败或超时即报反复失败。Pilot 保留历史失败编号。仅当同仓 main 同一工作流的最新运行成功、提交与查询时的 main HEAD 一致、开始于旧失败结束之后，且每个失败或超时作业在新运行中都以同名成功，才标为当前已恢复。按运行和尝试号核对完整作业列表，每次最多读取 100 条，超过上限计缺证。旧提交未因此通过复验。作业跳过、改名或证据不足时保留相应失败。用 --api-run 和 --dashboard-run 分别传入 Brain 预发验收 run_key，与最新部署版本核对。未传 run_key 或 Brain 返回 404 均记缺证。E 在一个并发槽内按剩余查询数平分剩余时间，单源超时或异常会标明来源，继续核对其余来源。phone-account-patrol 仅运行合同测试，不能证明手机在线。工作流成功不能替代业务原件。

报告只覆盖采样范围，不构成发布授权。
