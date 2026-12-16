#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../../../.."
python3 - <<'PY'
import hashlib
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

worker = Path("services/mashup-worker")
with tempfile.TemporaryDirectory() as root:
    directory = Path(root)
    source = directory / "source.mp4"
    source.write_bytes(b"untouched")
    manifest = directory / "batch.json"
    job = dict(id="169", clips=[str(source), str(source)])
    batch = dict(hosts=["xian-m4", "xian-m1"], output=root, budget=24*1024**2, jobs=[job], limitMiB=96)
    existing = directory / "168.mp4"
    existing.write_bytes(b"keep")

    def dispatch(expected):
        manifest.write_text(json.dumps(batch))
        result = subprocess.run([sys.executable, str(worker / "dispatch.py"), str(manifest)],
                                capture_output=True, text=True, timeout=10, env=dict(os.environ, PATH=root))
        if expected not in result.stderr + result.stdout or (result.returncode == 0) != (expected == "跳过"):
            sys.exit(f"预期 {expected}，实际 {result}")

    dispatch("空间不足")
    if existing.read_bytes() != b"keep" or source.read_bytes() != b"untouched" or (directory / "169").exists():
        sys.exit("预检失败改变了素材或成片")
    request = dict(sizes=[9,9], hashes=["a"*64,"b"*64], limit=96*1024**2, reserve=2**60)
    result = subprocess.run([sys.executable, str(worker / "worker.py")], env=dict(os.environ, HOME=root),
                            input=json.dumps(request)+"\n", text=True, capture_output=True, timeout=10)
    if result.returncode == 0 or "空间不足" not in result.stderr or "READY" in result.stdout:
        sys.exit("设备应在接收视频前拒绝容量不足的任务 " + result.stderr)

    target = directory / "169"
    target.mkdir()
    movie = target / "video.mp4"
    movie.write_bytes(b"delivered")
    receipt = dict(inputs=[hashlib.sha256(source.read_bytes()).hexdigest()]*2,
                   sha256=hashlib.sha256(movie.read_bytes()).hexdigest())
    (target / "receipt.json").write_text(json.dumps(receipt))
    batch["budget"] = 0
    dispatch("跳过")
    source.write_bytes(b"changed")
    dispatch("拒绝覆盖")
    if movie.read_bytes() != b"delivered":
        sys.exit("覆盖了已交付成片")
PY
