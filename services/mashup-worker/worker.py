"""Render MP4s sequentially with a private, session-scoped input cache."""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import resource
import shutil
import signal
import subprocess
import sys
import stat
import uuid

MIB = 1024**2
MIN_RESERVE = 20 * 1024**3
MOV = ["-protocol_whitelist", "file", "-f", "mov"]


def request(header):
    sizes, limit, reserve = header["sizes"], header["limit"], header["reserve"]
    if (not isinstance(sizes, list) or not 2 <= len(sizes) <= 15
            or any(type(n) is not int or not 0 < n <= 100 * MIB for n in sizes)
            or type(limit) is not int or not 0 < limit <= 200 * MIB
            or type(reserve) is not int or reserve < 0):
        raise ValueError("混剪参数超出范围")
    reserve = max(reserve, MIN_RESERVE)
    hashes = header.get("hashes")
    if (not isinstance(hashes, list) or len(hashes) != len(sizes)
            or any(not re.fullmatch("[a-f0-9]{64}", key) for key in hashes)
            or len(set(zip(hashes, sizes))) != len(set(hashes))):
        raise ValueError("素材摘要无效")
    return sizes, hashes, limit, reserve


def require_space(directory, needed):
    missing = needed - shutil.disk_usage(directory).free
    if missing > 0:
        raise ValueError(f"工作节点空间不足，至少还需 {(missing + MIB - 1) // MIB} MiB")


def probe(path):
    result = subprocess.check_output([
        "ffprobe", "-v", "error", *MOV, "-show_entries",
        "stream=codec_name,codec_type,width,height,duration", "-of", "json", str(path)
    ], stdin=subprocess.DEVNULL, timeout=20)
    streams = json.loads(result)["streams"]
    video, = [s for s in streams if s["codec_type"] == "video"]
    audio = next((s for s in streams if s["codec_type"] == "audio"), None)
    duration = float(video["duration"])
    if not 0 < duration <= 1800:
        raise ValueError("视频时长无效")
    return video, audio, duration


def render(paths, output, limit):
    inputs, filters, pairs = [], [], []
    expected = 0
    for i, path in enumerate(paths):
        _, audio, duration = probe(path)
        expected += duration
        inputs.extend([*MOV, "-i", str(path)])
        filters.append(f"[{i}:v:0]setpts=PTS-STARTPTS,scale=1080:1920:force_original_aspect_ratio=decrease:"
                       f"force_divisible_by=2,pad=1080:1920:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p[v{i}]")
        sound = f"[{i}:a:0]aresample=48000,aformat=channel_layouts=stereo,apad" if audio else "anullsrc=r=48000:cl=stereo"
        filters.append(f"{sound},atrim=duration={duration},asetpts=PTS-STARTPTS[a{i}]")
        pairs.append(f"[v{i}][a{i}]")
    filters.append("".join(pairs) + f"concat=n={len(paths)}:v=1:a=1[v][a]")
    codec = ["h264_videotoolbox", "-allow_sw", "0"] if sys.platform == "darwin" else ["libx264", "-preset", "veryfast"]
    # FFmpeg -fs can return success for a truncated movie. Fail writes at the OS boundary.
    def cap_output():
        resource.setrlimit(resource.RLIMIT_FSIZE, (limit, limit))

    subprocess.run([
        "ffmpeg", "-nostdin", "-v", "error", "-xerror", *inputs,
        "-filter_complex", ";".join(filters), "-map", "[v]", "-map", "[a]",
        "-c:v", *codec, "-b:v", "8M", "-c:a", "aac", "-b:a", "160k",
        str(output)
    ], check=True, timeout=600, preexec_fn=cap_output)
    if not 0 < output.stat().st_size <= limit:
        raise ValueError("成片大小超出限制")
    video, audio, duration = probe(output)
    if (video["codec_name"] != "h264" or (video["width"], video["height"]) != (1080, 1920)
            or not audio or audio["codec_name"] != "aac"
            or abs(duration - expected) > 0.1 + len(paths) / 30
            or abs(float(audio["duration"]) - duration) > 0.25):
        raise ValueError("成片格式或时长异常")


