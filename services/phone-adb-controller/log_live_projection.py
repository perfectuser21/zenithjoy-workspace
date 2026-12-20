"""按接收顺序写入监控日志。上层负责认证来源、冻结起点和停掉旧写入者。"""
import base64
from contextlib import contextmanager
import fcntl
import hashlib
import json
import os
import stat

from log_chunk_receiver import LogChunkReceiver, _identity, _offset, _DIR_FLAGS
from log_chunk_sender import _read_regular, _save


def _append(fd, data):
    view = memoryview(data)
    while view:
        n = os.write(fd, view)
        if n <= 0:
            raise OSError('日志写入未推进')
        view = view[n:]


def _digest(fd, size):
    digest = hashlib.sha256()
    pos = 0
    while pos < size:
        data = os.pread(fd, min(65536, size - pos), pos)
        if not data:
            raise ValueError('已确认的日志被截断')
        digest.update(data)
        pos += len(data)
    return digest.hexdigest()


class LiveProjection:
    def __init__(self, root, host, generation):
        _identity(host, 'harvest-cron.log', generation)
        self.receiver = LogChunkReceiver(root)
        self.host = host
        self.generation = generation
        self.name = host + '-live.log'
        self.state = '.' + host + '-projection.json'

    @contextmanager
    def _locked(self, create=False):
        root = os.open(self.receiver.root, _DIR_FLAGS)
        lock = fd = None
        try:
            info = os.fstat(root)
            if (info.st_dev, info.st_ino) != self.receiver._root_identity or info.st_mode & 0o022 or info.st_uid != os.getuid():
                raise ValueError('接收目录发生变化')
            flags = os.O_RDWR | os.O_NOFOLLOW | os.O_NONBLOCK
            lock = os.open(self.state + '.lock', flags | os.O_CREAT, 0o600, dir_fd=root)
            self._check_file(lock)
            fcntl.flock(lock, fcntl.LOCK_EX)
            fd = os.open(self.name, flags | os.O_APPEND | (os.O_CREAT if create else 0), 0o600, dir_fd=root)
            self._check_file(fd)
            yield root, fd
        finally:
            for f in (fd, lock, root):
                if f is not None:
                    os.close(f)

    @staticmethod
    def _check_file(fd):
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_uid != os.getuid() or info.st_mode & 0o022:
            raise ValueError('日志或锁文件身份不符')

    def _load(self, root, fd):
        state = json.loads(_read_regular(root, self.state, 6 * 1024 * 1024))
        info = os.fstat(fd)
        if (state['generation'] != self.generation or state['host'] != self.host
                or state['file'] != [info.st_dev, info.st_ino]
                or _digest(fd, _offset(state['size'])) != state['digest']):
            raise ValueError('日志文件或代次变化')
        if state['pending'] is None and info.st_size != state['size']:
            raise ValueError('存在未登记的日志写入')
        return state

    def initialize(self, starts):
        if not starts:
            raise ValueError('缺少起点')
        for source, offset in starts.items():
            _identity(self.host, source, self.generation)
            _offset(offset)
        with self._locked(True) as (root, fd):
            try:
                os.stat(self.state, dir_fd=root, follow_symlinks=False)
            except FileNotFoundError:
                info = os.fstat(fd)
                if info.st_size and os.pread(fd, 1, info.st_size - 1) != b'\n':
                    raise ValueError('已有日志尾行不完整')
                for source, offset in starts.items():
                    self.receiver.initialize(self.host, source, self.generation, offset)
                os.fsync(fd)
                _save(root, self.state, dict(host=self.host, generation=self.generation,
                      file=[info.st_dev, info.st_ino], size=info.st_size, digest=_digest(fd, info.st_size),
                      starts=starts, positions=starts.copy(), pending=None))
            state = self._load(root, fd)
            if starts != state['starts']:
                raise ValueError('起点不一致')
            self._finish(root, fd, state)

    def _finish(self, root, fd, state):
        pending = state['pending']
        if pending is None:
            return
        source, start, encoded, digest = pending
        data = base64.b64decode(encoded, validate=True)
        if start != state['positions'][source]:
            raise ValueError('待写入位置不一致')
        ack = self.receiver.accept(self.host, source, self.generation, start, data, digest)
        tag = ('[' + self.host + '] ').encode()
        output = tag + data[:-1].replace(b'\n', b'\n' + tag) + b'\n'
        size = state['size']
        written = os.fstat(fd).st_size - size
        if not 0 <= written <= len(output) or os.pread(fd, written, size) != output[:written]:
            raise ValueError('未完成的写入与预期不同')
        _append(fd, output[written:])
        os.fsync(fd)
        info = os.stat(self.name, dir_fd=root, follow_symlinks=False)
        if ([info.st_dev, info.st_ino] != state['file'] or info.st_size != size + len(output)
                or os.pread(fd, len(output), size) != output or _digest(fd, size) != state['digest']):
            raise ValueError('日志写入后校验失败')
        state.update(size=info.st_size, digest=_digest(fd, info.st_size), pending=None)
        state['positions'][source] = ack['end_offset']
        _save(root, self.state, state)
        return ack

    def accept(self, host, source, generation, start, data, digest):
        if host != self.host or generation != self.generation:
            raise ValueError('来源与绑定不符')
        with self._locked() as (root, fd):
            state = self._load(root, fd)
            self._finish(root, fd, state)
            if source not in state['positions'] or _offset(start) > state['positions'][source]:
                raise ValueError('未知来源或日志缺口')
            ack = self.receiver.accept(host, source, generation, start, data, digest)
            if ack['end_offset'] <= state['positions'][source]:
                return ack
            if start != state['positions'][source]:
                raise ValueError('日志范围重叠')
            state['pending'] = [source, start, base64.b64encode(data).decode(), digest]
            _save(root, self.state, state)
            return self._finish(root, fd, state)
