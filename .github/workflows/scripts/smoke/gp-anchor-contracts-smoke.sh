#!/usr/bin/env bash
set -euo pipefail
dir="$(cd "$(dirname "$0")" && pwd)"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cd "$tmp"
cat >curl <<'STUB'
#!/usr/bin/env bash
set -eu
while (($#)); do
  case "$1" in
    -o) output=$2; shift ;;
    http://localhost:5200/*) route=${1#http://localhost:5200} ;;
  esac
  shift
done
case "$route" in
  /api/auth/sign-up/email) echo '{}' ;;
  /api/account/me) echo '{"license":{"license_key":"fixture"}}' ;;
  /api/agent/heartbeat) printf '{"agent_id":"agent","queued_tasks":[{"task_id":"%s"}]}\n' "$PICKUP" ;;
  /api/works) echo '{"id":"work"}' >"$output"; echo 201 ;;
  /api/works/work/publish) echo '{"task_id":"task","status":"queued"}' >"$output"; echo 201 ;;
  /api/works/work)
    if [[ -f ack ]]; then echo '{"publish_status":"success"}'; else echo '{"publish_status":"queued"}'; fi >"$output"
    echo 200 ;;
  /api/agent/task-ack) touch ack; printf '{"ok":%s}\n' "$ACK" >"$output"; echo 200 ;;
  *) exit 97 ;;
esac
STUB
chmod +x curl
export PATH="$tmp:$PATH" SMOKE_SCRATCH_API=1 API_BASE=http://localhost:5200
dispatch="$dir/step6-dispatch-chain-smoke.sh"
PICKUP=task ACK=true bash "$dispatch" >log
rm ack
if PICKUP=task-other ACK=true bash "$dispatch" >log; then exit 1; fi
grep -q 'Step 6.6' log
test ! -e ack
for ack in false '"True"'; do
  rm -f ack
  if PICKUP=task ACK="$ack" bash "$dispatch" >log; then exit 1; fi
  grep -q 'Step 6.7' log
  test -f ack
done
echo "Dispatch rejects mismatched pickups and invalid acknowledgements"
