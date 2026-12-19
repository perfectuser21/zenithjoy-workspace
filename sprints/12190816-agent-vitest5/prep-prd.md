# Agent 测试框架升级

任务 4cd5e761-1861-49cf-9872-d1d6d5fca40e 汇合 #1798 与 #2073。两份依赖提案都针对 services/agent 的独立 npm 项目。主线已有更高的 ws 安全版本，更新以主线为准。

GP-Anchor: none(infra)

## 范围

合并到 Vitest ^5.0.3 和相应的独立锁。Linux 与 Windows 两个运行 Vitest 的任务需要支持该版本的 Node。保留现有 CI 命令、安全检查、打包目标和生产依赖。

## 验收

- 干净安装后核实 Vitest、mocker 版本和 tinypool 移除。
- 对比主线与候选的实际用例清单、断言和结果。检查 TypeScript、Agent 编译以及四个 Line 模块构建产物。
- 保留原仓库的 CI 和独立验收，本地测试不替代 Windows 实机或生产验收。

## 验证边界

Vitest 5.0.3 要求 Node ^22.12.0、^24.0.0 或 >=26.0.0。Linux Agent 测试和 Windows handler/session 合同固定使用 Node 22.22.2。安装包工作流仍用 Node 20，生产依赖和发布目标不变。

对照时以同一主线的干净安装为准，按文件、用例名称及重复次数比较。只归一化 preflight-cli 测试参数在两版报告中的引号差异。四条模块构建逐包对比解包后的文件名和内容，避免打包时间戳干扰。

Windows 合同只验证源码行为。候选安装检查与预装按原流程执行，生产晋级不在本次授权范围内。

Agent 默认 CommonJS 配置下运行全量 `tsc --noEmit`，基线和候选均有三条既有 TS1343，来自测试文件中的 `import.meta`。对照时保留原诊断，同时按现有 Vitest 合同运行 `tsc --noEmit --module esnext --moduleResolution bundler`。生产源码按 `npm run build` 编译，再对 line01、line02、line04 和 line05 分别执行 `bash scripts/build-line-module.sh <模块名>`。
