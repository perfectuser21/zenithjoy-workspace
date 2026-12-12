#!/usr/bin/env bash
# 实际通用父进程入口 + 受控 Codex 子进程夹具；不代表真机、生产或权限验收。
set -euo pipefail
TASK_REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
cd "$TASK_REPO_ROOT"
BRAIN_TOOLING_DIR="${BRAIN_TOOLING_DIR:-$TASK_REPO_ROOT/.ci-generic-brain}"
EXPECTED_BRAIN_REVISION=324480f3d0c714d73a3231e46854d68785772a7b
[[ "$(git -C "$BRAIN_TOOLING_DIR" rev-parse HEAD)" == "$EXPECTED_BRAIN_REVISION" ]] || {
  printf '%s\n' '通用 Brain 测试源码版本不符' >&2; exit 1;
}
BRAIN_SMOKE_NODE="${BRAIN_SMOKE_NODE:-$(command -v node)}"
PATH="$(dirname "$BRAIN_SMOKE_NODE"):$PATH"
hash -r
[[ "$(command -v node)" == "$BRAIN_SMOKE_NODE" && "$(node -p 'process.versions.node.split(".")[0]')" == 22 ]] || {
  printf '%s\n' '通用 Brain 测试要求 Node 22' >&2; exit 1;
}
node --test --test-concurrency=1 "$BRAIN_TOOLING_DIR/packages/brain/scripts/commander-workflow/__tests__/codex-workflow-parent.node.mjs"
printf '%s\n' 'generic-worker-smoke: PASS（受控 Codex 夹具；非端到端）'
