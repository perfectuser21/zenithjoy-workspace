# 并发主线合并后的共享Source续版

PR2211的9304正式三scope回归成功后，PR2210以022合入新主线，五共享合同版本与9304相等。022正式authoring被AUTHORING_SOURCE_VERSION_BUMP_REQUIRED拒绝；旧9304自动部署在新main预检失败，未发起安装。

PR 分支用 `node scripts/ci/authoring-source-version.mjs --base origin/main` 对照当前主线。只有合同正文实质变化时才要求升版，缺少升版时可追加 `--fix`。正式发布仍须按当前 main 提交核验来源、冻结并读回登记结果。同版重新冻结若被登记端拒绝，应停止发布并核对登记协议，禁止复用旧主线回执。
