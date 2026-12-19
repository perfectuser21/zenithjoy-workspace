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
    batch = dict(site="hk", account="sample", batch="b1", inputRoot=root, hosts=["xian-m4", "xian-m1"], output=root, budget=24*1024**2, jobs=[job], limitMiB=96)
    existing = directory / "168.mp4"
    existing.write_bytes(b"keep")

    def dispatch(expected):
        manifest.write_text(json.dumps(batch))
        result = subprocess.run([sys.executable, str(worker / "dispatch.py"), str(manifest)],
                                capture_output=True, text=True, timeout=10, env=dict(os.environ, PATH=root))
        if expected not in result.stderr + result.stdout or (result.returncode == 0) != (expected == "跳过"):
            sys.exit(f"预期 {expected}，实际 {result}")

    dispatch("空间不足")
    if existing.read_bytes() != b"keep" or source.read_bytes() != b"untouched" or (directory / "hk/sample/b1/169").exists():
        sys.exit("预检失败改变了素材或成片")
    request = dict(ticket="a"*64, sizes=[9,9], hashes=["a"*64,"b"*64], limit=96*1024**2, reserve=2**60)
    result = subprocess.run([sys.executable, str(worker / "worker.py")], env=dict(os.environ, HOME=root),
                            input=json.dumps(request)+"\n", text=True, capture_output=True, timeout=10)
    if result.returncode == 0 or "空间不足" not in result.stderr or "READY" in result.stdout:
        sys.exit("设备应在接收视频前拒绝容量不足的任务 " + result.stderr)

    target = directory / "hk" / "sample" / "b1" / "169"
    target.mkdir(parents=True)
    movie = target / "video.mp4"
    movie.write_bytes(b"delivered")
    receipt = dict(inputs=[hashlib.sha256(source.read_bytes()).hexdigest()]*2,
                   sha256=hashlib.sha256(movie.read_bytes()).hexdigest())
    binding = [1,"hk","sample","b1","169",receipt["inputs"]]
    ticket = hashlib.sha256(json.dumps(binding,separators=(",",":")).encode()).hexdigest()
    receipt.update(ticket=ticket, host="xian-m4", clean=True)
    (target / "receipt.json").write_text(json.dumps(receipt))
    batch["budget"] = 0
    dispatch("跳过")
    for field, other in [("site","hz"),("account","other"),("batch","b2")]:
        original, batch[field] = batch[field], other
        dispatch("空间不足")
        batch[field] = original
    source.write_bytes(b"changed")
    dispatch("拒绝覆盖")
    if movie.read_bytes() != b"delivered":
        sys.exit("覆盖了已交付成片")

    storage = directory / ".zenithjoy-mashup"
    pending = storage / "pending"
    storage.mkdir(mode=0o700, exist_ok=True)
    pending.mkdir(mode=0o700, exist_ok=True)
    orphan = storage / ("session-" + "1"*32)
    orphan.mkdir(mode=0o700)
    (orphan / ".owner").write_text(orphan.name)
    (orphan / "result.mp4").write_bytes(b"interrupted")
    other = storage / ("session-" + "2"*32)
    other.mkdir(mode=0o700)
    (other / ".owner").write_text(other.name)
    (other / "result.mp4").symlink_to(existing)
    waiting = pending / (ticket + ".mp4")
    waiting.write_bytes(b"delivered")
    metadata = json.dumps([ticket, receipt["inputs"], receipt["sha256"]])
    attr = "user.zenithjoy.mashup"
    if sys.platform == "darwin":
        subprocess.run(["/usr/bin/xattr", "-w", attr, metadata, str(waiting)], check=True)
    else:
        os.setxattr(waiting, attr, metadata.encode())

    def run_worker(data, *args):
        return subprocess.run([sys.executable, str(worker / "worker.py"), *args],
                              env=dict(os.environ, HOME=root), input=data, capture_output=True, timeout=10)

    sweep = run_worker(b"", "--sweep")
    if (sweep.returncode or json.loads(sweep.stdout)["pending"] != 1 or orphan.exists()
            or not (other / "result.mp4").is_symlink() or existing.read_bytes() != b"keep"):
        sys.exit("清理范围错误 " + str(sweep.stderr))
    request.update(ticket=ticket, hashes=receipt["inputs"], reserve=0)
    retry = json.dumps(request).encode() + b"\n"
    for ack in [b"", b"ACK " + b"0"*64 + b"\n"]:
        result = run_worker(retry + ack)
        if (result.returncode == 0 or not result.stdout.startswith(b"READY []\n")
                or not result.stdout.endswith(b"delivered") or waiting.read_bytes() != b"delivered"):
            sys.exit("断线或错误确认不应丢失成片 " + str(result.stderr))
    result = run_worker(retry + b"ACK " + receipt["sha256"].encode() + b"\n")
    if result.returncode or not result.stdout.endswith(b"deliveredCLEAN\n") or waiting.exists():
        sys.exit("确认后应回收设备副本 " + str(result.stderr))
    resume = json.dumps(dict(ticket=ticket, delivered=receipt["sha256"])).encode() + b"\n"
    if run_worker(resume).stdout != b"CLEAN\n":
        sys.exit("已交付清理确认不可重复")

    # 本地进程模拟原节点，确保补确认不依赖新任务预算和不可用的原素材。
    import shlex
    shim = directory / "ssh"
    shim.write_text("#!/bin/sh\nexec " + shlex.join([sys.executable, str(worker / "worker.py")]) + "\n")
    shim.chmod(0o700)
    receipt["clean"] = False
    (target / "receipt.json").write_text(json.dumps(receipt))
    assignment = target.parent / ".assigned-169.json"
    assignment.write_text(json.dumps(dict(ticket=ticket, host=receipt["host"])))
    batch["jobs"].append(dict(id="170", clips=job["clips"]))
    source.unlink()
    dispatch("空间不足")
    if not json.loads((target / "receipt.json").read_text())["clean"] or assignment.exists():
        sys.exit("低预算不能阻止已落盘的成片补确认")
PY
