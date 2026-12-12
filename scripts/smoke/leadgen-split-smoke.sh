#!/usr/bin/env bash
# 两条正式登记各自运行整文件；保留本地完整入口和原始断言。
run_leadgen_regressions() {
  local suite="${1:---all}"
  if (( $# > 1 )) || [[ "$suite" != --all && "$suite" != --phone && "$suite" != --workflow ]]; then
    printf '%s\n' '未知的获客回归分组' >&2
    return 2
  fi
  if [[ "$suite" != --phone ]]; then
    node scripts/product-map/leadgen-methods.mjs || return $?
  fi
  local -a phone_tests=(
    services/phone-adb-controller/__tests__/adb-existing-route.test.mjs
    services/phone-adb-controller/__tests__/managed-adb-policy.test.mjs
    services/phone-adb-controller/__tests__/managed-adb-client.test.mjs
    services/phone-adb-controller/__tests__/adb-host-service.test.mjs
    services/phone-adb-controller/__tests__/adb-host-maintenance.test.mjs
    services/phone-adb-controller/__tests__/adb-mmv-policy-install.test.mjs
    services/phone-adb-controller/__tests__/adb-host-terminal.test.mjs
    services/phone-adb-controller/__tests__/managed-adb-deployment.test.mjs
    services/phone-adb-controller/__tests__/central-device-lease.test.mjs
    services/phone-adb-controller/__tests__/phone-lock-uuid.test.mjs
    services/phone-adb-controller/__tests__/phone-lock-task-transfer.test.mjs
    services/phone-adb-controller/__tests__/no-prewritten-leadgen-phone-actions.test.mjs
    services/phone-adb-controller/__tests__/native-asr.test.mjs
  )
  local -a workflow_tests=(
    scripts/product-map/__tests__/leadgen-methods.test.js
    scripts/product-map/__tests__/leadgen-split-contracts.test.js
    scripts/product-map/__tests__/leadgen-workflow-skill.test.js
    scripts/product-map/__tests__/foundation-artifacts.test.js
    services/phone-adb-controller/__tests__/maintenance-task-purpose.test.mjs
    services/phone-adb-controller/__tests__/deployment-preflight.test.mjs
    services/phone-adb-controller/__tests__/deployment-publish-release.test.mjs
    services/phone-adb-controller/__tests__/deployment-fixed-source.test.mjs
    services/phone-adb-controller/__tests__/deployment-prepare.test.mjs
    services/phone-adb-controller/__tests__/deployment-release-evidence.test.mjs
    services/phone-adb-controller/__tests__/deployment-unified.test.mjs
    services/phone-adb-controller/__tests__/native-business-router.test.mjs
    services/phone-adb-controller/__tests__/native-business-dispatch.test.mjs
    services/phone-adb-controller/__tests__/native-business-no-legacy.test.mjs
    services/phone-adb-controller/__tests__/managed-pg-loader.test.mjs
    services/phone-adb-controller/__tests__/outbox-delivery.test.mjs
    services/phone-adb-controller/__tests__/native-operation-receipt.test.mjs
    services/phone-adb-controller/__tests__/preflight-recorder.test.mjs
    services/phone-adb-controller/__tests__/legacy-release-guard.test.mjs
    services/phone-adb-controller/__tests__/deployment-current-skill-source.test.mjs
    services/phone-adb-controller/__tests__/leadgen-skill-source-contract.test.mjs
    services/phone-adb-controller/__tests__/drift-check.test.mjs
    services/phone-adb-controller/__tests__/wf-run-retired.test.mjs
    services/phone-adb-controller/__tests__/split-smoke-budget-wiring.test.mjs
  )
  local -a tests
  case "$suite" in
    --phone) tests=("${phone_tests[@]}") ;;
    --workflow) tests=("${workflow_tests[@]}") ;;
    --all) tests=("${phone_tests[@]}" "${workflow_tests[@]}") ;;
  esac
  node --test --test-concurrency=4 "${tests[@]}" || return $?
  if [[ "$suite" == --phone ]]; then
    return 0
  fi
  # 正式 Pilot 不继承 HOME；额外核验通用授权不依赖默认目录。
  env -u HOME node --test --test-name-pattern='Brain 读取拒绝' \
   services/phone-adb-controller/__tests__/native-business-router.test.mjs

}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  set -euo pipefail
  cd "$(dirname "$0")/../.."
  # 正式 Pilot 只提供固定中央对象缓存；经原入口还原测试所需文档。
  node scripts/ci/implementation-skill-source.mjs --install-regression-skills "$PWD"
  run_leadgen_regressions "$@"
fi
