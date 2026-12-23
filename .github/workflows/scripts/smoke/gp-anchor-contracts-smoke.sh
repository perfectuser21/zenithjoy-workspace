#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
cd "$root"
test -s scripts/product-map/__tests__/product-map.test.js
node --test scripts/product-map/__tests__/product-map.test.js
