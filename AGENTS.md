# ZenithJoy 工作区

## P-Stack 编程入口

编程只用 P-Stack。收到自然语言编程请求时，先运行 `bash scripts/ensure-coding-skills-source.sh`，从 `.claude/skills/.skills-source.json` 固定的发行加载团队 `/dev`（`.claude/skills/dev/SKILL.md`）。原负责人通过 `/dev` 读取固定版本的 Poteto Mode，直接按适用的 P-Stack 原版 PLAY 执行。

核对原任务执行权，使用绑定原任务的隔离工作树和 `cp-MMDDHHNN-任务名` 分支，任务名用小写英文、数字和连字符。原负责人按 Babysit 跟进 PR。

## P-Stack 候选交付

对当前 PR 的完整提交 SHA 执行 P-Stack 原版独立验证。原负责人按 Shipping 核对目标分支基线和验证证据。原单要求完整交付时，独立验证和必需 CI 通过且满足分支保护要求后，直接合并到 `main`，读回交付结果、结单并清理本任务分支。原单仅要求交付 PR 时，保留开放的 PR 和分支，不合并、不发布。

### 原单部署验收

原负责人直接用团队 `/dev` 同发行的 `engine-ship` 登记候选，用 `engine-pr-watchdog` 记录终态。冻结新原单时，按实际改动和调用方列出受影响的行为、预期结果与证据。目录名和自动部署范围不能单独决定验收范围。

- 仅改构建、依赖拉取等基础设施时，在实际运行环境验证改动。例如修复固定版本拉取超时，核对冷拉取、超时恢复、失败上限、缓存命中和版本一致性，无需触发无关的发布或客户触达。
- 改动业务行为时，逐条验证受影响的真实流程。共享依赖或混合改动覆盖所有受影响的调用方。无法确定影响时先查清依赖，不能按纯基础设施结单。
- 涉及部署时，合并后按[预发验收读回](scripts/release-gate/staging-task.md)核对目标、合并 SHA 和同版实测结果。CI 或安装成功不能替代行为证据。已冻结的原单沿用原验收项，缺证保持待验。

手机控制器生产晋级仍须通过整包业务准入，单项修复验收不能替代。预发验收不授权生产。保留手机控制器手动 promote、hangzhou-api-business-review、hangzhou-api-production 及 zenithjoy-dashboard-production 保护。禁止自行发布、触发外发或代签。

## 产品验收

按用户授权和 Brain 原单冻结的 `result.coding_pathway_selection.acceptance` 逐项验证。将受影响的业务行为、实际结果和证据绑定到当前候选的完整提交 SHA。

按改动范围执行[产品验收、真机取证与安全要求](.claude/CLAUDE.md#产品验收)。

## 技能维护源

技能正文与参考资料只在 `perfectuser21/zenithjoy-skills` 维护。本仓 `.skills-source.json` 固定版本；首次使用运行 `bash scripts/ensure-skills-source.sh`（还原并验证），原路径为生成文件。修改技能应改中心仓后更新本仓版本引用，禁止把正文重新提交到本仓。运行实现仍在本仓。
