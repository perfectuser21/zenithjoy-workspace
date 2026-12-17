#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../../../.."
node --test apps/ding-workbench/server.test.mjs
node --check apps/ding-workbench/app.js
test -s apps/ding-workbench/style.css
test -s apps/ding-workbench/index.html
