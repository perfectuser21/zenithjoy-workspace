# PrepPRD：真实 Workspace 受管 CI 失败续跑试点

## 本次目标

验证受管 Worker 在可信 L3 源码检查失败后，能接续原任务、原分支和原 PR。

## 范围

- 在 `AGENTS.md` 记录续跑规则。
- 在 `apps/dashboard/src/stubs` 加入一次确定性 TypeScript 类型错误。
- 首次运行只登记红色候选，不合并。
- 恢复运行只删除试点错误文件，并在同一个 PR 完成正常门禁与独立签名。

## GP-Anchor 声明

`GP-Anchor: line00/f1_dev_loop keep-green`

## 判定点登记表

本任务无接缝判定点。

## 前置工作

- [x] 原 Task、分支、仓库和基准 SHA 已冻结。
- [x] L3 目标为 `Dashboard Lint, Typecheck and Build` 中的 `Typecheck Dashboard`。
- [x] 独立签名由现有 `workspace-poteto-qa-pilot.yml` 执行。

## 验收标准

- [ ] Workspace 开发入口记录可信 L3 源码检查失败后由受管流程接续原任务和原 PR。
- [ ] 首次候选的 `Typecheck Dashboard` 因指定试点文件稳定失败，且红色提交不合并。
- [ ] 恢复候选删除试点类型错误，并在同一 PR 通过正常 CI 与独立签名后合并。
