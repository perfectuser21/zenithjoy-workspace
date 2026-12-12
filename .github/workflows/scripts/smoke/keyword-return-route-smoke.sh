#!/usr/bin/env bash
# 旧关键词搜索/返回宏已退役；只验证旧入口不可复活和通用读树不导航。
# 此测试不代表 Agent 搜索、返回或业务结果已验收。
set -euo pipefail
cd "$(dirname "$0")/../../../.."
zsh -n services/phone-adb-controller/douyin-phone-adb
node --test services/phone-adb-controller/__tests__/retired-leadgen-scripts.test.mjs
node --test services/phone-adb-controller/__tests__/single-tree-no-navigation.test.mjs
