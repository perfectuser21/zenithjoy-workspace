"""Dispatch a trusted local batch to the Xi'an render nodes."""

import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
import threading
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from contextlib import ExitStack
from dataclasses import dataclass

MIB = 1024**2
MAX_LIMIT_MIB = 200
RESERVE = 2048 * MIB
BLOCK = MIB


@dataclass(frozen=True)
class Job:
    key: str
    clips: tuple
    movie: Path
    receipt: Path


def plan(batch, folder):
    if not isinstance(batch["jobs"], list) or not batch["jobs"]:
        raise ValueError("混剪任务不能为空")
    jobs = {}
    for entry in batch["jobs"]:
        key = entry["id"]
        if not isinstance(entry["clips"], list):
            raise ValueError("素材列表无效")
        paths = tuple(map(Path, entry["clips"]))
        if (not re.fullmatch(r"[A-Za-z0-9_-]{1,80}", key) or key.lower() in jobs
                or not 2 <= len(paths) <= 15 or not all(p.is_absolute() for p in paths)):
            raise ValueError("无效的组合、路径或重复编号")
        jobs[key.lower()] = Job(key, paths, folder / key / "video.mp4", folder / key / "receipt.json")
    for job in jobs.values():
        destination = job.movie.parent
        if destination.is_symlink() or (destination.exists() and not destination.is_dir()):
            raise ValueError(f"目标路径冲突 {destination}")
        for path in (job.movie, job.receipt):
            if path.is_symlink() or (path.exists() and not path.is_file()):
                raise ValueError(f"目标路径冲突 {path}")
        if destination.exists() and not (job.movie.exists() and job.receipt.exists()):
            raise ValueError(f"{job.key} 成片或回执缺失，请先检查交付目录")
    return list(jobs.values())


def capacity(folder, count, budget, limit):
    if count:
        required = count * (limit + 16384)
        available = min(budget, shutil.disk_usage(folder).free - RESERVE)
        if available < required:
            raise ValueError(f"交付空间不足，还需 {required - available} 字节")


def digest(path):
    result = hashlib.sha256()
    with path.open("rb") as source:
        for block in iter(lambda: source.read(BLOCK), b""):
            result.update(block)
    return result.hexdigest()


def inputs(jobs):
    files = {}
    for job in jobs:
        for path in job.clips:
            if path in files:
                continue
            if not path.is_file() or not 0 < path.stat().st_size <= 100 * MIB:
                raise ValueError(f"无效素材 {path}")
            files[path] = (path.stat().st_size, digest(path))
        if job.movie.exists():
            expected = {"inputs": [files[p][1] for p in job.clips], "sha256": digest(job.movie)}
            if json.loads(job.receipt.read_text()) != expected:
                raise ValueError(f"{job.key} 输入或成片已改变，拒绝覆盖")
            print(f"{job.key} 已校验，跳过", flush=True)
    return files


