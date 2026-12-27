# GitHub 原单检查

Workspace 的 main 要求 `P-Stack original task` 成功。新建、重开或更新 PR 启动 L1 Process Gate 后，GitHub 仅从 main 加载核验脚本。检查结果写到 PR 的当前提交。

原负责人按团队 `/dev` 在 Brain 原单登记当前候选及独立验收报告。报告写明当前主干和候选的完整提交号，并绑定到实际验证的验收项。合并后才能验证的部署和业务结果留在原单待验。

核验等待期间不需要重复推送。原单登记晚于等待窗口，或 Brain 恢复可用后，原负责人可在 main 上对同一 PR 重新核验。

```sh
gh workflow run pstack-original-task.yml --repo perfectuser21/zenithjoy-workspace --ref main -f pr="$PR_NUMBER"
```

若主干已前移，先同步主干并重新独立验收。核对成功只满足本项必需检查，仍需遵守原单合并授权和仓库其他保护。
