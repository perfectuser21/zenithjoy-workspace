#!/bin/bash
set -eu
cd "$(dirname "$0")/../../../../apps/ding-workbench"
node --test server.test.mjs fde.test.mjs
node --check fde.js
