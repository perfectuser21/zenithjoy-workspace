# 快手 Windows 网页发布检查退役证据

[退役登记](../../docs/ci/test-retirements.json)和[测试登记](../../test-registry.yaml)中的 `line01-kuaishou-three-mode-ws3` 对应同一项检查。

- [原测试](https://github.com/perfectuser21/zenithjoy-workspace/blob/9784012af142f8095dc11cf162bf3f60576f1706/sprints/zj-kuaishou-three-mode/tests/ws3/kuaishou-gha-workflow.test.ts)读取工作流文本，检查 Windows 运行器、Cookie 引用、图文和视频试跑步骤及截图上传。
- [退役提交](https://github.com/perfectuser21/zenithjoy-workspace/commit/23d6b01c115a9222afe095fe9212463dd6d6817b)删除了 `.github/workflows/kuaishou-e2e.yml`。这项检查没有执行 Android 发布，不能作为真机验收证据。
