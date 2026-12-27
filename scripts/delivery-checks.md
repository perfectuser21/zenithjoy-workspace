# 并行检查交付

在仓库根目录运行，需要 Node.js 22、Git 和已登录且能读取 Actions 与分支保护的 gh。C 和 E 另需 Python 3 在内存中读取 ZIP 工件。D 使用根目录已声明的 yaml 依赖解析 GitHub main 的触发条件。Brain 从 localhost:5221 只读查询。不会触发工作流或发送通知。

```sh
node scripts/delivery-audit.mjs --help
node scripts/delivery-audit.mjs --task db01bd79-3c76-4be6-adc5-c885b3b2ae0d --task 08c7e018-f939-49f5-995b-f713eb1ebfea --task 21af9d98-22a2-4b49-b9df-c33ec6698bbf
node scripts/delivery-audit.mjs --only C,E --concurrency 2 --timeout-ms 30000 --json
node --test scripts/delivery-audit.test.mjs
```

## 登记验收证据

`node scripts/pstack-delivery.mjs candidate` 和合并后的 `terminal` 会在写入前检查同一 HEAD 已有及本次新增的绑定。按提示的序号查原单 `acceptance`（从 1 开始）。尚未验收的项暂不写入 `dod_evidence`，验收后再追加。

- 缺绑定时，核对判据原文、对应本地文件的 SHA256 和 `evidence` 中的摘要。
- 结果不规范时，核对原始工件。验收通过才填 `result` 为 `PASS` 或 `PASS+NOTES`，过程说明写入 `facts`。合并回执仅适用于下文 A 的指定判据。
- 同摘要的所有记录都要核对。发现失败或版本不符时，先处理失败原因并在当前 HEAD 重新验证。已登记的绑定不可替换。

## 巡检参数与判据

重复传入 `--task UUID` 时按首次出现顺序去重，忽略大小写。每张原单独占一行 A，JSON 的 `task` 标识原单，批量问题用 `A/UUID` 定位。B 至 E 各执行一次，与 A 共享并发上限。

默认全部运行，最多同时三项，每项总限时 20000 毫秒。可选 1–5 项并发，限时 1–300000 毫秒。退出码 0 表示所选检查通过，1 表示失败或缺证，2 表示参数无效。未选项显示未运行。数据源不可用或超时仅影响所在项。GitHub 和 Brain 的只读请求遇到短暂网络错误或 HTTP 408、429、500、502、503、504，最多再试两次，分别等待 100 和 200 毫秒。等待与重试共用原时限和并发槽。权限拒绝、原件缺失、解析或摘要校验失败均不重试。

