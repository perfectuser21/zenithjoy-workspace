# API 和 Dashboard 预发验收读回

新任务可在首次冻结时选择按 Brain 任务核对证据。保留独立的 acceptance 项「读回本次 main 合并版本的预发部署与真实业务验收」。把下面命令的输出单独放在 coding_pathway_selection.intent 的一行。按实际受影响的 Web 目标传参，手机不参与摘要。

```sh
node --input-type=module -e "import {taskContract} from './scripts/release-gate/staging-task.mjs'; console.log(taskContract(['api','dashboard']))"
```

该标记只供 Workspace 选择读回方式。它冻结 releaseContract 的目标和逐格规程摘要。历史原单继续使用原有 run_key，不补写标记。生产发布与手机验收沿用原流程。

在仓外 REFS JSON 的 staging_acceptance_task_ids 对象中，以 api、dashboard 为键填写对应验收任务 UUID。terminal 从工作树标记读取原单。只读回放另在 REFS 顶层提供 staging_task_id 原单 UUID，然后运行 `node scripts/pstack-delivery.mjs replay "$MERGE_SHA" "$REFS"`。只读回放不会创建或修改任务。

检查 targets 下各目标的 history、deployment 和 formal。history 从 GitHub 查验工作流、工件归属、压缩包摘要与自动检查。deployment 给出当前预发版本和部署尝试。Dashboard 同时核对配套 API。formal 列出冻结规程、缺少裁定的逐格要求和任务关联问题。任务 ID、父子关系、租户、完成状态和不同执行者只能帮助定位证据。

## 为什么仍待验

核对 Cecelia e0fa745105683eb07ad0e4e670bd8c73d3d5b253 的 packages/brain/src 后，未找到能为这两个目标签发同一业务工件逐格裁定的生产方。

- lib/poteto-independent-e2e.js 核对编码候选的基线与 HEAD。lib/workspace-protected-delivery.js 的合并后回执限定于受管 external-worker 的 codex_dev。
- lib/workspace-candidate-completion.js 验证候选安装。lib/commander-verification-transport.js 绑定 Commander 的父控制器、运行和固定输入。
- staging-business-verification.yml 产出自动检查工件，无法独立裁定冻结规程。

因此即使任务自报 PASS、所有自动检查成功，正式验收仍为 pending。缺少可信签发者时不能用本地 JSON 补证或结单。
