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
    assignment: Path
    scope: tuple

    def ticket(self, hashes):
        identity = [1, *self.scope, self.key, hashes]
        return hashlib.sha256(json.dumps(identity, separators=(",", ":")).encode()).hexdigest()


def sync_dir(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def write_record(path, record):
    with tempfile.TemporaryDirectory(dir=path.parent) as tmp:
        stage = Path(tmp) / "metadata"
        with stage.open("x") as dest:
            json.dump(record, dest)
            dest.flush()
            os.fsync(dest.fileno())
        stage.replace(path)
        sync_dir(path.parent)


def identifier(value):
    return isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9_-]{1,80}", value)


def checked_root(path):
    if not path.is_absolute() or ".." in path.parts or path.is_symlink() or not path.is_dir():
        raise ValueError(f"根目录无效 {path}")
    return path.resolve(strict=True)


def output_folder(batch, root):
    if batch["site"] not in ("hk", "hz") or not all(identifier(batch[k]) for k in ("account", "batch")):
        raise ValueError("站点、账号或批次无效")
    for key in ("site", "account", "batch"):
        child = root / batch[key]
        if child.is_symlink():
            raise ValueError(f"拒绝软链 {child}")
        if not child.exists():
            child.mkdir(mode=0o700)
            sync_dir(root)
        if not child.is_dir() or child.name not in os.listdir(root):
            raise ValueError(f"目标路径冲突 {child}")
        root = child
    return root


def plan(batch, folder):
    if not isinstance(batch["jobs"], list) or not batch["jobs"]:
        raise ValueError("混剪任务不能为空")
    declared = Path(batch["inputRoot"])
    input_root = checked_root(declared)
    scope = (batch["site"], batch["account"], batch["batch"])
    jobs = {}
    for entry in batch["jobs"]:
        key = entry["id"]
        if not isinstance(entry["clips"], list):
            raise ValueError("素材列表无效")
        paths = tuple(map(Path, entry["clips"]))
        if (not identifier(key) or key.lower() in jobs
                or not 2 <= len(paths) <= 15 or not all(p.is_absolute() for p in paths)):
            raise ValueError("无效的组合、路径或重复编号")
        for path in paths:
            if declared not in path.parents or ".." in path.parts:
                raise ValueError(f"素材越界 {path}")
            current = input_root
            for part in path.relative_to(declared).parts:
                current /= part
                if current.is_symlink():
                    raise ValueError(f"拒绝素材软链 {path}")
            if path.resolve() != current:
                raise ValueError(f"素材路径变更 {path}")
        jobs[key.lower()] = Job(key, paths, folder / key / "video.mp4", folder / key / "receipt.json",
                                folder / (".assigned-" + key + ".json"), scope)
    for job in jobs.values():
        destination = job.movie.parent
        if destination.is_symlink() or (destination.exists() and not destination.is_dir()):
            raise ValueError(f"目标路径冲突 {destination}")
        for path in (job.movie, job.receipt, job.assignment):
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
    files, owners = {}, {}
    for job in jobs:
        for path in job.clips:
            if path in files:
                continue
            if not path.is_file() or not 0 < path.stat().st_size <= 100 * MIB:
                raise ValueError(f"无效素材 {path}")
            files[path] = (path.stat().st_size, digest(path))
        hashes = [files[p][1] for p in job.clips]
        ticket = job.ticket(hashes)
        if job.assignment.exists():
            assignment = json.loads(job.assignment.read_text())
            if assignment["ticket"] != ticket:
                raise ValueError(f"{job.key} 仍有另一任务待交付，拒绝覆盖")
            owners[job] = assignment["host"]
        if job.movie.exists():
            record = json.loads(job.receipt.read_text())
            if (record["ticket"] != ticket or record["inputs"] != hashes or type(record["clean"]) is not bool
                    or record["host"] not in ("xian-m4", "xian-m1") or record["sha256"] != digest(job.movie)
                    or owners.get(job, record["host"]) != record["host"]):
                raise ValueError(f"{job.key} 输入或成片已改变，拒绝覆盖")
            if record["clean"]:
                owners.pop(job, None)
                print(f"{job.key} 已校验，跳过", flush=True)
            else:
                owners[job] = record["host"]
    return files, owners


def confirm(job, record, proc, resume):
    if digest(job.movie) != record["sha256"]:
        raise RuntimeError("成片读盘校验失败")
    sync_dir(job.movie.parent)
    sync_dir(job.movie.parent.parent)
    if resume:
        message = json.dumps({"ticket": record["ticket"], "delivered": record["sha256"]})
    else:
        message = "ACK " + record["sha256"]
    proc.stdin.write(message.encode() + b"\n")
    proc.stdin.flush()
    if proc.stdout.readline(64) != b"CLEAN\n":
        raise RuntimeError("设备清理未确认")
    record["clean"] = True
    write_record(job.receipt, record)
    if job.assignment.exists():
        job.assignment.unlink()
        sync_dir(job.assignment.parent)


