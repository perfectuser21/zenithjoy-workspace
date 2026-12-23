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

最后更新: 2026-12-16

## 技能维护源

技能正文与参考资料只在 `perfectuser21/zenithjoy-skills` 维护。本仓 `.skills-source.json` 固定版本；首次使用运行 `bash scripts/ensure-skills-source.sh`（还原并验证），原路径为生成文件。修改技能应改中心仓后更新本仓版本引用，禁止把正文重新提交到本仓。运行实现仍在本仓。

## P-Stack 编程入口

收到自然语言编程请求时，先运行 `bash scripts/ensure-coding-skills-source.sh`，从 `.claude/skills/.skills-source.json` 固定的发行加载团队 `/dev`（`.claude/skills/dev/SKILL.md`）。按入口读取 Poteto Mode 和适用的 PLAY。先核实用户意图、现状和验收条件，再按原稿执行。范围与授权已明确时，写完 PrepPRD 直接继续。

使用绑定原任务的隔离工作树和 `cp-MMDDHHNN-任务名` 分支，任务名用小写英文、数字和连字符。原负责人按 Babysit 跟进 PR。

## P-Stack 候选交付

对当前 PR 的完整提交 SHA 执行 P-Stack 原版独立验证，按 Shipping 核对目标分支基线、验证证据和仓库必需的 CI 检查。仅在原任务授权合并且分支保护要求满足后合并到 `main`，读回交付结果、结单并清理本任务分支。
