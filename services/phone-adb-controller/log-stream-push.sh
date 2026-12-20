#!/bin/zsh
# 日志发送只使用部署时核定的来源和起点。缺失绑定时退出，避免从文件尾跳过未发送数据。
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"
HOST="${LSP_HOST:-$(hostname -s | grep -qi m4 && echo xian-m4 || echo xian-m1)}"
SRC_DIR="${LSP_SRC_DIR:-$HOME}"
TARGET_HOST="${LSP_TARGET_HOST:-mmv}"
TARGET_DIR="${LSP_TARGET_DIR:-/Users/administrator/.local/share/zenithjoy/log-bridge}"
RETRY_SLEEP="${LSP_RETRY_SLEEP:-15}"
exec python3 "${0:A:h}/log_bridge_push.py" "$HOST" "$SRC_DIR" "$TARGET_HOST" "$TARGET_DIR" "$RETRY_SLEEP"