- A 用 --task 指定原单 UUID，核对冻结验收、候选、合并、待验项及交接。未指定、判据空白或重复、冻结执行者与候选或终态不符均计缺证。通过 GitHub 核实仓库、分支、PR 编号和链接、HEAD 与合并 SHA。原单的 `payload.branch` 必须非空且与 GitHub PR 的 `head.ref` 一致。候选可省略 `branch`，提供时必须与原单一致。仅“同 HEAD 原生 CI、独立验证、按保护合并后读回 main 和原单交接”可用 `MERGED <合并 SHA>，14/14` 回执。该判据无论绑定哪种通过结果，都须有同一基线与 HEAD 的独立报告，以及合并前已通过的 14 项 GitHub Actions 门禁。检查记录每页 100 条，最多读取 10 页。总数超限或变化、页内条数不符、多页记录的 ID 无效或重复均计缺证。其他判据只接受绑定的 PASS 或 PASS+NOTES。
- B 对照 main 的 14 项已知门禁。最近 100 条 PR 运行中按工作流取最长三例，秒数从开始到末次更新，仅估算耗时。进行中、未确认恢复的取消、整次跳过、未知状态或耗时无效的样本均计缺证。失败、超时或取消只有在同仓源分支唯一对应一个目标 main 的开放或已合并 PR，且两个运行均在该 PR 有效期内，才可能归为历史。GitHub 在删分支后可能返回空的 pull_requests，非空时关联必须唯一且与 PR、提交一致。按 PR 和工作流编号找唯一最终 HEAD 运行，要求工作流路径相同、运行号更大、旧运行结束后才创建且成功。报告保留两次运行号、尝试号和提交。PR 重用分支、来源不明、样本内缺最终成功等均保留阻塞。成功工作流内的条件跳过作业不单独告警。同工作流同 SHA 多个运行 ID 提示复核，可能包含合法重复。
- C 和 E 按最近 30 次 main 运行逐项核对 API 与 Dashboard 实际部署作业。仅同版、同轮次、同仓 push 的分流检查成功且部署明确跳过时，记录跳过的运行号并向前查找。失败、在途、来源不明或作业清单不完整时停止，不使用旧成功替代。C 核对实际部署的提交及验收触发记录。按 Staging 运行号/尝试号匹配最近 30 条记录，验收触发自身的提交可能随主干前进。核对同仓 main 工作流来源、验收工件归属和 SHA-256 摘要，从工件 JSON 核对目标、部署 SHA、运行号与尝试号。工件过期、缺失、目标必需检查不全或不匹配计缺证。兼容 schema 1 的绑定检查，schema 2 还复核实测。C 和 E 在本次巡检中可复用已读取的同编号、同摘要、同验收运行和目标的工件。
- D 核对 GitHub 工作流清单及 main 触发条件。Staff Hub 两个发布入口、[七个历史入口](../docs/ci/retired-workflows/README.md)和 pilot-ubuntu-diagnostic 应保持停用。已移除的旧部署、生产晋级和回退、画布、截图验收与 Agent 预检入口重新出现即报警。杭州 API 和 Dashboard 生产、固定版本 Windows E2E、Agent 安装包与 phone-review-reopen 应仅允许 workflow_dispatch，任何自动触发均报警。API 与 Dashboard 预发应保留 main push，两项 Staff Hub 验收与业务线健康测试应保留 pull_request。列表不完整、源文件不可读或活动入口缺预期事件均记缺证。另列出本地 HEAD 的 API、Dashboard 和 services 代码引用线索。仅在指定文件中唯一命中已核实整行时，将 env-registry 的环境变量说明、knowledge 的数据标签和 staff-health 的 User-Agent 计为静态说明。同文件出现其他命中仍记缺证。静态扫描不能证明无流量。
- E 按流程查看 main 最近 30 条预发验收、手机巡检、Pilot 与会话健康记录，除 Pilot 外，样本内至少两次失败或超时即报反复失败。Pilot 保留历史失败编号。仅当同仓 main 同一工作流的最新运行成功、提交与查询时的 main HEAD 一致、开始于旧失败结束之后，且每个失败或超时作业在新运行中都以同名成功，才标为当前已恢复。按运行和尝试号核对完整作业列表，每次最多读取 100 条，超过上限计缺证。旧提交未因此通过复验。作业跳过、改名或证据不足时保留相应失败。单独汇总账号巡检和代码交付，任一异常仍影响 E 及退出码。session-health-check 的失败数只统计工作流运行，不能推算账号数。即使没有正式裁定，也读取两个预发部署和同次验收工件，按[业务观测规程](release-gate/staging-task.md)核对 schema 2 的登录、草稿保存与恢复、选题列表与详情，Dashboard 还核对当前配套 API 部署。business_observations 表示缺实测工件，topic_list_detail 表示缺选题关联观测。用 --api-run 和 --dashboard-run 分别传入 Brain 预发验收 run_key，单独核对同版同尝试的正式裁定和逐格证据。未传 run_key 或 Brain 返回 404 均记缺证。E 在一个并发槽内按剩余查询数平分剩余时间，单源超时或异常会标明来源，继续核对其余来源。phone-account-patrol 仅运行合同测试，不能证明手机在线。工作流成功不能替代业务原件。

报告只覆盖采样范围，不构成发布授权。
