#!/bin/bash
# 与脚本同包的协议文件是唯一依据，禁止从环境变量或旧安装目录推断。
set -eu
pin="$(cd -P -- "$(dirname -- "$0")" && pwd)/deployment-protocol.json"
[[ -f "$pin" && ! -L "$pin" ]] || exit 1
if printf '%s\n' '{"protocol":"phone-package-transaction-v1"}' | cmp -s - "$pin"; then
  printf '%s\n' '/Users/administrator/.openclaw/leadgen-scripts'
elif printf '%s\n' '{"protocol":"phone-package-transaction-v2"}' | cmp -s - "$pin"; then
  printf '%s\n' '/Users/administrator/.local/share/zenithjoy/leadgen-scripts'
else
  echo '部署协议缺失或格式错误，拒绝远程调用' >&2
  exit 1
fi
