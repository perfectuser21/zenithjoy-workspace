#!/usr/bin/env -S python3 -I
"""在原生设备 guard 内为当前运行刷新已持有的本机锁。"""
import fcntl
import ipaddress
import json
import os
from pathlib import Path
import pwd
import re
import signal
import stat
import sys
import time
import uuid

TTL = 1800
# 原生动作要求剩余严格大于 1000 秒，提前 200 秒覆盖两轮漏报和调度抖动。
ACTION_BUDGET = 1000
RENEW_MARGIN = 200
FLAGS = os.O_NOFOLLOW | os.O_NONBLOCK


def check(valid):
    if not valid:
        raise ValueError()


def unique(items):
    result = dict(items)
    check(len(result) == len(items))
    return result


def request():
    data = sys.stdin.buffer.read(4097)
    check(len(data) <= 4096 and data.endswith(b'\n') and data.count(b'\n') == 1)
    value = json.loads(data.decode('utf-8'), object_pairs_hook=unique)
    check(set(value) == {'schema', 'task_id', 'run_id', 'device_name', 'valid_until_ms'})
    check(value['schema'] == 'resource-lease-tick/v1')
    for key in ('task_id', 'run_id'):
        identity = uuid.UUID(value[key])
        check(identity.int and str(identity) == value[key])
    check(type(value['valid_until_ms']) is int and value['valid_until_ms'] > time.time()*1000)
    serial = value['device_name']
    if ':' in serial:
        host, port = serial.split(':')
        check(str(ipaddress.IPv4Address(host)) == host)
        check(re.fullmatch('[1-9][0-9]{0,4}', port) and int(port) <= 65535)
    else:
        check(re.fullmatch(r'[a-zA-Z0-9._-]{1,80}', serial) and serial not in ('.', '..'))
    return value


def directory(path, private=False):
    info = path.lstat()
    check(stat.S_ISDIR(info.st_mode) and info.st_uid == os.geteuid())
    check(not info.st_mode & 0o022)
    if private:
        check(stat.S_IMODE(info.st_mode) == 0o700)


def regular(path, mode=os.O_RDONLY, limit=128, *, guard=False):
    fd = os.open(path, mode | FLAGS)
    try:
        info = os.fstat(fd)
        check(stat.S_ISREG(info.st_mode))
        if guard and info.st_nlink == 2:
            legacy = Path('/private/tmp/openclaw-phone/locks') / path.name
            check(os.path.samestat(info, legacy.lstat()))
        else:
            check(info.st_nlink == 1)
        check(info.st_uid == os.geteuid() and not info.st_mode & 0o022)
        check(info.st_size <= limit and os.path.samestat(info, path.lstat()))
        return os.fdopen(fd, 'rb' if mode == os.O_RDONLY else 'r+b', buffering=0)
    except BaseException:
        os.close(fd)
        raise


def read(path, limit=128):
    with regular(path, limit=limit) as file:
        data = file.read(limit + 1)
        check(len(data) <= limit)
        return data


def verified_root():
    home = Path(pwd.getpwuid(os.geteuid()).pw_dir)
    check(home.is_absolute() and home.resolve(strict=True) == home)
    root = home / '.local/share/zenithjoy/phone-locks'
    check(root.resolve(strict=True) == root)
    for parent in (home, home / '.local', home / '.local/share', root.parent):
        directory(parent)
    directory(root, private=True)
    marker = json.loads(read(root / '.migration-complete.json', 8192), object_pairs_hook=unique)
    check(marker['schema_version'] == 1 and marker['state'] == 'complete')
    check(marker['legacy_root'] == '/private/tmp/openclaw-phone/locks')
    check(re.fullmatch('[a-f0-9]{64}', marker['source_sha256']))
    return root


def missing(path):
    try:
        path.lstat()
    except FileNotFoundError:
        return True
    return False


def refresh(root, lock, serial, owner, until):
    directory(lock, private=True)
    check(missing(lock / 'standalone_quarantined'))
    claims = root / 'standalone-claims'
    directory(claims)
    directory(claims / serial)
    expected = (owner + '\n').encode()
    for path in (lock / 'owner', lock / 'standalone_review_required', claims / serial / owner):
        check(read(path) == expected)
    with regular(lock / 'acquired_at', os.O_RDWR) as stamp:
        old = stamp.read(129)
        check(re.fullmatch(rb'[1-9][0-9]{9}\n', old))
        now = time.time()
        remaining = int(old) + TTL - int(now)
        check(now*1000 < until and 0 < remaining <= TTL)
        if remaining > ACTION_BUDGET + RENEW_MARGIN:
            return 'held'
        data = f'{int(now)}\n'.encode()
        check(len(data) == len(old))
        check(os.pwrite(stamp.fileno(), data, 0) == len(data))
        os.fsync(stamp.fileno())
        check(read(lock / 'acquired_at') == data)
        return 'renewed'


def tick():
    value = request()
    root = verified_root()
    serial = value['device_name']
    lock = root / (serial + '.lock')
    guard = root / (serial + '.guard')
    if missing(guard) and missing(lock):
        return 'absent'
    with regular(guard, os.O_RDWR, guard=True) as file:
        fcntl.flock(file, fcntl.LOCK_EX | fcntl.LOCK_NB)
        check(os.path.samestat(os.fstat(file.fileno()), guard.lstat()))
        if missing(lock):
            return 'absent'
        return refresh(root, lock, serial, 'registered-' + value['run_id'], value['valid_until_ms'])


def timeout(*_):
    raise TimeoutError()


if __name__ == '__main__':
    signal.signal(signal.SIGALRM, timeout)
    signal.setitimer(signal.ITIMER_REAL, 2.5)
    try:
        check(len(sys.argv) == 1)
        status = tick()
    except Exception:
        status = 'review'
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
    print(json.dumps({'status':status}, separators=(',', ':')))
