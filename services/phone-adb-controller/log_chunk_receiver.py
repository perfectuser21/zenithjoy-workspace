"""本地日志分块接收存储：不提供网络服务，也不推断旧流切换位置。"""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import uuid
from contextlib import contextmanager


_HOSTS = {'xian-m1', 'xian-m4'}
_SOURCES = {'harvest-cron.log', 'outreach.log'}
_GENERATION = re.compile(r'[A-Za-z0-9_-]{1,64}\Z')
_CHUNK = re.compile(r'(\d{20})-(\d{20})-([a-f0-9]{64})\.chunk\Z')
_DIGEST = re.compile(r'[a-f0-9]{64}\Z')
_MAX_OFFSET = 2**63 - 1
_MAX_BYTES = 4 * 1024 * 1024
_DIR_FLAGS = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
_TEMPORARY = re.compile(r'\.tmp-[a-f0-9]{32}\Z')


def _offset(value):
    if type(value) is not int or not 0 <= value <= _MAX_OFFSET:
        raise ValueError('无效字节位置')
    return value


def _identity(host, source, generation):
    if not isinstance(host, str) or not isinstance(source, str) or host not in _HOSTS or source not in _SOURCES or not isinstance(generation, str) or not _GENERATION.fullmatch(generation):
        raise ValueError('无效日志来源身份')
    return host, source, generation


def _stamp(info):
    return (os.getpid(), info.st_dev, info.st_ino, info.st_nlink, info.st_uid, info.st_gid,
            info.st_mode, info.st_size, info.st_mtime_ns, info.st_ctime_ns)


def _regular(directory, name, maximum, *, checked=None):
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW, dir_fd=directory)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink not in (1, 2) or info.st_size > maximum:
            raise ValueError('存储对象不是受限普通文件')
        if info.st_nlink == 2:
            # 链接发布后、清理临时名之前可能中断。只允许存在唯一的
            # 本目录临时别名指向同一 inode；不删除别名或任何未知对象。
            aliases = []
            for candidate in os.listdir(directory):
                if not _TEMPORARY.fullmatch(candidate):
                    continue
                try:
                    alias = os.stat(candidate, dir_fd=directory, follow_symlinks=False)
                except FileNotFoundError:
                    raise ValueError('恢复期间临时对象变化')
                if (alias.st_dev, alias.st_ino) == (info.st_dev, info.st_ino):
                    if not stat.S_ISREG(alias.st_mode) or alias.st_nlink != 2:
                        raise ValueError('临时对象身份不符')
                    aliases.append(candidate)
            if len(aliases) != 1:
                raise ValueError('无法确认唯一临时别名')
            # 先同步文件和目录；任一同步失败不得返回可确认内容。
            os.fsync(fd)
            os.fsync(directory)
        # 链接恢复、显式回读、请求中的目标块总是读取实际字节。
        cached = (info.st_nlink == 1 and info.st_ctime_ns % 1_000_000_000 != 0
                  and checked is not None and checked.get(name) == _stamp(info))
        data = bytearray()
        while not cached and len(data) <= maximum:
            block = os.read(fd, min(65536, maximum + 1 - len(data)))
            if not block:
                break
            data.extend(block)
        if len(data) > maximum:
            raise ValueError('存储对象超过限制')
        after = os.fstat(fd)
        entry = os.stat(name, dir_fd=directory, follow_symlinks=False)
        if not stat.S_ISREG(entry.st_mode) or _stamp(info) != _stamp(after) or _stamp(after) != _stamp(entry):
            raise ValueError('读取期间存储对象发生变化')
        if checked is None:
            return bytes(data)
        return (None if cached else bytes(data)), _stamp(info)
    finally:
        os.close(fd)


def _publish(directory, name, data):
    """先落临时文件并同步，再以不可覆盖方式发布并同步目录。"""
    temporary = '.tmp-' + uuid.uuid4().hex
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=directory)
    try:
        remaining = memoryview(data)
        while remaining:
            written = os.write(fd, remaining)
            if written <= 0:
                raise OSError('写入未推进')
            remaining = remaining[written:]
        os.fsync(fd)
    finally:
        os.close(fd)
    try:
        os.link(temporary, name, src_dir_fd=directory, dst_dir_fd=directory, follow_symlinks=False)
        os.unlink(temporary, dir_fd=directory)
        os.fsync(directory)
    except BaseException:
        # 中断时可保留临时文件；它从不作为已确认的块。
        raise


