# ZenithJoy 工作区

## P-Stack 编程入口

编程只用 P-Stack。收到自然语言编程请求时，先运行 `bash scripts/ensure-coding-skills-source.sh`，从 `.claude/skills/.skills-source.json` 固定的发行加载团队 `/dev`（`.claude/skills/dev/SKILL.md`）。原负责人通过 `/dev` 读取固定版本的 Poteto Mode，直接按适用的 P-Stack 原版 PLAY 执行。

核对原任务执行权，使用绑定原任务的隔离工作树和 `cp-MMDDHHNN-任务名` 分支，任务名用小写英文、数字和连字符。原负责人按 Babysit 跟进 PR。

## P-Stack 候选交付

对当前 PR 的完整提交 SHA 执行 P-Stack 原版独立验证。原负责人按 Shipping 核对目标分支基线和验证证据。原单要求完整交付时，独立验证和必需 CI 通过且满足分支保护要求后，直接合并到 `main`，读回交付结果、结单并清理本任务分支。原单仅要求交付 PR 时，保留开放的 PR 和分支，不合并、不发布。

### 原单部署验收

仅涉及手机控制器、API、Dashboard 部署的任务按以下步骤核对预发结果，使用原单的 DEV_MODE_FILE（默认 .dev-mode.<分支>）。其他任务直接按 `/dev` 交付。

1. 首次冻结 acceptance 时独立列出「读回本次 main 合并版本的预发部署与真实业务验收」。不把这项预先绑定到 PR、Pilot、安装或人工 PASS。
2. 用 `node scripts/pstack-delivery.mjs candidate "$PR_NUMBER" "$FACTS_FILE"` 登记原单。合并后执行 `git fetch origin main` 获取 main 合并对象，运行 `node scripts/pstack-delivery.mjs terminal "$PR_NUMBER" "${WATCHDOG_FACTS_FILE:--}" "$REFS"`。REFS 可为空，或指向仓外 JSON。缺证保留 MERGED_PENDING，补齐后沿原任务复查。旧单若缺必需冻结项，保留现场，不跳过检查。
3. 手机控制器默认从 `~/.config/zenithjoy/candidate-observations/<合并SHA>/candidate.json` 读取双机部署标识。跨机时在 REFS 文件提供该记录的 `release_ids` 和 `observation_ids`。终验自动从同一原单的直接子任务归集手机运行与独立验收。要只读核对同一批证据，在 REFS 提供 `origin_task_id` 并使用下方 `--local-phone`。已有 `business_run_ids` 数组和 `business_acceptance_task_ids` 映射时按原流程核对，不与自动归集混用。API、Dashboard 由 terminal 核对原单，回放可在 REFS 提供 origin_task_id。仅已有历史正式原件时提供 api、dashboard 的 run_key。见[预发验收读回](scripts/release-gate/staging-task.md)。入口按实际合并差异读取同版本预发、目标观测和业务结果。用 `node scripts/pstack-delivery.mjs replay "$MERGE_SHA" "$REFS"` 只读回放，不写任务。
4. 默认回放只读公开数据。手机回放遇到 HTTP 401 时，有本机部署读取权限的原负责人可用 `node scripts/pstack-delivery.mjs replay --local-phone "$MERGE_SHA" "$REFS"`（无 REFS 时省略最后一项）。只对手机使用本机 Brain 5221 的现有 GET 权限。双机部署符合只代表 `deployed`，仍需同版本真实业务 run ID 与对应的独立 Skill 验收任务。缺证时保留待验。
5. 预发验收不授权生产。保留手机控制器手动 promote、hangzhou-api-business-review、hangzhou-api-production 及 zenithjoy-dashboard-production 保护。禁止自行发布、触发外发或代签。

## 产品验收

按用户授权和 Brain 原单冻结的 `result.coding_pathway_selection.acceptance` 逐项验证。将受影响的业务行为、实际结果和证据绑定到当前候选的完整提交 SHA。

按改动范围执行[产品验收、真机取证与安全要求](.claude/CLAUDE.md#产品验收)。

## 技能维护源

技能正文与参考资料只在 `perfectuser21/zenithjoy-skills` 维护。本仓 `.skills-source.json` 固定版本；首次使用运行 `bash scripts/ensure-skills-source.sh`（还原并验证），原路径为生成文件。修改技能应改中心仓后更新本仓版本引用，禁止把正文重新提交到本仓。运行实现仍在本仓。
