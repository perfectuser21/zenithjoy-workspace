# AGENTS.md — ZenithJoy Provider Bootstrap

## 产品分类 SSOT

**所有 App / Line / Golden Path 的分类事实存放在 `product-map/product-map.yaml`，不在本文件中。**

查阅当前分类：
```
product-map/generated/product-map.md
```

校验分类是否漂移（每次启动前执行）：
```bash
npm run product-map:check
```

如需更新分类，修改 `product-map/product-map.yaml` 后运行 `npm run product-map:generate`。

---

## 系统概述

ZenithJoy 是一个综合性的业务管理和自动化平台。技术栈详见各子目录 README 和 `DEFINITION.md`。

## Agent 工作原则

1. **分类事实不手写**：任何需要引用产品 App/Line/Golden Path 的地方，从 `product-map/generated/product-map.md` 读取，不复制词汇到本文件。
2. **E2E-First**：每个功能先写 smoke test，再写实现。
3. **Walking Skeleton 优先**：所有开发对照 Path 作战图推进。

## 关键文件路径

| 文件 | 用途 |
|------|------|
| `product-map/product-map.yaml` | 产品分类唯一手写源 |
| `product-map/generated/product-map.md` | 机器生成的分类投影（可读） |
| `product-map/generated/product-map.json` | 机器生成的分类投影（程序消费） |
| `.github/workflows/ci-l2-consistency.yml` | L2 一致性门禁（含 product-map-contract Job） |
| `test-registry.yaml` | 测试注册表 |

## CI 门禁

本仓库的 CI 分 4 层（L1-L4）。分类合同检查在 **L2 product-map-contract** Job 中运行。

---

最后更新: 2026-07-28

## 技能维护源

技能正文与参考资料只在 `perfectuser21/zenithjoy-skills` 维护。本仓 `.skills-source.json` 固定版本；首次使用运行 `bash scripts/ensure-skills-source.sh`（还原并验证），原路径为生成文件。修改技能应改中心仓后更新本仓版本引用，禁止把正文重新提交到本仓。运行实现仍在本仓。 开发任务启动时先运行 `bash scripts/ensure-coding-skills-source.sh`，用固定的中央快照加载开发、候选交付和 PR 跟进入口。

## P-Stack 候选交付

已登记的候选在 `L3 Code Gate` 通过后，由[签名验收](.github/workflows/workspace-poteto-qa-pilot.yml)核对当前 PR 的基线和提交，再启动独立验收。确认当前 PR 的完整提交 SHA 的 `poteto/independent-e2e-v1` 通过，并在 Brain 原任务读取同一候选的独立签名回执。合并和分支收尾沿用现有门禁及中央 PR 跟进流程。当候选回执晚于 L3 通过写入时，中央交付会再次触发验签，沿用同一 PR 和当前提交。受管 Worker 已退出且可信 L3 源码检查失败时，[失败续跑](.github/workflows/workspace-poteto-ci-recovery-pilot.yml)接续原任务和原 PR。
