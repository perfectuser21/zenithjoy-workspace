#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../../../.."
command -v ffprobe >/dev/null
command -v ffmpeg >/dev/null
node --check services/product-mix/app.js
exec python3 -B -m unittest discover -s services/product-mix -p 'test_*.py' -v