def trim(directory, cache, needed, pinned=()):
    cap = 256 if shutil.disk_usage(directory).free < 30 * 1024**3 else 1024
    total = sum(path.stat().st_size for path in cache.values())
    for key in list(cache):
        if total <= cap * MIB and len(cache) <= 256 and shutil.disk_usage(directory).free >= needed:
            break
        if key not in pinned:
            path = cache.pop(key)
            total -= path.stat().st_size
            path.unlink()


def generate(directory, cache, sizes, hashes, limit, reserve):
    source = sys.stdin.buffer
    wanted = {}
    for index, key in enumerate(hashes):
        if key in cache:
            path = cache.pop(key)
            if path.stat().st_size != sizes[index]:
                raise ValueError("缓存大小不匹配")
            cache[key] = path
        else:
            wanted.setdefault(key, index)
    remaining = sum(sizes[i] for i in wanted.values()) + limit + 4 * MIB
    trim(directory, cache, reserve + remaining, hashes)
    require_space(directory, reserve + remaining)
    print("READY", json.dumps(list(wanted.values()), separators=(",", ":")), flush=True)
    for key, index in wanted.items():
        size = sizes[index]
        path = directory / f"{key}.mp4"
        digest = hashlib.sha256()
        with path.open("xb") as clip:
            while size:
                require_space(directory, reserve + remaining)
                data = source.read(min(size, MIB))
                if not data:
                    raise ValueError("素材传输中断")
                clip.write(data)
                digest.update(data)
                size -= len(data)
                remaining -= len(data)
        if digest.hexdigest() != key:
            raise ValueError("素材摘要不匹配")
        cache[key] = path
    require_space(directory, reserve + remaining)
    output = directory / "result.mp4"
    render([cache[key] for key in hashes], output, limit)
    trim(directory, cache, reserve)
    return output


def file_digest(path):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(MIB), b""):
            digest.update(chunk)
    return digest.hexdigest()


# Store the receipt on the same inode so a crash cannot split it from the movie.
ATTRIBUTE = "user.zenithjoy.mashup"


