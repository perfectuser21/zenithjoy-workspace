#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
WORKFLOW="$ROOT/.github/workflows/e2e-orphan-consolidation.yml"

grep -Fq 'run-name: ${{ inputs.attempt_marker || github.workflow }}' "$WORKFLOW"
grep -Fq 'attempt_marker:' "$WORKFLOW"
grep -Fq "description: '调用方生成的唯一证据标记'" "$WORKFLOW"

echo "PASS: Browser cancel evidence dispatch has nonce correlation"

for attempt in 1 2; do
  grep -F 'playwright test e2e/acquisition-cancel.spec.ts' "$WORKFLOW" |
    grep -F -- "--output=test-results/acquisition-cancel-repeat-$attempt" >/dev/null
done
grep -Fq 'linux-cancel-evidence-' "$WORKFLOW"
grep -Fq 'evidence/linux/run.json' "$WORKFLOW"
grep -Fq 'if-no-files-found: error' "$WORKFLOW"

smoke="$ROOT/.github/workflows/scripts/smoke/line02-android-cancel-realmachine-smoke.sh"
grep -Fq 'exec-out uiautomator dump /dev/tty' "$smoke"
if grep -Fq '"$ADB" pull' "$smoke"; then exit 1; fi
heartbeat="$ROOT/services/agent-android/app/src/main/kotlin/com/zenithjoy/agent/HttpHeartbeatLoop.kt"
grep -Fq 'private val intervalMs: Long = 20_000L' "$heartbeat"
if grep -Fq 'private val intervalMs: Long = 30_000L' "$heartbeat"; then exit 1; fi
