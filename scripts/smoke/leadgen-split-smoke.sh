#!/usr/bin/env bash
# 两条正式登记各自运行整文件；保留本地完整入口和原始断言。
run_leadgen_regressions() {
  local suite="${1:---all}"
  if (( $# > 1 )) || [[ "$suite" != --all && "$suite" != --phone && "$suite" != --workflow ]]; then
    printf '%s\n' '未知的获客回归分组' >&2
    return 2
  fi
  if [[ "$suite" != --phone ]]; then
    node scripts/product-map/leadgen-methods.mjs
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
    services/phone-adb-controller/__tests__/card-bottom-reveal.test.mjs
    services/phone-adb-controller/__tests__/clipboard-nonce.test.mjs
    services/phone-adb-controller/__tests__/copied-share-link.test.mjs
    services/phone-adb-controller/__tests__/current-video-link-leave-scratch.test.mjs
    services/phone-adb-controller/__tests__/collection-panel-readback.test.mjs
    services/phone-adb-controller/__tests__/collection-phone-proof.test.mjs
    services/phone-adb-controller/__tests__/leadgen-adb-route.test.mjs
    services/phone-adb-controller/__tests__/open-video-playing-page.test.mjs
    services/phone-adb-controller/__tests__/peer-share-link.test.mjs
    services/phone-adb-controller/__tests__/private-message-delta.test.mjs
    services/phone-adb-controller/__tests__/queued-video.test.mjs
    services/phone-adb-controller/__tests__/video-link-network.test.mjs
    services/phone-adb-controller/__tests__/viewport-restore.test.mjs
  )
  local -a workflow_tests=(
    services/phone-adb-controller/__tests__/maintenance-task-purpose.test.mjs
    scripts/product-map/__tests__/leadgen-methods.test.js
    scripts/product-map/__tests__/leadgen-split-contracts.test.js
    scripts/product-map/__tests__/leadgen-workflow-skill.test.js
    services/phone-adb-controller/__tests__/activity-skill-agent.test.mjs
    services/phone-adb-controller/__tests__/activity-skill-broker.test.mjs
    services/phone-adb-controller/__tests__/activity-skill-handoff.test.mjs
    services/phone-adb-controller/__tests__/activity-skill-integration.test.mjs
    services/phone-adb-controller/__tests__/activity-skill-qualification.test.mjs
    services/phone-adb-controller/__tests__/activity-skill-source.test.mjs
    services/phone-adb-controller/__tests__/async-outreach-bridge.test.mjs
    services/phone-adb-controller/__tests__/commander-workflow-progress.test.mjs
    services/phone-adb-controller/__tests__/continuous-identity.test.mjs
    services/phone-adb-controller/__tests__/continuous-recording-boundary.test.mjs
    services/phone-adb-controller/__tests__/deploy-runtime-files.test.mjs
    services/phone-adb-controller/__tests__/deployment-preflight.test.mjs
    services/phone-adb-controller/__tests__/deployment-publish-release.test.mjs
    services/phone-adb-controller/__tests__/deployment-fixed-source.test.mjs
    services/phone-adb-controller/__tests__/deployment-prepare.test.mjs
    services/phone-adb-controller/__tests__/deployment-release-evidence.test.mjs
    services/phone-adb-controller/__tests__/deployment-unified.test.mjs
    services/phone-adb-controller/__tests__/deregistered-comment.test.mjs
    services/phone-adb-controller/__tests__/discovery-filter-admission.test.mjs
    services/phone-adb-controller/__tests__/discovery-receipt-recovery.test.mjs
    services/phone-adb-controller/__tests__/douyin-inbox-review.test.mjs
    services/phone-adb-controller/__tests__/drift-check.test.mjs
    services/phone-adb-controller/__tests__/empty-collection.test.mjs
    services/phone-adb-controller/__tests__/collection-template-policy.test.mjs
    services/phone-adb-controller/__tests__/central-device-lease.test.mjs
    services/phone-adb-controller/__tests__/collection-leaf-scope.test.mjs
    services/phone-adb-controller/__tests__/collection-scope-input.test.mjs
    services/phone-adb-controller/__tests__/leadgen-client.test.mjs
    services/phone-adb-controller/__tests__/commander-returned-readback.test.mjs
    services/phone-adb-controller/__tests__/leadgen-discovery.test.mjs
    services/phone-adb-controller/__tests__/leadgen-queue.test.mjs
    services/phone-adb-controller/__tests__/leadgen-103-double-policy.test.mjs
    services/phone-adb-controller/__tests__/leadgen-103-policy.test.mjs
    services/phone-adb-controller/__tests__/leadgen-sampled-admission.test.mjs
    services/phone-adb-controller/__tests__/leadgen-rpc.test.mjs
    services/phone-adb-controller/__tests__/leadgen-skill-source-contract.test.mjs
    services/phone-adb-controller/__tests__/leadgen-workflow.test.mjs
    services/phone-adb-controller/__tests__/outreach-queue-boundary.test.mjs
    services/phone-adb-controller/__tests__/outreach-walking-skeleton.test.mjs
    services/phone-adb-controller/__tests__/queued-video-budget-progress.test.mjs
    services/phone-adb-controller/__tests__/recipient-evidence.test.mjs
    services/phone-adb-controller/__tests__/producer-descriptor-intake.test.mjs
    services/phone-adb-controller/__tests__/producer-pending-handoff.test.mjs
    services/phone-adb-controller/__tests__/producer-pending-claim-pg.test.mjs
    services/phone-adb-controller/__tests__/qualification-quarantine-recovery-102n.test.mjs
    services/phone-adb-controller/__tests__/runtime-definition.test.mjs
    services/phone-adb-controller/__tests__/runtime-host.test.mjs
    services/phone-adb-controller/__tests__/runtime-receipts.test.mjs
    services/phone-adb-controller/__tests__/split-smoke-budget-wiring.test.mjs
    services/phone-adb-controller/__tests__/split-workflows.test.mjs
    services/phone-adb-controller/__tests__/step-dod-judge.test.mjs
    services/phone-adb-controller/__tests__/streaming-discovery.test.mjs
    services/phone-adb-controller/__tests__/video-card-optional-fields.test.mjs
    services/phone-adb-controller/__tests__/wf-run-retired.test.mjs
    services/phone-adb-controller/__tests__/workflow-result-span.test.mjs
    services/phone-adb-controller/__tests__/workflow-result.test.mjs
  )
  local -a tests
  case "$suite" in
    --phone) tests=("${phone_tests[@]}") ;;
    --workflow) tests=("${workflow_tests[@]}") ;;
    --all) tests=("${phone_tests[@]}" "${workflow_tests[@]}") ;;
  esac
  node --test --test-concurrency=4 "${tests[@]}"
  if [[ "$suite" == --phone ]]; then
    return 0
  fi
  # 正式Pilot不继承HOME；同两条用例仍在无HOME环境独立核验。
  env -u HOME node --test --test-name-pattern='init: 额外导出|init\(preflight\) 就上报一条 span' \
   services/phone-adb-controller/__tests__/workflow-result.test.mjs \
   services/phone-adb-controller/__tests__/workflow-result-span.test.mjs
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  set -euo pipefail
  cd "$(dirname "$0")/../.."
  # 正式 Pilot 只提供固定中央对象缓存；经原入口还原测试所需文档。
  node scripts/ci/implementation-skill-source.mjs --install-regression-skills "$PWD"
  run_leadgen_regressions "$@"
fi