def sync_directory(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def publish(path, target, hashes):
    receipt = json.dumps([target.stem, hashes, file_digest(path)])
    if sys.platform == "darwin":
        subprocess.run(["/usr/bin/xattr", "-w", ATTRIBUTE, receipt, str(path)], check=True, timeout=10)
    else:
        os.setxattr(path, ATTRIBUTE, receipt.encode())
    with path.open("rb") as stream:
        os.fsync(stream.fileno())
    os.link(path, target)
    sync_directory(target.parent)
    path.unlink()


def verify(target, hashes):
    if sys.platform == "darwin":
        receipt = subprocess.check_output(["/usr/bin/xattr", "-p", ATTRIBUTE, str(target)], timeout=10)
    else:
        receipt = os.getxattr(target, ATTRIBUTE)
    ticket, inputs, digest = json.loads(receipt)
    if ticket != target.stem or (hashes is not None and hashes != inputs) or file_digest(target) != digest:
        raise ValueError("待回传成片校验失败")
    return digest


def pending_status(pending):
    sizes = [movie.lstat().st_size for movie in pending.glob("*.mp4")]
    return {"pending": len(sizes), "pendingBytes": sum(sizes)}


def run(directory, pending, cache, line):
    header = json.loads(line)
    delivered = "delivered" in header
    if not delivered:
        sizes, hashes, limit, reserve = request(header)
    ticket = header["ticket"]
    if not re.fullmatch("[a-f0-9]{64}", ticket):
        raise ValueError("任务标识无效")
    target = pending / f"{ticket}.mp4"
    exists = os.path.lexists(target)
    if exists and not stat.S_ISREG(target.lstat().st_mode):
        raise ValueError("待回传路径异常")
    if delivered:
        digest = header["delivered"]
        if not re.fullmatch("[a-f0-9]{64}", digest) or (exists and verify(target, None) != digest):
            raise ValueError("交付凭证与成片不符")
    else:
        if not exists:
            if pending_status(pending)["pendingBytes"] + limit > 1024 * MIB:
                raise ValueError("待回传空间不足，请先确认已有成片")
            output = generate(directory, cache, sizes, hashes, limit, reserve)
            publish(output, target, hashes)
        digest = verify(target, hashes)
        size = target.stat().st_size
        if size > limit:
            raise ValueError("待回传成片超出大小上限")
        if exists:
            print("READY []", flush=True)
        print(json.dumps({"size": size, "sha256": digest}), flush=True)
        with target.open("rb") as result:
            shutil.copyfileobj(result, sys.stdout.buffer, MIB)
        sys.stdout.buffer.flush()
        signal.alarm(60)
        if sys.stdin.buffer.readline(80) != f"ACK {digest}\n".encode():
            raise ValueError("未收到正确交付确认")
    if not delivered or exists:
        target.unlink()
        sync_directory(pending)
    print("CLEAN", flush=True)


def private_directory(path):
    path.mkdir(mode=0o700, exist_ok=True)
    info = path.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise ValueError("混剪目录不私有或存在链接")
    return path


def remove_session(path):
    info = path.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        return False
    marker = path / ".owner"
    files = list(path.iterdir())
    if marker not in files or any(not stat.S_ISREG(f.lstat().st_mode) or
            (f != marker and not re.fullmatch(r"(result|[a-f0-9]{64})\.mp4", f.name)) for f in files):
        return False
    if marker.stat().st_size != len(path.name) or marker.read_bytes() != path.name.encode():
        return False
    for item in files:
        if item != marker:
            item.unlink()
    marker.unlink()
    path.rmdir()
    return True


def serve():
    root = private_directory(Path.home() / ".zenithjoy-mashup")
    pending = private_directory(root / "pending")
    swept = sum(remove_session(d) for d in root.iterdir() if re.fullmatch("session-[a-f0-9]{32}", d.name))
    if sys.argv[1:] == ["--sweep"]:
        print(json.dumps(dict(pending_status(pending), swept=swept)))
        return
    directory = root / ("session-" + uuid.uuid4().hex)
    directory.mkdir(mode=0o700)
    (directory / ".owner").write_bytes(directory.name.encode())
    cache = {}
    try:
        while True:
            signal.alarm(1200)
            line = sys.stdin.buffer.readline(4096)
            if not line:
                break
            signal.alarm(1200)
            run(directory, pending, cache, line)
    finally:
        signal.alarm(0)
        remove_session(directory)


def interrupt(signum, frame):
    raise InterruptedError(f"任务中断 {signum}")


if __name__ == "__main__":
    if sys.platform == "darwin":
        os.environ["PATH"] = "/opt/homebrew/bin:" + os.environ["PATH"]
    for sig in (signal.SIGHUP, signal.SIGTERM, signal.SIGALRM):
        signal.signal(sig, interrupt)
    signal.alarm(1200)
    try:
        os.umask(0o077)
        fd = os.open(Path.home() / ".zenithjoy-mashup.lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
        with os.fdopen(fd, "r+") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            serve()
    except subprocess.CalledProcessError as error:
        if error.returncode == -signal.SIGXFSZ:
            sys.exit("混剪停止，成片超出大小上限")
        sys.exit(f"媒体处理失败，{error.cmd[0]} 返回 {error.returncode}")
    except subprocess.TimeoutExpired:
        sys.exit("媒体处理超时")
    except (ValueError, OSError, KeyError, TypeError) as error:
        sys.exit(f"混剪失败，{error}")
