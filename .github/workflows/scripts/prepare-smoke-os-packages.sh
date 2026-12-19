#!/usr/bin/env bash
set -euo pipefail
# One caller-owned deadline covers the original index, signed plan and install.
echo "PREFLIGHT_START smoke-os-packages elapsed_s=$SECONDS"
packages=(zsh python3 jq libxml2-utils fontconfig fonts-noto-cjk postgresql)
for tool in ffmpeg ffprobe zsh python3 jq xmllint; do
  echo "PREFLIGHT_TOOL $tool existing_path=$(command -v "$tool" || echo missing)"
done
# Preserve original capability installation, including already installed packages.
# Ubuntu ships both tools in the ffmpeg package.
if ! command -v ffmpeg >/dev/null 2>&1 || ! command -v ffprobe >/dev/null 2>&1; then
  packages+=(ffmpeg)
fi
bash .github/workflows/scripts/prepare-openclaw-os-packages.sh --independent-regional /tmp /etc/apt/sources.list.d/ubuntu.sources /etc/apt/apt-mirrors.txt "${packages[@]}"
for tool in ffmpeg ffprobe zsh python3 jq xmllint; do
  echo "PREFLIGHT_TOOL $tool path=$(command -v "$tool")"
done
ffmpeg -version
ffprobe -version
zsh --version
python3 --version
jq --version
xmllint --version
echo "PREFLIGHT_DONE smoke-os-packages elapsed_s=$SECONDS"
