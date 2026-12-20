#!/bin/zsh
# wf-run 原函数块，保持库模式与执行模式使用相同实现。
# wf_parse_args ARGS... —— 位置参数 <能力> <profile> <serial> <biz> [n] [push],选项可出现在任意位置
wf_parse_args(){
  local -a pos
  WF_SOURCES=""; WF_TAG=""; WF_ALLOW_MISSING=${WF_ALLOW_MISSING:-0}
  while (( $# )); do
    case "$1" in
      --sources) WF_SOURCES="${2:-}"; shift; (( $# )) && shift;;
      --tag) WF_TAG="${2:-}"; shift; (( $# )) && shift;;
      --commander) shift; (( $# )) && shift;;  # 兼容原位置参数，不使用旧定时任务标识
      --allow-missing) WF_ALLOW_MISSING=1; shift;;
      *) pos+=("$1"); shift;;
    esac
  done
  WF_ARG_CAP="${pos[1]:-}"; P="${pos[2]:-}"; SERIAL="${pos[3]:-}"
  BIZ="${pos[4]:-AI人工智能训练师}"; N="${pos[5]:-6}"; PUSH="${pos[6]:-1}"
}
# wf_window_yield [HOUR] —— 8-22 点是触达时窗,采收退让(rc=0 = 退让)。10-08 试跑(任务 9a8784b7): 发起命令时显式
# WF_FORCE_OUTSIDE_WINDOW=1(只认 1)可跳过,并记一行发起人(WF_FORCE_BY)/原因(WF_FORCE_REASON);cron 不设,默认行为不变
wf_window_yield(){
  local h="${1:-$(date +%H)}"
  (( 10#$h >= 8 && 10#$h < 22 )) || return 1
  if [[ "${WF_FORCE_OUTSIDE_WINDOW:-}" == "1" ]]; then
    log "时窗守卫被手动跳过(WF_FORCE_OUTSIDE_WINDOW=1) 发起人=${WF_FORCE_BY:-未填} 原因=${WF_FORCE_REASON:-未填}"
    return 1
  fi
  return 0
}
# wf_load_plan CAP —— source 执行计划;rc=1 计划缺失/残缺,rc=2 有未实现步骤且未 --allow-missing。原因放 WF_LOAD_ERR
wf_load_plan(){
  local f="$WF_PLAN_DIR/$1.plan"
  WF_LOAD_ERR=""; WF_STAGES=""; WF_SOURCE_KIND=""; WF_DISCOVER_CMD=""; WF_MISSING=""
  [[ -n "$1" && -r "$f" ]] || { WF_LOAD_ERR="无执行计划 $f(契约未生成计划或 plans/ 未部署)"; return 1; }
  source "$f" || { WF_LOAD_ERR="执行计划 $f 读取失败"; return 1; }
  [[ -n "$WF_STAGES" && -n "$WF_SOURCE_KIND" && -n "$WF_DISCOVER_CMD" ]] || { WF_LOAD_ERR="执行计划 $f 缺 WF_STAGES/WF_SOURCE_KIND/WF_DISCOVER_CMD"; return 1; }
  export WF_SOURCE_KIND   # harvest-keyword.sh 按它选逐视频归位方式(benchmark = back-to-profile)
  # 7d150e33: 计划里的每活动预算 WF_BUDGET_<key> / 超时分类 WF_TIMEOUT_CLASS_<key> 要给 batch2/harvest-keyword 子进程看到
  local k
  for k in ${(k)parameters}; do [[ "$k" == WF_BUDGET_* || "$k" == WF_TIMEOUT_CLASS_* ]] && export "$k"; done
  if [[ -n "$WF_MISSING" && "${WF_ALLOW_MISSING:-0}" != "1" ]]; then
    WF_LOAD_ERR="拒跑: $1 有步骤未实现(无实现不得跑,真机调试加 --allow-missing): $WF_MISSING"; return 2
  fi
}
# wf_discover_cmd —— 计划里的发现入口(脚本名)解析为本目录下的绝对路径
wf_discover_cmd(){ print -r -- "$WF_HOME/$WF_DISCOVER_CMD"; }
# wf_read_sources SRC OUT —— 对标源清单: 去空行/注释/首尾空白,每行一个对标主页链接或 sec_uid;缺文件或读完为空 rc=1
wf_read_sources(){
  [[ -n "$1" && -r "$1" ]] || return 1
  grep -vE '^[[:space:]]*(#|$)' "$1" | sed -E 's/^[[:space:]]+//; s/[[:space:]]+$//' > "$2"
  [[ -s "$2" ]]
}
# wf_bind_run ERR_FILE —— 运行发布绑定(bind-run)。10-06 22 点几批全部拒跑: GET /api/brain/runs/<run>/definition curl=28,
#   一次网络超时就放弃整批。只对网络超时类失败(curl 28 超时 / 52 空应答 / 56 收包中断)按 WF_BIND_RETRY_DELAYS 退避重试
#   (默认 30/60/120 秒);连不上(7)、解析不了(6)这类配置/地址错误重试也没用,和 409 冲突、发布版本不符、本地校验失败一样立即返回
#   ——不绕过发布版本校验。bind-run 幂等: 同一 attempt 重发同一份固定请求。
#   stdout = bind-run 的导出行;失败时 ERR_FILE 留最后一次原因(调用方照旧脱敏写日志)。
wf_bind_run(){
  local err="$1" out d
  local -a delays; delays=(${=${WF_BIND_RETRY_DELAYS:-30 60 120}})
  for d in "" $delays; do
    if [[ -n "$d" ]]; then
      log "运行发布绑定网络超时,${d}s 后重试: $(wf_runtime_why "$err")"
      /bin/sleep "$d"
    fi
    if out=$(bash "$WFR" bind-run 2>"$err"); then print -r -- "$out"; return 0; fi
    grep -qE 'curl=(28|52|56)([^0-9]|$)' "$err" || return 1
  done
  return 1
}
wfr_on(){ [[ "${WFR_DISABLED:-0}" != "1" && -x "$WFR" ]] }
finalize_needed(){ wfr_on && [[ -n "${WFR_RUN_ID:-}" ]] }   # 只有 wfr init 跑过(导出了 WFR_RUN_ID)才需要收工记账
# wfr_bootstrap: TAG P WF PUSH SERIAL HOSTKEY —— init 后立刻 export 再 enter,子进程(bash "$WFR" / zsh "$BATCH2")
#   才看得到账本位置。终审 C1: init→enter 之间不 export,enter 子进程走 not_initialized 分支,账本 attempt_id 永远 null。
wfr_bootstrap(){
  wfr_on || return 0
  eval "$(bash "$WFR" init "$1" "$2" "$3" "$4" "$5" "$6" 2>>${LOG:-/dev/null})" 2>/dev/null || true
  export WFR_RUN_ID WFR_HASH WFR_RUN_DIR WFR_ART_DIR WFR_TAG WFR_PROFILE   # WFR_TAG/WFR_PROFILE: 棒3b 探针读回的 --run-tag/--line-key
  if [[ -z "${WFR_ATTEMPT:-}" ]]; then
    eval "$(bash "$WFR" enter 2>>${LOG:-/dev/null})" 2>/dev/null || true
  fi
  export WFR_ATTEMPT WFR_SKIP_WORDS
}
# device_call_busy MCALLSTATE —— 0929修复(DoD审计发现): 契约"验通话空闲"是死代码,
# douyin-phone-adb的preflight子命令里有真实call_state检测(telephony.registry的
# mCallState),但从建成起就没有调用链路碰过它,harvest-cron.sh自己的preflight只查
# 在线+唤醒,从不查通话状态。mCallState: 0=idle 1=ringing 2=offhook,1/2都算占线。
device_call_busy(){ [[ "$1" == 1 || "$1" == 2 ]]; }
# account_registered PROFILE DOUYIN_ID REGISTRY_FILE —— 0929批次4修复(DoD审计发现的死代码):
# 契约"读账号标记(我页)"同样从建成起没有调用链路——douyin-phone-adb的account-current子命令
# (真读"我"页"抖音号："文本,多版本兼容,底部导航没长齐会自动重试)存在,但没人调它,登错号/
# 串号全程无人发现,线索会被静默贴上错误账号的标签。REGISTRY_FILE不可读时fail-open(这是
# "确认账号对不对"的辅助闸,不是账号系统本身,登记表本身挂了不该拦住整批采收)。
account_registered(){
  local profile="$1" id="$2" registry="$3"
  [[ -r "$registry" ]] || return 0
  awk -F'\t' -v p="$profile" -v id="$id" '$1==p && $2==id {found=1} END{exit !found}' "$registry"
}
# lease_heartbeat_start SERIAL / lease_heartbeat_stop —— 0929 修复: 采收主体(batch2)一跑 1~7 小时,
#   服务端租约 10 分钟只靠逐词/逐视频的零星上报续命,间隔一超 10 分钟就被 sweep 判 failed/executor_lost,
#   事后 done 也翻不回来(页面/Brain 上一片"失败",实际批完成 7~42 LEAD)。这里起后台循环每 LEASE_HB_INTERVAL 秒
#   (默认 300,租约的一半)调 wall-report heartbeat 纯续租。父进程没了(kill -9 没走 trap)循环自停——
#   绝不替已死的采收永久续租,那样 sweep 永远判不出真失联。
LEASE_HB_PID=""
lease_heartbeat_start(){
  local serial="$1" iv="${LEASE_HB_INTERVAL:-300}" parent=$$ hbwr="${WR:-${WALL_REPORT:-$HOME/bin-harvest/wall-report.sh}}"
  [[ -n "$serial" && -x "$hbwr" ]] || return 0
  lease_heartbeat_stop
  ( while kill -0 $parent 2>/dev/null; do
      # stop 会先取消 sleep；取消不是定时到期，不能在终止循环前抢发一次续租。
      /bin/sleep $iv || break
      kill -0 $parent 2>/dev/null || break
      "$hbwr" heartbeat "$serial" >/dev/null 2>&1
    done ) </dev/null >/dev/null 2>&1 &
  LEASE_HB_PID=$!
}
lease_heartbeat_stop(){
  if [[ -n "$LEASE_HB_PID" ]]; then
    pkill -P "$LEASE_HB_PID" 2>/dev/null   # 先收掉在睡的 sleep 子进程,免得留 5 分钟孤儿
    kill "$LEASE_HB_PID" 2>/dev/null
    wait "$LEASE_HB_PID" 2>/dev/null
  fi
  LEASE_HB_PID=""
  true
}
# ── 6b133a81 预检/归位真读 + 活动后置条件运行时拦截 ──
# preflight_lock_acquire: 以本批 TAG 拿设备锁(契约 preflight.acquire_device_lock),拿到 LOCK_ACQUIRED=1;
#   被占(触达 tick 在发,单 tick 预算 25 分钟)重试 PF_LOCK_TRIES=10 次(间隔 PF_LOCK_WAIT=60 秒)仍拿不到 → 0(pf_lock_acquired 不过 → stop_run 不开采)。
#   逐词 harvest-keyword.sh 以 TAG-wN 申请同一把锁,douyin-phone-adb same_run_lock 前缀判同 run → 幂等续用。
#   7d150e33: 预检段按契约 preflight 预算(WF_BUDGET_preflight,现值 300s)封顶——再等一轮会超预算就不等了(lock_busy 在契约里本就是 retryable,预算只给重试上限)
preflight_lock_acquire(){
  local i tries="${PF_LOCK_TRIES:-10}" wait="${PF_LOCK_WAIT:-60}" t0=$(date +%s) budget
  budget=$(wf_budget_of preflight)
  LOCK_ACQUIRED=0
  for (( i = 1; i <= tries; i++ )); do
    if "$C" --profile "$P" lock-acquire "$TAG" </dev/null >/dev/null 2>>${LOG:-/dev/null}; then LOCK_ACQUIRED=1; break; fi
    (( i < tries )) || break
    if (( budget > 0 && $(date +%s) - t0 + wait > budget )); then
      (( $+functions[log] )) && log "预检拿锁: 再等 ${wait}s 会超预检预算(${budget}s),不再重试(第${i}次)"
      break
    fi
    /bin/sleep "$wait"
  done
  export LOCK_ACQUIRED
}
# release_run_lock: 收工放本批锁,再用 lock-status 真读(契约 cleanup.release_lock):free 或已被别的 run 持有 → WFR_LOCK_RELEASED=1;
#   仍是本 run(TAG / TAG-wN)或读不到 → 0(cl_lock_released 不过 → 告警)。不依赖账本开关,早退路径也放锁。
release_run_lock(){
  local st owner
  WFR_LOCK_RELEASED=0
  if [[ -n "${C:-}" && -n "${TAG:-}" ]]; then
    "$C" --profile "$P" lock-release "$TAG" </dev/null >/dev/null 2>&1
    st=$("$C" --profile "$P" lock-status </dev/null 2>/dev/null)
    if [[ "$st" == *lock=free* ]]; then WFR_LOCK_RELEASED=1
    elif [[ "$st" == *owner=* ]]; then
      owner="${${st#*owner=}%% *}"
      [[ -n "$owner" && "$owner" != "$TAG" && "$owner" != "$TAG"-* ]] && WFR_LOCK_RELEASED=1
    fi
  fi
  export WFR_LOCK_RELEASED
}
# gate_bark 标题 正文: 经 mmv 上的 notify-bark.js 发 Bark(同 outreach-tick.sh notify),失败吞掉
gate_bark(){
  local mmv_scripts
  mmv_scripts="$(/bin/bash "${${(%):-%x}:A:h}/mmv-script-root.sh")" || return 1
  local tb bb
  tb=$(print -rn -- "$1" | base64 | tr -d '\n'); bb=$(print -rn -- "$2" | base64 | tr -d '\n')
  ssh -o ConnectTimeout=15 -o BatchMode=yes mmv "node ${mmv_scripts}/notify-bark.js $tb $bb timeSensitive" </dev/null >/dev/null 2>&1
  true
}
# gate_check 阶段名: 读账本拦截状态(workflow-result.sh gate)。needs_human/fatal 探针不过的新告警 → 升级分身 + Bark(每条只报一次);
#   返回 0 = 已被 stop_run 拦截(调用方停后续活动,收工照做),1 = 没停
gate_check(){
  wfr_on && [[ -n "${WFR_RUN_ID:-}" ]] || return 1
  eval "$(bash "$WFR" gate 2>>${LOG:-/dev/null})" 2>/dev/null || return 1
  if [[ "${WFR_GATE_ALERT:-0}" == 1 ]]; then
    (( $+functions[escalate] )) && escalate "活动后置条件不过($1): ${WFR_GATE_ALERT_MSG:-}"
    gate_bark "获客采收被拦截" "${HOSTKEY:-} ${TAG:-} $1: ${WFR_GATE_ALERT_MSG:-}"
  fi
  [[ "${WFR_GATE_STOP:-0}" == 1 ]]
}

# 固定原始TAG与本机执行根，普通续跑和首次prepare共用。
wf_exec_frozen(){
  export WF_FROZEN_ROOT="$WFR_RUN_DIR/runtime" WF_PLAN_DIR="$WFR_RUN_DIR"
  export WFR="$WF_FROZEN_ROOT/workflow-result.sh" BATCH2="$WF_FROZEN_ROOT/batch2.sh"
  export HARVEST_KEYWORD="$WF_FROZEN_ROOT/harvest-keyword.sh" C="$WF_FROZEN_ROOT/douyin-phone-adb"
  export DOUYIN_LOCATE_SCRIPT="$WF_FROZEN_ROOT/locate-element.py"
  export DOUYIN_PHONE_ADB="$C" WALL_REPORT="$WF_FROZEN_ROOT/wall-report.sh"
  export WFR_LEDGER_MJS="$WF_FROZEN_ROOT/ledger.mjs" WFR_STEP_JUDGE="$WF_FROZEN_ROOT/step-judge.mjs"
  export WFR_RUNTIME_MJS="$WF_FROZEN_ROOT/runtime-receipts.mjs"
  exec zsh "$WF_FROZEN_ROOT/wf-run.sh" "$@" --tag "$TAG"
}
