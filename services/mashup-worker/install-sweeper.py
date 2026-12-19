"""Install or remove the current user's hourly mashup maintenance job."""
import argparse
import fcntl
import hashlib
import os
from pathlib import Path
import plistlib
import stat
import subprocess
import sys
import tempfile

LABEL = "media.zenjoy.mashup-sweep"
DOMAIN = f"gui/{os.getuid()}"
HOME = Path.home()
ROOT = HOME / "Library/Application Support/ZenithJoyMashup"
PROGRAM = ROOT / "worker.py"
AGENT = HOME / "Library/LaunchAgents" / (LABEL + ".plist")
PLIST = plistlib.dumps({
    "Label": LABEL,
    "ProgramArguments": ["/opt/homebrew/bin/python3", "-B", str(PROGRAM), "--sweep"],
    "RunAtLoad": True,
    "StartInterval": 3600,
})


def managed(source):
    return f"# {LABEL} {hashlib.sha256(source).hexdigest()}\n".encode() + source


def current(path):
    try:
        info = path.lstat()
    except FileNotFoundError:
        return None
    if stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid() and info.st_nlink == 1:
        content = path.read_bytes()
        expected = PLIST if path == AGENT else managed(content.partition(b"\n")[2])
        if content == expected:
            return content
    sys.exit(f"拒绝更改非托管文件 {path}")


def write(path, old, data):
    if old == data:
        return
    with tempfile.TemporaryDirectory(dir=path.parent) as tmp:
        staged = Path(tmp) / path.name
        staged.write_bytes(data)
        if old is None:
            os.link(staged, path)
        elif current(path) == old:
            staged.replace(path)
        else:
            sys.exit(f"文件已变化 {path}")


def configure(remove):
    for parent in (ROOT, AGENT.parent):
        for folder in (HOME / "Library", parent.parent, parent):
            if not remove:
                folder.mkdir(mode=0o700, exist_ok=True)
            if folder.is_symlink() or (folder.exists() and folder.stat().st_uid != os.getuid()):
                sys.exit(f"拒绝使用非本人目录或软链 {folder}")
    old, plist = current(PROGRAM), current(AGENT)
    target = f"{DOMAIN}/{LABEL}"
    state = subprocess.run(["launchctl", "print", target], text=True, capture_output=True)
    loaded = state.returncode == 0
    if loaded and (not plist or f"path = {AGENT}" not in {line.strip() for line in state.stdout.splitlines()}):
        sys.exit("已有其他同名任务")
    if remove:
        if loaded:
            subprocess.run(["launchctl", "bootout", target], check=True)
        for path in (AGENT, PROGRAM):
            if current(path) is not None:
                path.unlink()
        return
    source = Path(__file__).with_name("worker.py").read_bytes()
    if b"--sweep" not in source:
        sys.exit("worker.py 未提供 --sweep")
    write(PROGRAM, old, managed(source))
    write(AGENT, plist, PLIST)
    if not loaded:
        subprocess.run(["launchctl", "bootstrap", DOMAIN, str(AGENT)], check=True)
    print(f"launchctl print {target}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--uninstall", action="store_true")
    args = parser.parse_args()
    if sys.platform != "darwin" or os.getuid() == 0:
        sys.exit("请以 macOS 登录用户运行")
    os.umask(0o077)
    fd = os.open(HOME, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        configure(args.uninstall)
    finally:
        os.close(fd)
