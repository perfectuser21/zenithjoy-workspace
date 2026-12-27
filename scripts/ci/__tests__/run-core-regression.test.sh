#!/usr/bin/env bash
set -uo pipefail

RUNNER="$(cd "$(dirname "$0")/.." && pwd)/run-core-regression.sh"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

fail=0
check() {
  if [ "$2" = "$3" ]; then
    echo "  ok: $1"
  else
    echo "  FAIL: $1 (want=$2 got=$3)"
    fail=1
  fi
}

cat > "$TMP/case1.yaml" <<'YAML'
regressions: []
YAML
bash "$RUNNER" --tier pr --contract "$TMP/case1.yaml" >/dev/null 2>&1
check "case1-空契约守卫" 1 "$?"

cat > "$TMP/case2.yaml" <<'YAML'
regressions:
  - id: FIXTURE-FALSE
    trigger: [PR, Release]
    test_command: "false"
YAML
bash "$RUNNER" --tier pr --contract "$TMP/case2.yaml" >/dev/null 2>&1
check "case2-条目失败" 1 "$?"

cat > "$TMP/case3.yaml" <<'YAML'
regressions:
  - id: FIXTURE-TRUE
    trigger: [PR, Release]
    test_command: "true"
YAML
bash "$RUNNER" --tier pr --contract "$TMP/case3.yaml" >/dev/null 2>&1
check "case3-条目通过" 0 "$?"

cat > "$TMP/case4.yaml" <<'YAML'
regressions:
  - id: FIXTURE-RELEASE-ONLY
    trigger: [Release]
    test_command: "true"
YAML
bash "$RUNNER" --tier pr --contract "$TMP/case4.yaml" >/dev/null 2>&1
check "case4-tier不匹配选出0条" 1 "$?"

if [ $fail -eq 0 ]; then
  echo "ALL PASS"
else
  echo "SOME FAILED"
  exit 1
fi
