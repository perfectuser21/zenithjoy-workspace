#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
node scripts/ci/implementation-skill-source.mjs --install-regression-skills "$PWD"
source scripts/smoke/leadgen-split-smoke.sh
run_leadgen_regressions --workflow
