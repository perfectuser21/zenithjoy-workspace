# 手机、API 和 Dashboard 预发验收读回

## 按原单验收

原负责人按[原单部署验收](../../AGENTS.md#原单部署验收)确定新任务的验收范围。逐项核对原单要求的同版部署、真实业务结果和独立验收证据。已冻结的验收项仍然有效。缺证、版本不符或读取返回 HTTP 401 时，对应项保留待验。

`node scripts/release-gate/replay.mjs "$MERGE_SHA" "$REFS"` 按 main 合并差异只读回放，不写原单。REFS 是可省略的仓外 JSON。回放的检查范围不改变原单验收范围。

- 手机控制器从 `~/.config/zenithjoy/candidate-observations/<合并SHA>/candidate.json` 读取双机部署标识。跨机时在 REFS 提供 `release_ids` 和 `observation_ids`。`deployed` 只证明同版双机部署观测匹配。回放还会用 `business_run_ids` 数组和 `business_acceptance_task_ids` 映射核对整包业务准入。局部改动按受影响路径核对真实运行和独立验收，整包准入仅在原单要求或生产晋级时适用。
- 普通 P-Stack 原单从 `result.pr_url`、`head_sha`、`facts` 和 `evidence` 核对交付。API 和 Dashboard 还要核对同一部署尝试中的实际请求、预期结果及独立读回。比如修改员工草稿接口时，其他草稿接口的成功记录无法证明员工接口可用。
- 回放历史 Brain 正式裁定时，分别在 REFS 的 `api`、`dashboard` 字段提供已有的 `run_key`。普通原单无需为此创建旧记录。

API 和 Dashboard 读到实时部署时，回放逐项核对历史工件的提交、运行编号和尝试次数。Dashboard 同时核对配套 API。若有差异，`history.pending` 只显示原因，隐藏错次观测。未读到实时部署时仍可查看历史工件。`formal.verified` 只反映本次回放所选的历史合同。缺少 `run_key` 时，回放仍报告待验，不据此推断普通原单的交付状态。

例如，仅修复固定版本拉取超时时，在对应预发版本上实测冷拉取、缓存命中和版本一致性，并核对隔离环境中的超时与恢复证据。若回放因缺少无关流程的运行记录显示待验，只能引用已核实的部署观测和本次实测结果。不得据此宣称整包通过，也不得取消原单已要求的业务验收。

## 核对手机发布档案

变更 104 只读合同来源时，按预期合并方式核对提交历史。构建器要求 `product-map/contracts/variants/douyin_lead_outreach.readonly.json` 中的提交是发布版本的祖先，且该合同引用的档案是合同提交的祖先。固定标签能保存对象，无法建立祖先关系。

压缩合并会把候选的文件放在主线基线之后。对已经固定的合同提交，在仓库根目录用实际基线核对。以下命令适用于候选已检出且 `origin/main` 已更新的情形。

```sh
revision=$(git show HEAD:product-map/contracts/variants/douyin_lead_outreach.readonly.json | jq -er .revision)
git merge-base --is-ancestor "$revision" origin/main
```

若只有候选分支包含该提交，压缩合并后 104 将无法构建。应先解决来源可达性，再按实际合并结果验证只读包与历史回退。保留原合同的摘要和来源校验。

## 只读诊断历史 v1

保留原单的冻结目标、规程摘要和独立验收项。在仓外 REFS 顶层填写 staging_task_id 原单 UUID。已有验收任务可在 staging_acceptance_task_ids 中按 api、dashboard 填写 UUID。用实际 main 合并 SHA 回放。

```sh
node scripts/release-gate/replay.mjs "$MERGE_SHA" "$REFS"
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

独立报告应标明实际验证的基线、候选和操作结果。核实业务结果时，对照部署版本、运行编号和尝试次数，查看同次运行的原始观测。PR 文字、子单自报和工作流成功都不能填补这些缺口。
