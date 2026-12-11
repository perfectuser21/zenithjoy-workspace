#!/usr/bin/env bash
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
if ! command -v initdb >/dev/null; then
  pg_bin="$(pg_config --bindir)"
  [[ -x "$pg_bin/initdb" && -x "$pg_bin/pg_ctl" ]]
  export PATH="$pg_bin:$PATH"
fi
case "${1:-all}" in
  all) node --test services/workflow-business-host/tests/collection-media.mjs ;;
  database-and-identity) ;;
  *) exit 2 ;;
esac
export PGHOST="$(mktemp -d "${TMPDIR:-/tmp}/native-collection-test.XXXXXXXX")"
export FIXTURE_OWNER="$(node -e 'console.log(require("node:crypto").randomUUID())')"
printf '%s' "$FIXTURE_OWNER" > "$PGHOST/fixture-owner"
trap 'pg_ctl -D "$PGHOST/db" -m fast -w stop >/dev/null 2>&1 || true; rm -rf "$PGHOST"' EXIT
initdb -D "$PGHOST/db" -A trust -U native_test --no-locale >/dev/null
pg_ctl -D "$PGHOST/db" -l "$PGHOST/server.log" -o "-h '' -k $PGHOST" -w start >/dev/null
createdb -h "$PGHOST" -U native_test zenithjoy
node --test services/phone-adb-controller/__tests__/native-business-readback-verifier.test.mjs
node services/workflow-business-host/tests/managed-records-pg.mjs
python3 services/workflow-business-host/ownership_test.py
if [[ "$(uname)" == Darwin ]]; then python3 services/workflow-business-host/peer_identity_test.py; fi
