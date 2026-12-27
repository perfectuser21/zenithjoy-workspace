#!/usr/bin/env bash
set -uo pipefail

[[ "${SMOKE_SCRATCH_API:-}" == 1 && "${API_BASE:-}" == http://localhost:5200 ]] || {
  echo "Expected the isolated CI API" >&2
  exit 99
}
TEST_PASSWORD="${TEST_PASSWORD:-Smoke!Test2026}"

ok()   { echo "✅ $1"; }
fail() { echo "❌ $1"; exit 6; }

echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo "  ZenithJoy Step 6 — Dispatch Chain Smoke (CI standalone)"
echo "  API: $API_BASE"
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo ""

echo "▶ Step 6: 中台派任务 + Agent 路由 + dryrun 发布"

# 6.1 注册 + 拿 license_key（独立新用户）
S6_TMP=$(mktemp) || exit 6
trap 'rm -f "$S6_TMP" "$S6_TMP.cookies"' EXIT
SK_EMAIL="smoke-s6-$(date +%s)@zenithjoy.test"
SIGNUP=$(curl -fsS -c "$S6_TMP.cookies" -X POST "$API_BASE/api/auth/sign-up/email" \
  -H 'content-type: application/json' \
  -d "{\"email\":\"$SK_EMAIL\",\"password\":\"$TEST_PASSWORD\",\"name\":\"smoke\"}" 2>/dev/null) \
  || fail "Step 6.1 sign-up failed"
ME=$(curl -fsS -b "$S6_TMP.cookies" "$API_BASE/api/account/me" 2>/dev/null) \
  || fail "Step 6.1 /api/account/me failed"
LICENSE_KEY=$(echo "$ME" | python3 -c "import json,sys;print(json.load(sys.stdin)['license']['license_key'])" 2>/dev/null) \
  || fail "Step 6.1 license_key extract failed"
ok "Step 6.1 注册 + license_key=$LICENSE_KEY ✓"

# 6.2 Agent 心跳 → agent_id
HB=$(curl -fsS -X POST "$API_BASE/api/agent/heartbeat" \
  -H 'content-type: application/json' \
  -H "x-license-key: $LICENSE_KEY" \
  -d "{\"hostname\":\"smoke-step6-ci\",\"version\":\"0.1.0\"}" 2>/dev/null) \
  || fail "Step 6.2 heartbeat failed"
AGENT_ID=$(echo "$HB" | python3 -c "import json,sys;print(json.load(sys.stdin)['agent_id'])" 2>/dev/null) \
  || fail "Step 6.2 agent_id extract failed"
ok "Step 6.2 heartbeat → agent_id=$AGENT_ID ✓"

# 6.3 创建 work
S6_WORK_HTTP=$(curl -s -o "$S6_TMP" -w "%{http_code}" --max-time 15 \
  -b "$S6_TMP.cookies" \
  -X POST "$API_BASE/api/works" \
  -H 'content-type: application/json' \
  -d '{"title":"smoke-step6-dispatch","content_type":"video","body":"smoke body"}')
[ "$S6_WORK_HTTP" = "201" ] || { cat "$S6_TMP"; fail "Step 6.3 POST /api/works expected 201, got $S6_WORK_HTTP"; }
WORK_ID=$(python3 -c "import json,sys; print(json.load(open(sys.argv[1]))['id'])" "$S6_TMP" 2>/dev/null)
[ -n "$WORK_ID" ] || fail "Step 6.3 no work id in response"
ok "Step 6.3 POST /api/works → work_id=$WORK_ID ✓"

# 6.4 派发 publish 任务
S6_PUBLISH_HTTP=$(curl -s -o "$S6_TMP" -w "%{http_code}" --max-time 15 \
  -b "$S6_TMP.cookies" \
  -X POST "$API_BASE/api/works/$WORK_ID/publish" \
  -H 'content-type: application/json')
[ "$S6_PUBLISH_HTTP" = "201" ] || { cat "$S6_TMP"; fail "Step 6.4 POST /api/works/:id/publish expected 201, got $S6_PUBLISH_HTTP"; }
TASK_ID=$(python3 -c "import json,sys; print(json.load(open(sys.argv[1]))['task_id'])" "$S6_TMP" 2>/dev/null)
S6_QSTATUS=$(python3 -c "import json,sys; print(json.load(open(sys.argv[1]))['status'])" "$S6_TMP" 2>/dev/null)
[ -n "$TASK_ID" ] || fail "Step 6.4 no task_id in publish response"
[ "$S6_QSTATUS" = "queued" ] || fail "Step 6.4 status='$S6_QSTATUS' expected 'queued'"
ok "Step 6.4 POST /api/works/:id/publish → task_id=$TASK_ID status=queued ✓"

# 6.5 验证 works.publish_status = queued
S6_GET_HTTP=$(curl -s -o "$S6_TMP" -w "%{http_code}" --max-time 15 \
  -b "$S6_TMP.cookies" \
  "$API_BASE/api/works/$WORK_ID")
[ "$S6_GET_HTTP" = "200" ] || fail "Step 6.5 GET /api/works/:id expected 200, got $S6_GET_HTTP"
PUBLISH_STATUS=$(python3 -c "import json,sys; print(json.load(open(sys.argv[1]))['publish_status'])" "$S6_TMP" 2>/dev/null)
[ "$PUBLISH_STATUS" = "queued" ] || fail "Step 6.5 publish_status='$PUBLISH_STATUS' expected 'queued'"
ok "Step 6.5 GET /api/works/:id → publish_status=queued ✓"

# 6.6 心跳拉取 queued_tasks
HB2=$(curl -fsS -X POST "$API_BASE/api/agent/heartbeat" \
  -H 'content-type: application/json' \
  -H "x-license-key: $LICENSE_KEY" \
  -d "{\"hostname\":\"smoke-step6-ci\"}" 2>/dev/null) \
  || fail "Step 6.6 heartbeat 2 failed"
jq -e --arg task "$TASK_ID" 'any(.queued_tasks[]; .task_id == $task)' <<< "$HB2" >/dev/null \
  || fail "Step 6.6 missing task in heartbeat: $TASK_ID"
ok "Step 6.6 heartbeat queued_tasks 含 task_id=$TASK_ID ✓"

# 6.7 task-ack 确认执行（dryrun）
S6_ACK_HTTP=$(curl -s -o "$S6_TMP" -w "%{http_code}" --max-time 15 \
  -X POST "$API_BASE/api/agent/task-ack" \
  -H 'content-type: application/json' \
  -H "x-license-key: $LICENSE_KEY" \
  -d "{\"task_id\":\"$TASK_ID\",\"result\":\"dryrun ok\"}")
[ "$S6_ACK_HTTP" = "200" ] || { cat "$S6_TMP"; fail "Step 6.7 POST /api/agent/task-ack expected 200, got $S6_ACK_HTTP"; }
jq -e '.ok == true' "$S6_TMP" >/dev/null || fail "Step 6.7 expected ok=true"
ok "Step 6.7 POST /api/agent/task-ack → ok=true ✓"

# 6.8 验证 works.publish_status = success
S6_FINAL_HTTP=$(curl -s -o "$S6_TMP" -w "%{http_code}" --max-time 15 \
  -b "$S6_TMP.cookies" \
  "$API_BASE/api/works/$WORK_ID")
[ "$S6_FINAL_HTTP" = "200" ] || fail "Step 6.8 GET /api/works/:id expected 200, got $S6_FINAL_HTTP"
PUBLISH_FINAL=$(python3 -c "import json,sys; print(json.load(open(sys.argv[1]))['publish_status'])" "$S6_TMP" 2>/dev/null)
[ "$PUBLISH_FINAL" = "success" ] || fail "Step 6.8 publish_status='$PUBLISH_FINAL' expected 'success'"
ok "Step 6.8 GET /api/works/:id → publish_status=success ✓"

echo ""
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo "✅ Step 6 Dispatch Chain 全链路验证通过"
echo "   POST /publish → queued → heartbeat → task-ack → success"
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
