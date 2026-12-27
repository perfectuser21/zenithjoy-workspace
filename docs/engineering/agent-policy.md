# Agent 开发与验收

所有 Agent 按 [仓库编程入口](../../AGENTS.md#p-stack-编程入口) 使用团队 `/dev`。接续任务时，先核对用户授权、原单执行权和冻结的验收项。

## 核对业务行为

对照基线和当前候选，逐项运行受影响的业务入口。记录实际命令、结果和完整提交 SHA。涉及真机时，遵守[产品验收与取证要求](../../.claude/CLAUDE.md#产品验收)。

## 复现 Core Regression

在仓库根目录按 CI 使用锁定依赖，分别运行 PR 和主干回归。

```bash
npm ci --ignore-scripts --workspaces=false
bash scripts/ci/run-core-regression.sh --tier pr
bash scripts/ci/run-core-regression.sh --tier release
```

使用 `--contract` 指定自定义清单时，将旧清单的用例移到顶层 `regressions` 数组。每项保留唯一的 `id`、触发阶段 `trigger` 和命令 `test_command`。缺少该数组时，入口会报错退出。

两档都要验证发布准入和上架流程恢复。没有选中用例或任一命令失败时，检查失败。离线回归只能证明本地业务行为。部署与真实业务验收按[原单部署验收](../../AGENTS.md#原单部署验收)单独读回。
