# API 和 Dashboard 预发验收读回

## 新任务

首次冻结时按仓库 AGENTS.md 单列「读回本次 main 合并版本的预发部署与真实业务验收」。不要在 intent 中添加 `workspace-staging-tasks/` 标记。Workspace 已停用该标记的生成和交付入口。Brain 冻结发生在候选登记之前，消费端无法撤销已冻结的选择。

按原流程使用仓外 REFS 中的 api、dashboard 提供 Brain 验收 run_key。没有可读的正式原件就保留待验。不要为补证创建子单、填入本地 PASS 或改写原单。手机验收和生产发布各自沿用原保护。

## 只读诊断历史 v1

保留原单的冻结目标、规程摘要和独立验收项。在仓外 REFS 顶层填写 staging_task_id 原单 UUID。已有验收任务可在 staging_acceptance_task_ids 中按 api、dashboard 填写 UUID。用实际 main 合并 SHA 回放。

```sh
node scripts/pstack-delivery.mjs replay "$MERGE_SHA" "$REFS"
```

回放不写任务。待验时退出码为 1。查看 targets 下各目标的 history（GitHub 运行、工件归属、摘要与自动检查）、deployment（当前预发版本及尝试）和 formal（规程、缺失格及任务关联问题）。Dashboard 同时核对配套 API。保留原单和工作树，不要切换合同重试。

## 证据缺口

API 冒烟工件记录草稿读写、旧版本冲突和恢复等布尔结果，缺少对其他租户写入的独立观测。Dashboard 工件没有本次受影响业务的列表和详情逐项观测。两者都不能证明覆盖了本次变更的全部业务。

Cecelia `7cf081c74184295230c760fda9baac78d4b52d66` 的 `packages/brain/src/lib/shipping-evidence.js` 校验独立报告的验证者、候选版本和验收项摘要绑定。仅靠这些字段无法核实独立 Codex 线程在同一次预发部署上实际观测了哪些结果。PR 文字、子单自报和工作流成功都不能填补这些缺口。只有能直接取得独立执行来源、同版工件及逐格业务观测后，才可考虑开放新合同。
