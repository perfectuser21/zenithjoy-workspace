# Agent 测试框架升级

任务 4cd5e761-1861-49cf-9872-d1d6d5fca40e 汇合 #1798 与 #2073。两份依赖提案都针对 services/agent 的独立 npm 项目。主线已有更高的 ws 安全版本，更新以主线为准。

GP-Anchor: none(infra)

## 范围

合并到 Vitest ^5.0.3 和相应的独立锁。Linux 与 Windows 两个运行 Vitest 的任务需要支持该版本的 Node。保留现有 CI 命令、安全检查、打包目标和生产依赖。

## 验收

- 干净安装后核实 Vitest、mocker 版本和 tinypool 移除。
- 对比主线与候选的实际用例清单、断言和结果。检查 TypeScript、Agent 编译以及四个 Line 模块构建产物。
- 保留原仓库的 CI 和独立验收，本地测试不替代 Windows 实机或生产验收。