def transfer(job, files, proc, limit, host):
    if job.movie.exists():
        confirm(job, json.loads(job.receipt.read_text()), proc, True)
        return
    sizes = [files[path][0] for path in job.clips]
    hashes = [files[path][1] for path in job.clips]
    ticket = job.ticket(hashes)
    request = {"ticket": ticket, "sizes": sizes, "hashes": hashes, "limit": limit, "reserve": 20 * 1024**3}
    proc.stdin.write(json.dumps(request).encode() + b"\n")
    proc.stdin.flush()
    ready = proc.stdout.readline(512)
    if not ready.startswith(b"READY ") or not ready.endswith(b"\n"):
        raise RuntimeError("设备未就绪")
    if not job.assignment.exists():
        write_record(job.assignment, {"ticket": ticket, "host": host})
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
        record = {"inputs": hashes, "sha256": result.hexdigest(), "host": host, "ticket": ticket, "clean": False}
        write_record(receipt, record)
        sync_dir(stage)
        stage.rename(job.movie.parent)
    confirm(job, record, proc, False)


class Node:
    def __init__(self, host, worker):
        self.host = host
        self.command = ["ssh", "-oServerAliveInterval=15", "-oServerAliveCountMax=3", "-T", "-oBatchMode=yes", "-oStrictHostKeyChecking=yes",
                        "-oConnectTimeout=10", host, "/opt/homebrew/bin/python3 -u -c " + shlex.quote(worker)]
        self.proc = None

    def render(self, job, files, limit):
        try:
            self.exchange(job, files, limit)
        except Exception:
            if not job.assignment.exists() or job.movie.exists():
                raise
            print(f"{self.host} 原机重试 {job.key}", flush=True)
            self.exchange(job, files, limit)

    def exchange(self, job, files, limit):
        if self.proc is None:
            self.proc = subprocess.Popen(self.command, stdin=subprocess.PIPE, stdout=subprocess.PIPE)
        watchdog = threading.Timer(900, self.proc.kill)
        watchdog.start()
        try:
            transfer(job, files, self.proc, limit, self.host)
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
    folder = checked_root(Path(batch["output"]))
    hosts = batch["hosts"]
    budget = batch["budget"]
    limit_mib = batch.get("limitMiB", MAX_LIMIT_MIB)
    if type(limit_mib) is not int or not 1 <= limit_mib <= MAX_LIMIT_MIB:
        raise ValueError(f"limitMiB 必须为 1 到 {MAX_LIMIT_MIB} 的整数")
    limit = limit_mib * MIB
    if (type(budget) is not int or budget < 0 or not isinstance(hosts, list)
            or not hosts or len(set(hosts)) != len(hosts)
            or not set(hosts) <= {"xian-m4", "xian-m1"}):
        raise ValueError("请检查输出目录、预算及设备")
    lock = os.open(folder, os.O_RDONLY | os.O_DIRECTORY)
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        folder = output_folder(batch, folder)
        jobs = plan(batch, folder)
        pending = [job for job in jobs if not job.movie.exists()]
        capacity(folder, len(pending), budget, limit)
        files, owners = inputs(jobs)
        if any(host not in hosts for host in owners.values()):
            raise ValueError("请启用原处理设备以恢复交付")
        pending.extend(job for job in owners if job.movie.exists())
        if not pending:
            return
        worker = Path(__file__).with_name("worker.py").read_text()
        pending.sort(key=lambda job: job not in owners)
        available = hosts.copy()
        running = {}
        uncertain = []
        with ExitStack() as sessions, ThreadPoolExecutor(max_workers=len(hosts)) as pool:
            nodes = {host: Node(host, worker) for host in hosts}
            for node in nodes.values():
                sessions.callback(node.close)
            while pending or running:
                for host in available.copy():
                    job = next((item for item in pending if owners.get(item, host) == host), None)
                    if job is None:
                        continue
                    available.remove(host)
                    pending.remove(job)
                    print(f"{host} 开始 {job.key}", flush=True)
                    running[pool.submit(nodes[host].render, job, files, limit)] = host, job
                if not running:
                    break
                finished, _ = wait(running, return_when=FIRST_COMPLETED)
                for future in finished:
                    host, job = running.pop(future)
                    try:
                        future.result()
                    except Exception as error:
                        print(f"{host} {job.key} 暂停 {error}", file=sys.stderr)
                        if job.movie.exists() or job.assignment.exists():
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
