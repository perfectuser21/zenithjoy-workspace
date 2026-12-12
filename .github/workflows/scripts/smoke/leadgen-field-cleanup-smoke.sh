#!/usr/bin/env bash
# leadgen-field-cleanup-smoke.sh —— 抖音获客线索表字段收敛 + 自有账号/视频去重 + 成功触达 冒烟
#
# 覆盖：
#   1. phone-adb-controller 纯函数库单测（own-accounts-lib / native-business-dispatch / outbox-delivery，
#      node --test 真实断言，非 mock 空转）
#   2. Path 2 触达状态 → 成功触达 映射单测（vitest，limited/failed 禁止假"是"）
#   3. 回归闸：金诺线索表写入路径不得再出现已删除的「抖音昵称/主页链接」「命中关键词」字段写入
#      （防字段收敛被后续改动悄悄打回；评论池表自己的「命中关键词」字段不受影响，本闸只认
#      冒号写入形态，不会误伤 sort-comments.js 里读评论池的 fields["命中关键词"]）
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../../../.." && pwd)"

echo "[1/3] phone-adb-controller 纯函数库单测（own-accounts-lib / native-business-dispatch / outbox-delivery）"
# 这里仅验证本字段合同、读树原语及旧执行层退役。完整控制器通配套仍由
# ci-l3-code.yml 的 always OpenClaw Scripts Test 执行，并由 L3 必需门禁收口；
# 不在每个业务smoke里重复全套。接线与失败传播由同名编排测试钉住。
node --test \
  "$ROOT/services/phone-adb-controller/__tests__/own-accounts-lib.test.mjs" \
  "$ROOT/services/phone-adb-controller/__tests__/native-business-dispatch.test.mjs" \
  "$ROOT/services/phone-adb-controller/__tests__/outbox-delivery.test.mjs" \
  "$ROOT/services/phone-adb-controller/__tests__/single-tree-no-navigation.test.mjs" \
  "$ROOT/services/phone-adb-controller/__tests__/retired-leadgen-scripts.test.mjs"

echo "[2/3] Path2 触达状态→成功触达 映射单测"
( cd "$ROOT/apps/api" && npx vitest run tests/p2-sprint-b1-ws4/lead-writer.test.ts src/services/lead-writer.test.ts )

echo "[3/3] 回归闸：现存线索字段路径不得残留已删除字段写入"
# 旧写入脚本已退役；仍保留对现存调用者的检查，缺文件或 grep 错误须报错。
FIELD_PATHS=(
  "$ROOT/apps/api/src/services/lead-writer.ts"
)
for file in "${FIELD_PATHS[@]}"; do
  [[ -f "$file" ]] || { echo "::error::缺少字段检查路径: $file"; exit 1; }
done
rc=0
grep -n '"抖音昵称/主页链接":\|"命中关键词":' "${FIELD_PATHS[@]}" || rc=$?
if (( rc == 0 )); then
  echo "::error::线索表写入路径残留已删除字段写入(抖音昵称/主页链接 或 命中关键词)"
  exit 1
elif (( rc != 1 )); then
  echo "::error::字段检查执行失败: $rc"
  exit "$rc"
fi

echo "PASS leadgen-field-cleanup-smoke"
