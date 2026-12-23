# ZenithJoy 工作区

## P-Stack 编程入口

编程只用 P-Stack。收到自然语言编程请求时，先运行 `bash scripts/ensure-coding-skills-source.sh`，从 `.claude/skills/.skills-source.json` 固定的发行加载团队 `/dev`（`.claude/skills/dev/SKILL.md`）。原负责人通过 `/dev` 读取固定版本的 Poteto Mode，直接按适用的 P-Stack 原版 PLAY 执行。

核对原任务执行权，使用绑定原任务的隔离工作树和 `cp-MMDDHHNN-任务名` 分支，任务名用小写英文、数字和连字符。原负责人按 Babysit 跟进 PR。

## P-Stack 候选交付

对当前 PR 的完整提交 SHA 执行 P-Stack 原版独立验证，按 Shipping 核对目标分支基线、验证证据和仓库必需的 CI 检查。仅在原任务授权合并且分支保护要求满足后合并到 `main`，读回交付结果、结单并清理本任务分支。

## 产品分类与验收

涉及 App、Line 或 Golden Path 分类时，查阅 `product-map/generated/product-map.md`。只在 `product-map/product-map.yaml` 修改分类，修改后运行 `npm run product-map:generate`。涉及分类或生成文件的改动用 `npm run product-map:check` 校验漂移。

按改动范围执行[产品验收、真机取证与安全要求](.claude/CLAUDE.md#产品验收)。

## 技能维护源

技能正文与参考资料只在 `perfectuser21/zenithjoy-skills` 维护。本仓 `.skills-source.json` 固定版本；首次使用运行 `bash scripts/ensure-skills-source.sh`（还原并验证），原路径为生成文件。修改技能应改中心仓后更新本仓版本引用，禁止把正文重新提交到本仓。运行实现仍在本仓。