class LogChunkReceiver:
    """按冻结起点维护不可变分块；调用者负责证明起点及运输身份。"""

    def __init__(self, root):
        self._verified = {}
        self.root = Path(root)
        info = self.root.lstat()
        if stat.S_ISLNK(info.st_mode) or not stat.S_ISDIR(info.st_mode):
            raise ValueError('接收根必须是真实目录')
        if info.st_uid != os.getuid() or info.st_mode & 0o022:
            raise ValueError('接收根必须由当前用户独占写入')
        # 接收根及其父级由部署者提供并保护；每次操作重新打开并验证它。
        fd = os.open(self.root, _DIR_FLAGS)
        try:
            opened = os.fstat(fd)
            if (opened.st_dev, opened.st_ino) != (info.st_dev, info.st_ino):
                raise ValueError('接收根身份漂移')
            self._root_identity = (opened.st_dev, opened.st_ino)
        finally:
            os.close(fd)

    @contextmanager
    def _stream(self, host, source, generation, create=False):
        parts = _identity(host, source, generation)
        root = os.open(self.root, _DIR_FLAGS)
        opened = [root]
        lock = None
        try:
            info = os.fstat(root)
            if (info.st_dev, info.st_ino) != self._root_identity or info.st_uid != os.getuid() or info.st_mode & 0o022:
                raise ValueError('接收根身份或权限漂移')
            lock = os.open('.receiver.lock', os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600, dir_fd=root)
            info = os.fstat(lock)
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                raise ValueError('接收锁不是普通文件')
            fcntl.flock(lock, fcntl.LOCK_EX)
            directory = root
            for part in parts:
                if create:
                    try:
                        os.mkdir(part, 0o700, dir_fd=directory)
                        os.fsync(directory)
                    except FileExistsError:
                        pass
                try:
                    child = os.open(part, _DIR_FLAGS, dir_fd=directory)
                except FileNotFoundError as error:
                    raise ValueError('日志来源尚未初始化') from error
                opened.append(child)
                directory = child
            yield directory
        finally:
            if lock is not None:
                fcntl.flock(lock, fcntl.LOCK_UN)
                os.close(lock)
            for fd in reversed(opened):
                os.close(fd)

    def _scan(self, directory, *, collect=False, expected=None):
        try:
            raw = _regular(directory, 'start.json', 1024)
            initial = json.loads(raw)
            if not isinstance(initial, dict) or set(initial) != {'start_offset'}:
                raise ValueError('初始位置记录无效')
            cursor = _offset(initial['start_offset'])
        except FileNotFoundError as error:
            raise ValueError('日志来源尚未初始化') from error
        entries = []
        found = False
        for name in sorted(os.listdir(directory)):
            if name == 'start.json' or re.fullmatch(r'\.tmp-[a-f0-9]{32}', name):
                continue
            match = _CHUNK.fullmatch(name)
            if not match:
                raise ValueError('存在未知接收对象')
            start, end, digest = int(match[1]), int(match[2]), match[3]
            _offset(start)
            _offset(end)
            if start != cursor or end <= start:
                raise ValueError('已接收块不连续或摘要不符')
            fresh = collect or (expected is not None and expected[:3] == (start, end, digest))
            data, version = _regular(directory, name, _MAX_BYTES, checked={} if fresh else self._verified)
            if data is None:
                cursor = end
                continue
            if end != start + len(data) or not data or hashlib.sha256(data).hexdigest() != digest:
                raise ValueError('已接收块不连续或摘要不符')
            try:
                data.decode('utf-8')
            except UnicodeDecodeError as error:
                raise ValueError('已接收块不是有效 UTF-8') from error
            if not data.endswith(b'\n'):
                raise ValueError('已接收块不含完整行')
            # 缓存不持久化且不保存原文。只有完整校验通过后才登记版本。
            # 顺序扫描时固定保留前缀，避免超容量后逐项淘汰导致整轮失效。
            if name in self._verified or len(self._verified) < 8192:
                self._verified[name] = version
            if expected == (start, end, digest, data):
                found = True
            if collect:
                entries.append(data)
            cursor = end
        return initial['start_offset'], cursor, entries, found

    def initialize(self, host, source, generation, start_offset):
        start_offset = _offset(start_offset)
        with self._stream(host, source, generation, create=True) as directory:
            try:
                initial, _, _, _ = self._scan(directory)
            except ValueError as error:
                if str(error) != '日志来源尚未初始化':
                    raise
                if any(not re.fullmatch(r'\.tmp-[a-f0-9]{32}', n) for n in os.listdir(directory)):
                    raise ValueError('初始化目录已有未知对象')
                _publish(directory, 'start.json', json.dumps({'start_offset': start_offset}, separators=(',', ':')).encode())
                initial, _, _, _ = self._scan(directory)
            if initial != start_offset:
                raise ValueError('冻结起点不一致')
            os.fsync(directory)
            return {'start_offset': initial}

    def accept(self, host, source, generation, start_offset, data, sha256):
        start_offset = _offset(start_offset)
        if not isinstance(data, bytes) or not data or len(data) > _MAX_BYTES or not data.endswith(b'\n'):
            raise ValueError('日志块必须为受限的完整行')
        try:
            data.decode('utf-8')
        except UnicodeDecodeError as error:
            raise ValueError('日志块不是有效 UTF-8') from error
        if not isinstance(sha256, str) or not _DIGEST.fullmatch(sha256) or hashlib.sha256(data).hexdigest() != sha256:
            raise ValueError('日志块摘要不符')
        end = _offset(start_offset + len(data))
        with self._stream(host, source, generation) as directory:
            expected = (start_offset, end, sha256, data)
            _, cursor, _, found = self._scan(directory, expected=expected)
            if start_offset < cursor:
                if not found:
                    raise ValueError('重试内容或范围冲突')
                # 之前的进程可能在发布名称后、同步目录前中断；重试也要补同步。
                os.fsync(directory)
            elif start_offset != cursor:
                raise ValueError('日志块有缺口')
            else:
                name = f'{start_offset:020d}-{end:020d}-{sha256}.chunk'
                _publish(directory, name, data)
                _, confirmed, _, found = self._scan(directory, expected=expected)
                if confirmed != end or not found:
                    raise RuntimeError('持久块读回失败')
            return {'host': host, 'source': source, 'generation': generation,
                    'start_offset': start_offset, 'end_offset': end, 'sha256': sha256}

    def read_chunks(self, host, source, generation):
        with self._stream(host, source, generation) as directory:
            return self._scan(directory, collect=True)[2]
