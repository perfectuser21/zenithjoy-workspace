#!/bin/zsh
# 保留库模式。旧定时任务和独立调用必须在拿锁及执行前拒绝。
if [[ "${HARVEST_CRON_LIB:-0}" == "1" ]]; then source "${${(%):-%x}:A:h}/wf-run.sh"; return 0; fi
print -u2 -- 'HARVEST_CRON_RETIRED: 旧采集入口已退役；请使用 leadgen-run.sh douyin_video_discovery。'
exit 1
