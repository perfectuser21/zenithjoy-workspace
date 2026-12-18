#!/usr/bin/env bash
# line02/keyword_acquisition 只校验分发输入，不派单。
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
node --test --test-name-pattern='保留指定单' scripts/product-map/__tests__/leadgen-contract-completeness.test.js
