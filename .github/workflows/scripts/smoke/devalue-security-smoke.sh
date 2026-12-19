#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../../../.."
suite=.github/workflows/scripts/tests/devalue-security.test.mjs

# The shared smoke job may install only a subset of workspaces. Never run
# npm ci against its node_modules to restore this transitive dependency.
if [[ ! -f node_modules/devalue/package.json ]]; then
  scratch=$(mktemp -d "${TMPDIR:-/tmp}/devalue-ci.XXXXXXXX")
  trap 'rm -rf -- "$scratch"' EXIT
  node - "$scratch" <<'JS'
const { writeFileSync } = require('node:fs');
const { join } = require('node:path');
const lock = require('./package-lock.json');
const entry = lock.packages['node_modules/devalue'];
const pkg = { name: 'devalue-ci', version: '1.0.0', private: true, dependencies: { devalue: entry.version } };
const isolated = { lockfileVersion: lock.lockfileVersion, packages: { '': pkg, 'node_modules/devalue': entry } };
writeFileSync(join(process.argv[2], 'package.json'), JSON.stringify(pkg));
writeFileSync(join(process.argv[2], 'package-lock.json'), JSON.stringify(isolated));
JS
  (cd "$scratch" && npm ci --no-audit --no-fund --ignore-scripts --fetch-retries=0 --fetch-timeout=15000)
  cp "$suite" "$scratch/suite.test.mjs"
  suite="$scratch/suite.test.mjs"
fi
node --test "$suite"
