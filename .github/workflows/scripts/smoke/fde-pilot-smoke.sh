#!/bin/bash
set -eu
cd "$(dirname "$0")/../../../../apps/ding-workbench"
node --test server.test.mjs fde.test.mjs desk.test.mjs workflow.test.mjs policy.test.mjs
node --check fde.js
node --check desk.js
test -s desk.html
test -s desk.css
