#!/bin/bash
set -eu
cd "$(git rev-parse --show-toplevel)/apps/ding-workbench"
node --test server.test.mjs fde.test.mjs
