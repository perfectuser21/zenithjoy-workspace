#!/usr/bin/env bash
# line02/keyword_acquisition 只校验分发输入，不派单。
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
if [[ "$(git rev-parse --is-shallow-repository)" == true ]]; then
  revision=$(node -p "require('./product-map/contracts/variants/douyin_lead_outreach.readonly.json').revision")
  [[ "$revision" =~ ^[0-9a-f]{40}$ ]]
  if ! git cat-file -e "$revision^{commit}" 2>/dev/null; then
    git fetch --quiet --no-tags --no-write-fetch-head --depth=1 origin "$revision"
  fi
fi
node --test --test-name-pattern='保留指定单' scripts/product-map/__tests__/leadgen-contract-completeness.test.js
