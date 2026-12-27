# ZenithJoy 工作区

## P-Stack 编程入口

编程只用 P-Stack。收到自然语言编程请求时，先运行 `bash scripts/ensure-coding-skills-source.sh`，从 `.claude/skills/.skills-source.json` 固定的发行加载团队 `/dev`（`.claude/skills/dev/SKILL.md`）。原负责人通过 `/dev` 读取固定版本的 Poteto Mode，直接按适用的 P-Stack 原版 PLAY 执行。

核对原任务执行权，使用绑定原任务的隔离工作树和 `cp-MMDDHHNN-任务名` 分支，任务名用小写英文、数字和连字符。原负责人按 Babysit 跟进 PR。

### Babysit 同批主干更新

同批原负责人约定唯一批名，在各自 Workspace PR 正文独占一行写 `PStack-Batch: <批名>`（小写字母或数字开头，只含小写字母、数字和连字符，最长 64 字符）。不按时间或分支推断批次。开发、首次推送、初验和问题修复并行，未声明的 PR 照常跟进。

当 Shipping 要求更新 main 时，原负责人在自己的工作树运行 `node scripts/ci/batch-refresh.mjs "$PR_NUMBER" "$EXPECTED_HEAD"`。传入远端候选完整 SHA。只读建议只对本次快照有效，不提供互斥锁或合并许可。

- `refresh` 仅由本单负责人按原剧本更新本分支。推送前用原远端 SHA 再查，确认仍为本单、同批、同一 main 且本地已包含该 main。任何变化都重新计算。推送后读回新 HEAD，重新跟进原生 CI 和独立验收。
- `wait` 继续 Babysit，每轮或 leader 合并、关闭、失败时重查。已包含 main 的候选从头提交时间起最多优先 60 分钟。其余初验成功且可推进的候选按头提交时间从早到晚、PR 号从小到大排序，从 main 提交时间起每 20 分钟轮换，避免无人跟进时卡住全批。
- `current` 已包含 main，`hold` 继续处理本单检查、冲突或评审，`unbatched` 按原流程。预期批次缺失、`recheck`、非零退出或状态不明时先核实并重查。禁止替其他单操作，保留 Babysit、Shipping 和全部保护。

## P-Stack 候选交付

对当前 PR 的完整提交 SHA 执行 P-Stack 原版独立验证，按 Shipping 核对目标分支基线、验证证据和仓库必需的 CI 检查。仅在原任务授权合并且分支保护要求满足后合并到 `main`，读回交付结果、结单并清理本任务分支。

### 原单部署验收

Workspace 在根目录使用下列入口调用本仓固定发行的 engine-ship 和 engine-pr-watchdog，替代直接调用两者的登记和终态命令。保留 /dev 的独立验收、保护检查、Babysit、Shipping 和交接读回。使用原单的 DEV_MODE_FILE（默认 .dev-mode.<分支>），不修改已冻结选择。

1. 涉及手机控制器、API、Dashboard 部署的任务，在首次冻结 acceptance 时独立列出「读回本次 main 合并版本的预发部署与真实业务验收」。不把这项预先绑定到 PR、Pilot、安装或人工 PASS。纯 CI、文档、测试不需要这项。
2. 用 `node scripts/pstack-delivery.mjs candidate "$PR_NUMBER" "$FACTS_FILE"` 登记原单。合并后执行 `git fetch origin main` 获取 main 合并对象，运行 `node scripts/pstack-delivery.mjs terminal "$PR_NUMBER" "${WATCHDOG_FACTS_FILE:--}" "$REFS"`。REFS 可为空，或指向仓外 JSON。缺证保留 MERGED_PENDING，补齐后沿原任务复查。旧单若缺必需冻结项，保留现场，不跳过检查。
3. 手机控制器默认从 `~/.config/zenithjoy/candidate-observations/<合并SHA>/candidate.json` 读取双机部署标识。跨机时在 REFS 文件提供该记录的 `release_ids` 和 `observation_ids`。在同一文件提供 `business_run_ids` 数组和 `business_acceptance_task_ids` 映射。API、Dashboard 在 api、dashboard 字段分别提供 Brain 预发验收 run_key。入口按实际合并差异读取同版本预发、目标观测和业务结果。用 `node scripts/pstack-delivery.mjs replay "$MERGE_SHA" "$REFS"` 只读回放，不写任务。
4. 预发验收不授权生产。保留手机控制器手动 promote、hangzhou-api-business-review、hangzhou-api-production 及 zenithjoy-dashboard-production 保护。禁止自行发布、触发外发或代签。

## 产品分类与验收

涉及 App、Line 或 Golden Path 分类时，查阅 `product-map/generated/product-map.md`。只在 `product-map/product-map.yaml` 修改分类，修改后运行 `npm run product-map:generate`。涉及分类或生成文件的改动用 `npm run product-map:check` 校验漂移。

按改动范围执行[产品验收、真机取证与安全要求](.claude/CLAUDE.md#产品验收)。

## 技能维护源

技能正文与参考资料只在 `perfectuser21/zenithjoy-skills` 维护。本仓 `.skills-source.json` 固定版本；首次使用运行 `bash scripts/ensure-skills-source.sh`（还原并验证），原路径为生成文件。修改技能应改中心仓后更新本仓版本引用，禁止把正文重新提交到本仓。运行实现仍在本仓。
