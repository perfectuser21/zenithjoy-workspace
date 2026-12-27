#!/usr/bin/env bash
# leadgen-field-cleanup-smoke.sh —— 抖音获客线索表字段收敛 + 自有账号/视频去重 + 成功触达 冒烟
#
# 覆盖：
#   1. phone-adb-controller 纯函数库单测（own-accounts-lib/lead-fields-lib/next-outreach-lib，
#      node --test 真实断言，非 mock 空转）
#   2. Path 2 触达状态 → 成功触达 映射单测（vitest，limited/failed 禁止假"是"）
#   3. 回归闸：金诺线索表写入路径不得再出现已删除的「抖音昵称/主页链接」「命中关键词」字段写入
#      （防字段收敛被后续改动悄悄打回；评论池表自己的「命中关键词」字段不受影响，本闸只认
#      冒号写入形态，不会误伤 sort-comments.js 里读评论池的 fields["命中关键词"]）
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../../../.." && pwd)"

# 这批单测里有一条要直接跑 douyin-phone-adb（zsh 脚本）——取完作品链接后的详情页
# 恢复守卫，见 __tests__/video-link-restore.test.mjs。它刻意设计成「缺 zsh 就报红、
# 绝不 skip」（在 CI 里永远跳过的守卫等于没有守卫），所以这里得先把 zsh 装上。
# 装在脚本里而不是逐个 workflow 里：这套单测被多个闸引用，逐个补必漏一个。
if ! command -v zsh >/dev/null 2>&1; then
  echo "  zsh 缺失，安装中（video-link-restore 守卫需要它直接跑 douyin-phone-adb）"
  sudo apt-get update -qq && sudo apt-get install -y -qq zsh
fi
# account-current-nickname 守卫要真跑抖音号/昵称提取（/usr/bin/xmllint），同理缺就装，不 skip。
if [[ ! -x /usr/bin/xmllint ]]; then
  echo "  xmllint 缺失，安装中（account-current-nickname 守卫需要它）"
  sudo apt-get update -qq && sudo apt-get install -y -qq libxml2-utils
fi

echo "[1/3] phone-adb-controller 纯函数库单测（own-accounts-lib/lead-fields-lib/next-outreach-lib）"
# 这里仅验证本字段合同及其原生账号/链接恢复前置。完整控制器通配套仍由
# ci-l3-code.yml 的 always Phone and Workflow Tests 执行，并由 L3 必需门禁收口；
# 不在每个业务smoke里重复全套。接线与失败传播由同名编排测试钉住。
node --test \
  "$ROOT/services/phone-adb-controller/__tests__/own-accounts-lib.test.mjs" \
  "$ROOT/services/phone-adb-controller/__tests__/lead-fields-lib.test.mjs" \
  "$ROOT/services/phone-adb-controller/__tests__/next-outreach-lib.test.mjs" \
  "$ROOT/services/phone-adb-controller/__tests__/account-current-nickname.test.mjs" \
  "$ROOT/services/phone-adb-controller/__tests__/video-link-restore.test.mjs"

echo "[2/3] Path2 触达状态→成功触达 映射单测"
( cd "$ROOT/apps/api" && npx vitest run tests/p2-sprint-b1-ws4/lead-writer.test.ts src/services/lead-writer.test.ts )

echo "[3/3] 回归闸：线索表写入路径不得残留已删除字段写入"
if grep -n '"抖音昵称/主页链接":\|"命中关键词":' \
    "$ROOT"/services/phone-adb-controller/push-leads.js \
    "$ROOT"/services/phone-adb-controller/sort-comments.js \
    "$ROOT"/services/phone-adb-controller/next-outreach.js \
    "$ROOT"/services/phone-adb-controller/next-outreach-lib.js \
    "$ROOT"/services/phone-adb-controller/update-profile-links.js; then
  echo "::error::线索表写入路径残留已删除字段写入(抖音昵称/主页链接 或 命中关键词)"
  exit 1
fi

echo "PASS leadgen-field-cleanup-smoke"
