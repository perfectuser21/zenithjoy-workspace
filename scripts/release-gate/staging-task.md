# API 和 Dashboard 预发验收读回

## 新任务

首次冻结时按仓库 AGENTS.md 单列「读回本次 main 合并版本的预发部署与真实业务验收」。不要在 intent 中添加 `workspace-staging-tasks/` 标记。Workspace 已停用该标记的生成和交付入口。Brain 冻结发生在候选登记之前，消费端无法撤销已冻结的选择。

普通原单的 terminal 从任务标记读取原单。只读回放时，可把原单 UUID 写入仓外 REFS 的 `origin_task_id`，执行 `node scripts/pstack-delivery.mjs replay "$MERGE_SHA" "$REFS"`。入口核对执行者、运行、分支、PR 候选和真实 main 合并 SHA。不要混用历史合同的 staging_task_id 或子单。无原单编号时仍可只读查询部署和工件。

未提供有效的旧验收编号时，不再探测已退役的 Brain 验收门户。查看 `formal.candidate_reports` 中原单按摘要直接绑定的同 HEAD 独立代码报告，`formal.spec_sha` 和 `formal.missing_checks` 列出当前预发规程及仍需独立裁定的项目。报告的 base_sha 是原单登记的对照版本。预发工件不证明代码报告的验证者在合并后执行了业务。只有确有历史正式原件时才通过 REFS 的 api、dashboard 显式指定 run_key 只读核验。缺证保留待验，不创建子单、不填本地 PASS、不改写原单。手机与生产保护保持不变。

普通原单可用 `node scripts/pstack-delivery.mjs replay "$MERGE_SHA"` 只读回放。读到实时部署时，回放逐项核对历史工件的提交、运行编号和尝试次数。Dashboard 同时核对配套 API。若有差异，`history.pending` 只显示原因，隐藏错次观测。未读到实时部署时仍可查看历史工件。正式验收结果见 `formal.verified`。

## 只读诊断历史 v1

保留原单的冻结目标、规程摘要和独立验收项。在仓外 REFS 顶层填写 staging_task_id 原单 UUID。已有验收任务可在 staging_acceptance_task_ids 中按 api、dashboard 填写 UUID。用实际 main 合并 SHA 回放。

```sh
node scripts/pstack-delivery.mjs replay "$MERGE_SHA" "$REFS"
```

回放不写任务。待验时退出码为 1。查看 targets 下各目标的 history（GitHub 运行、工件归属、摘要与自动检查）、deployment（当前预发版本及尝试）和 formal（规程、缺失格及任务关联问题）。Dashboard 同时核对配套 API。保留原单和工作树，不要切换合同重试。

## 复核自动观测

工件格式与原单冻结合同分别编号。回放先核对 GitHub 工作流、部署 SHA、运行及尝试、工件归属和摘要，再读取 history。旧工件 schema 1 只有 checks，missing_observations 会列出 business_observations。无法用这些布尔值推算实测值。

schema 2 的 observations 提供以下读回值。

- before、after 记录业务操作前后的在线版本。anonymous_status、session_status 分别记录匿名请求与登录后会话的 HTTP 状态。
- draft 记录同一租户和公司的草稿版本与负责人指纹。保存、恢复各增加一个版本，负责人先改变再复原。API 还核对旧版本写入返回 409 且冲突后的草稿与保存结果相同。Dashboard 重新加载页面，核对摘要版本及摘要、详情中的负责人。
- topics 记录选题总数和首条选题的列表、详情指纹。两次 GET 的编号、标题、状态必须一致。空列表会在 missing_observations 列出 topic_list_detail。指纹只在本次观测内可比较，工件不保存随机盐或业务原文。

## 证据缺口

missing_observations 只描述自动采集范围。选题来自员工共享工作区，只读关联无法证明界面提交的草稿在列表中显示。草稿读回也不能证明其他租户未发生写入。独立验收仍需核对本次变更的影响范围和逐格结果，缺证时保留 formal 待验。

Cecelia `7cf081c74184295230c760fda9baac78d4b52d66` 的 `packages/brain/src/lib/shipping-evidence.js` 校验独立报告的验证者、候选版本和验收项摘要绑定。仅靠这些字段无法核实独立 Codex 线程在同一次预发部署上实际观测了哪些结果。PR 文字、子单自报和工作流成功都不能填补这些缺口。只有能直接取得独立执行来源、同版工件及逐格业务观测后，才可考虑开放新合同。

## 独立签发缺口

Cecelia `d93842a0d221deaaa74b2b244061cdd8a2809e96` 的 `packages/brain/src/lib/workspace-protected-delivery.js` 在 saveWorkspacePostMerge 中仅接收受管原运行的后置证据，拒绝使用 verifier 报告交付的普通交互单。现有受管回执的 criterion 与摘要也没有规定怎样绑定具体预发工件。不能直接用回执的 PASS 结单。

要让普通原单获得正式通过，独立执行方需要在本次预发上实际运行受影响业务，并由受保护入口提供可读回的原件，绑定原单和实际执行身份、合并 SHA、部署与验证的运行及尝试、工件摘要、规程摘要和每项实测。Dashboard 还要绑定当时的 API。消费端须与 GitHub 工件及实时部署逐项核对。当前没有该签发入口，旧门户也已退役，普通交互单若无既有原件会继续待验。
