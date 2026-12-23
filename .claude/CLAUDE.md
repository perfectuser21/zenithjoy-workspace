# ZenithJoy 开发指南

## 编程入口

收到编程请求时，按 [AGENTS.md](../AGENTS.md) 的「P-Stack 编程入口」加载团队 `/dev` 和固定剧本。产品规则用于确定验收条件，PR 按同一文件的「P-Stack 候选交付」核验。

涉及产品分类时，查阅 `product-map/generated/product-map.md`。改动分类或生成文件时，按根目录的分类说明运行 `npm run product-map:check`。

## 产品验收

- 在实际使用环境验证受影响的用户路径。对应的 `golden-path-N-smoke.sh` 必须至少多过一关或保持全绿。记录实际测试的角色、设备、操作系统、界面和 smoke 通过的步骤。
- 真机 bug 修复 PR 必须回流 smoke。
- 代码须通过 ESLint 和 TypeScript 检查。测试覆盖率目标为 80%，关键业务逻辑为 100%。

测试顺序由所选 P-Stack 剧本决定。例如，采用测试驱动开发时，可以先写 smoke 测试，确认目标行为缺失时测试报红，再写实现让测试通过。

现行 CI 的 [GP-Anchor 校验脚本](../.github/workflows/scripts/lint-gp-anchor.sh) 用 `#stepN` 表示推进指定步骤，用 `keep-green` 表示保持全绿。

## RPA 与真机取证

排查 RPA 或真机问题时，先收集前台包名、agent 诊断行和截图。三项证据齐全前，禁止修改代码或调整设备设置。依据见 invariant `93ed0761` 和 CI 检查 `lint-rpa-failure-scene`。

## 安全

禁止在代码中硬编码敏感信息。使用环境变量管理配置。所有 API 端点必须有适当的认证和授权。