def transfer(job, files, proc, limit):
    sizes = [files[path][0] for path in job.clips]
    hashes = [files[path][1] for path in job.clips]
    request = {"sizes": sizes, "hashes": hashes, "limit": limit, "reserve": 20 * 1024**3}
    proc.stdin.write(json.dumps(request).encode() + b"\n")
    proc.stdin.flush()
    ready = proc.stdout.readline(512)
    if not ready.startswith(b"READY ") or not ready.endswith(b"\n"):
        raise RuntimeError("设备未就绪")
    missing = json.loads(ready[6:])
    if (not isinstance(missing, list)
            or any(type(i) is not int or not 0 <= i < len(hashes) for i in missing)
            or len({hashes[i] for i in missing}) != len(missing)):
        raise RuntimeError("设备请求了无效或重复的素材")
    print(f"{job.key} 发送 {len(missing)} 个素材，共 {sum(sizes[i] for i in missing)} 字节", flush=True)
    for i in missing:
        path, size = job.clips[i], sizes[i]
        content = hashlib.sha256()
        with path.open("rb") as source:
            while size:
                block = source.read(min(BLOCK, size))
                if not block:
                    raise RuntimeError("素材截断")
                proc.stdin.write(block)
                content.update(block)
                size -= len(block)
            if source.read(1) or content.hexdigest() != files[path][1]:
                raise RuntimeError("素材发生变化")
    proc.stdin.flush()
    header = json.loads(proc.stdout.readline(512))
    size = header["size"]
    if type(size) is not int or not 0 < size <= limit:
        raise RuntimeError("成片大小无效")
    folder = job.movie.parent.parent
    with tempfile.TemporaryDirectory(dir=folder) as tmp:
        stage = Path(tmp) / "result"
        stage.mkdir(mode=0o700)
        movie, receipt = stage / job.movie.name, stage / job.receipt.name
        result = hashlib.sha256()
        with movie.open("xb") as dest:
            while size:
                block = proc.stdout.read(min(BLOCK, size))
                if not block:
                    raise RuntimeError("成片传输中断")
                if shutil.disk_usage(folder).free < RESERVE + size + 16384:
                    raise RuntimeError("交付空间不足")
                dest.write(block)
                result.update(block)
                size -= len(block)
            dest.flush()
            os.fsync(dest.fileno())
        if result.hexdigest() != header["sha256"]:
            raise RuntimeError("成片校验失败")
        with receipt.open("x") as dest:
            json.dump({"inputs": hashes, "sha256": result.hexdigest()}, dest)
            dest.flush()
            os.fsync(dest.fileno())
        stage.rename(job.movie.parent)
        fd = os.open(folder, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
    proc.stdin.write(b"ACK\n")
    proc.stdin.flush()


class Node:
    def __init__(self, host, worker):
        self.command = ["ssh", "-T", "-oBatchMode=yes", "-oStrictHostKeyChecking=yes",
                        "-oConnectTimeout=10", host, "/opt/homebrew/bin/python3 -u -c " + shlex.quote(worker)]
        self.proc = None

    def render(self, job, files, limit):
        if self.proc is None:
            self.proc = subprocess.Popen(self.command, stdin=subprocess.PIPE, stdout=subprocess.PIPE)
        watchdog = threading.Timer(900, self.proc.kill)
        watchdog.start()
        try:
            transfer(job, files, self.proc, limit)
        except Exception:
            self.close()
            raise
        finally:
            watchdog.cancel()

    def close(self):
        if self.proc is None:
            return
        proc, self.proc = self.proc, None
        with proc:
            try:
                proc.stdin.close()
                if proc.wait(timeout=15):
                    print(f"设备进程退出码 {proc.returncode}", file=sys.stderr)
            except (BrokenPipeError, subprocess.TimeoutExpired):
                proc.kill()


def dispatch(batch):
    folder = Path(batch["output"])
    hosts = batch["hosts"]
    budget = batch["budget"]
    limit_mib = batch.get("limitMiB", MAX_LIMIT_MIB)
    if type(limit_mib) is not int or not 1 <= limit_mib <= MAX_LIMIT_MIB:
        raise ValueError(f"limitMiB 必须为 1 到 {MAX_LIMIT_MIB} 的整数")
    limit = limit_mib * MIB
    if (not folder.is_absolute() or not folder.is_dir() or type(budget) is not int
            or budget < 0 or not hosts or len(set(hosts)) != len(hosts)
            or not set(hosts) <= {"xian-m4", "xian-m1"}):
        raise ValueError("请检查输出目录、预算及设备")
    lock = os.open(folder, os.O_RDONLY | os.O_DIRECTORY)
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        jobs = plan(batch, folder)
        pending = [job for job in jobs if not job.movie.exists()]
        capacity(folder, len(pending), budget, limit)
        files = inputs(jobs)
        if not pending:
            return
        worker = Path(__file__).with_name("worker.py").read_text()
        pending.reverse()
        available = hosts.copy()
        running = {}
        uncertain = []
        with ExitStack() as sessions, ThreadPoolExecutor(max_workers=len(hosts)) as pool:
            nodes = {host: Node(host, worker) for host in hosts}
            for node in nodes.values():
                sessions.callback(node.close)
            while running or (available and pending):
                while available and pending:
                    host, job = available.pop(0), pending.pop()
                    print(f"{host} 开始 {job.key}", flush=True)
                    running[pool.submit(nodes[host].render, job, files, limit)] = host, job
                finished, _ = wait(running, return_when=FIRST_COMPLETED)
                for future in finished:
                    host, job = running.pop(future)
                    try:
                        future.result()
                    except Exception as error:
                        print(f"{host} {job.key} 暂停 {error}", file=sys.stderr)
                        if job.movie.exists() or job.receipt.exists():
                            uncertain.append(job)
                        else:
                            pending.append(job)
                    else:
                        print(f"{host} 完成 {job.key}", flush=True)
                        available.append(host)
        if pending or uncertain:
            raise RuntimeError(f"尚有 {len(pending) + len(uncertain)} 条待确认，请检查设备后重跑")
    finally:
        os.close(lock)


if __name__ == "__main__":
    try:
        dispatch(json.loads(Path(sys.argv[1]).read_text()))
    except (IndexError, KeyError, TypeError, ValueError, OSError, RuntimeError) as error:
        sys.exit(f"混剪停止 {error}")
