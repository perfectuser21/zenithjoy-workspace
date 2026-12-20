"""本地可恢复日志发送器；不定义网络传输或旧流切换边界。"""
import base64
from contextlib import contextmanager
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import uuid

_HOSTS = {'xian-m1', 'xian-m4'}
_SOURCES = {'harvest-cron.log', 'outreach.log'}
_GENERATION = re.compile(r'[A-Za-z0-9_-]{1,64}\Z')
_MAX_BLOCK = 4 * 1024 * 1024
_MAX_OFFSET = 2**63 - 1
_DIR_FLAGS = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW


def _offset(value):
    if type(value) is not int or not 0 <= value <= _MAX_OFFSET:
        raise ValueError('无效字节位置')
    return value


def _prefix_hasher(fd, length):
    """按内容复核历史，仅供本次校验延展到新块，不跨轮复用。"""
    h = hashlib.sha256()
    at = 0
    while at < length:
        data = os.pread(fd, min(65536, length - at), at)
        if not data:
            raise ValueError('日志文件被截断')
        h.update(data)
        at += len(data)
    return h


def _prefix(fd, length):
    """独立核验初始化观察，始终重读。"""
    return _prefix_hasher(fd, length).hexdigest()


def _stamp(info):
    return (os.getpid(), info.st_dev, info.st_ino, info.st_nlink, info.st_uid, info.st_gid,
            info.st_mode, info.st_size, info.st_mtime_ns, info.st_ctime_ns)


def _read_regular(directory, name, maximum):
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW, dir_fd=directory)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > maximum:
            raise ValueError('状态文件不是受限普通文件')
        result = bytearray()
        while len(result) <= maximum:
            part = os.read(fd, min(65536, maximum + 1 - len(result)))
            if not part:
                break
            result.extend(part)
        if len(result) > maximum:
            raise ValueError('状态文件超出限制')
        return bytes(result)
    finally:
        os.close(fd)


def _save(directory, name, value):
    raw = json.dumps(value, sort_keys=True, separators=(',', ':')).encode('utf-8')
    temporary = '.sender-tmp-' + uuid.uuid4().hex
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=directory)
    try:
        remaining = memoryview(raw)
        while remaining:
            n = os.write(fd, remaining)
            if n <= 0:
                raise OSError('状态写入未推进')
            remaining = remaining[n:]
        os.fsync(fd)
    finally:
        os.close(fd)
    os.replace(temporary, name, src_dir_fd=directory, dst_dir_fd=directory)
    os.fsync(directory)


class LogChunkSender:
    """必须由调用者提供已证实起点及负责认证的传输回调。"""

    def __init__(self, source_path, state_dir, host, source_name, generation, deliver):
        if host not in _HOSTS or source_name not in _SOURCES or not isinstance(generation, str) or not _GENERATION.fullmatch(generation):
            raise ValueError('无效日志来源身份')
        if not callable(deliver):
            raise ValueError('缺少传输回调')
        self.source = Path(source_path)
        if self.source.name != source_name:
            raise ValueError('来源文件名称不符')
        self.root = Path(state_dir)
        info = self.root.lstat()
        if not stat.S_ISDIR(info.st_mode) or stat.S_ISLNK(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o022:
            raise ValueError('状态根必须为当前用户专有目录')
        self.root_identity = (info.st_dev, info.st_ino)
        self.identity = {'host': host, 'source': source_name, 'generation': generation}
        name = hashlib.sha256(json.dumps(self.identity, sort_keys=True).encode()).hexdigest()
        self.state_name = name + '.json'
        self.deliver = deliver

    @contextmanager
    def _locked(self):
        root = os.open(self.root, _DIR_FLAGS)
        lock = None
        try:
            info = os.fstat(root)
            if (info.st_dev, info.st_ino) != self.root_identity or info.st_uid != os.getuid() or info.st_mode & 0o022:
                raise ValueError('状态根身份或权限漂移')
            lock = os.open('.sender.lock', os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600, dir_fd=root)
            info = os.fstat(lock)
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                raise ValueError('发送锁不是普通文件')
            fcntl.flock(lock, fcntl.LOCK_EX)
            yield root
        finally:
            if lock is not None:
                fcntl.flock(lock, fcntl.LOCK_UN)
                os.close(lock)
            os.close(root)

    @contextmanager
    def _source(self):
        fd = os.open(self.source, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        try:
            info = os.fstat(fd)
            if not stat.S_ISREG(info.st_mode):
                raise ValueError('日志源不是普通文件')
            yield fd, info
        finally:
            os.close(fd)

    def _state(self, root):
        try:
            value = json.loads(_read_regular(root, self.state_name, 6 * 1024 * 1024))
        except FileNotFoundError as error:
            raise ValueError('发送起点尚未初始化') from error
        if not isinstance(value, dict) or value.get('schema') != 1 or value.get('identity') != self.identity:
            raise ValueError('发送状态身份不符')
        _offset(value.get('offset'))
        if type(value.get('device')) is not int or type(value.get('inode')) is not int or not re.fullmatch(r'[a-f0-9]{64}', value.get('prefix_sha256', '')):
            raise ValueError('发送状态无效')
        return value

    def _verify(self, fd, info, value):
        current = os.stat(self.source, follow_symlinks=False)
        if not stat.S_ISREG(current.st_mode) or (current.st_dev, current.st_ino) != (info.st_dev, info.st_ino) or (info.st_dev, info.st_ino) != (value['device'], value['inode']):
            raise ValueError('日志源身份变化')
        prefix = _prefix_hasher(fd, value['offset'])
        if prefix.hexdigest() != value['prefix_sha256']:
            raise ValueError('已确认日志前缀变化')
        return prefix

    def _verify_block(self, fd, info, value, data, message):
        prefix = self._verify(fd, info, value)
        if os.pread(fd, len(data), value['offset']) != data:
            raise ValueError(message)
        prefix.update(data)
        if prefix.hexdigest() != value['pending'].get('end_prefix_sha256'):
            raise ValueError(message)

    def initialize(self, offset):
        offset = _offset(offset)
        with self._locked() as root, self._source() as (fd, info):
            if info.st_size < offset or offset and os.pread(fd, 1, offset - 1) != b'\n':
                raise ValueError('起点不在完整日志行边界')
            try:
                previous = self._state(root)
            except ValueError as error:
                if str(error) != '发送起点尚未初始化':
                    raise
                value = {'schema': 1, 'identity': self.identity, 'start_offset': offset, 'offset': offset,
                         'device': info.st_dev, 'inode': info.st_ino, 'prefix_sha256': _prefix(fd, offset), 'pending': None}
                _save(root, self.state_name, value)
                return offset
            self._verify(fd, info, previous)
            if previous.get('start_offset') != offset:
                raise ValueError('冻结起点不一致')
            return offset

    def initialize_observed(self, observation, offset):
        """Bind an explicit start to a local source observation.

        The caller must independently establish that the selected start is safe.
        This only verifies the observed local source; host and generation are
        declarations, not authenticated identity or remote delivery evidence.
        """
        offset = _offset(offset)
        fields = {'host', 'source', 'generation', 'device', 'inode', 'size',
                  'complete_offset', 'prefix_sha256'}
        if (type(observation) is not dict or set(observation) != fields
                or any(observation[key] != self.identity[key]
                       for key in ('host', 'source', 'generation'))
                or type(observation['device']) is not int or observation['device'] < 0
                or type(observation['inode']) is not int or observation['inode'] < 0
                or not isinstance(observation['prefix_sha256'], str)
                or not re.fullmatch(r'[a-f0-9]{64}', observation['prefix_sha256'])):
            raise ValueError('日志源观察无效')
        observed_size = _offset(observation['size'])
        complete = _offset(observation['complete_offset'])
        if offset > complete or complete > observed_size:
            raise ValueError('起点超出观察到的完整行边界')

        with self._locked() as root, self._source() as (fd, info):
            def check_observation():
                def snapshot(item):
                    return (item.st_dev, item.st_ino, item.st_size,
                            item.st_mtime_ns, item.st_ctime_ns)
                current = os.fstat(fd)
                path_info = os.stat(self.source, follow_symlinks=False)
                identity = (observation['device'], observation['inode'])
                if (not stat.S_ISREG(path_info.st_mode) or not stat.S_ISREG(current.st_mode)
                        or (current.st_dev, current.st_ino) != identity
                        or (path_info.st_dev, path_info.st_ino) != identity
                        or snapshot(path_info) != snapshot(current)
                        or current.st_size < observed_size):
                    raise ValueError('观察后的日志源身份或长度变化')
                if _prefix(fd, complete) != observation['prefix_sha256']:
                    raise ValueError('观察后的日志前缀变化')
                final = os.fstat(fd)
                final_path = os.stat(self.source, follow_symlinks=False)
                if (not stat.S_ISREG(final_path.st_mode)
                        or (final_path.st_dev, final_path.st_ino) != identity
                        or (final.st_dev, final.st_ino) != identity
                        or snapshot(final) != snapshot(current)
                        or snapshot(final_path) != snapshot(current)
                        or final.st_size < observed_size):
                    raise ValueError('检查期间日志源身份或长度变化')

            check_observation()
            if offset and os.pread(fd, 1, offset - 1) != b'\n':
                raise ValueError('起点不在完整日志行边界')
            try:
                previous = self._state(root)
            except ValueError as error:
                if str(error) != '发送起点尚未初始化':
                    raise
                value = {'schema': 1, 'identity': self.identity, 'start_offset': offset, 'offset': offset,
                         'device': info.st_dev, 'inode': info.st_ino,
                         'prefix_sha256': _prefix(fd, offset), 'pending': None}
                check_observation()
                self._verify(fd, info, value)
                _save(root, self.state_name, value)
                return offset
            self._verify(fd, info, previous)
            if previous.get('start_offset') != offset:
                raise ValueError('冻结起点不一致')
            check_observation()
            return offset

    def position(self):
        with self._locked() as root:
            return self._state(root)['offset']

    def send_once(self):
        with self._locked() as root, self._source() as (fd, info):
            value = self._state(root)
            prefix = self._verify(fd, info, value)
            start = value['offset']
            pending = value.get('pending')
            if pending is None:
                data = os.pread(fd, _MAX_BLOCK, start)
                endline = data.rfind(b'\n')
                if endline < 0:
                    if len(data) == _MAX_BLOCK:
                        raise ValueError('日志行超过分块上限')
                    return None
                data = data[:endline + 1]
                try:
                    data.decode('utf-8')
                except UnicodeDecodeError as error:
                    raise ValueError('日志块不是有效 UTF-8') from error
                end = _offset(start + len(data))
                prefix.update(data)
                pending = {'start': start, 'end': end, 'sha256': hashlib.sha256(data).hexdigest(),
                           'bytes': base64.b64encode(data).decode('ascii'), 'end_prefix_sha256': prefix.hexdigest()}
                value['pending'] = pending
                _save(root, self.state_name, value)
            else:
                if not isinstance(pending, dict) or pending.get('start') != start:
                    raise ValueError('待确认块身份不符')
                try:
                    data = base64.b64decode(pending['bytes'], validate=True)
                except (KeyError, ValueError) as error:
                    raise ValueError('待确认块无效') from error
                end = _offset(pending.get('end'))
                if not data or len(data) > _MAX_BLOCK or not data.endswith(b'\n') or end != start + len(data) or hashlib.sha256(data).hexdigest() != pending.get('sha256'):
                    raise ValueError('待确认块内容不符')
                try:
                    data.decode('utf-8')
                except UnicodeDecodeError as error:
                    raise ValueError('待确认块不是有效 UTF-8') from error
            self._verify_block(fd, info, value, data, '待确认块的日志源内容变化')
            ack = self.deliver(self.identity['host'], self.identity['source'], self.identity['generation'], start, data, pending['sha256'])
            if (type(ack) is not dict
                    or any(type(ack.get(key)) is not str or ack[key] != self.identity[key]
                           for key in ('host', 'source', 'generation'))
                    or type(ack.get('start_offset')) is not int
                    or type(ack.get('end_offset')) is not int or ack['start_offset'] != start
                    or ack['end_offset'] != end or type(ack.get('sha256')) is not str
                    or ack['sha256'] != pending['sha256']):
                raise ValueError('目标确认身份不符')
            self._verify_block(fd, info, value, data, '确认前日志源发生变化')
            value['offset'] = end
            value['prefix_sha256'] = pending['end_prefix_sha256']
            value['pending'] = None
            _save(root, self.state_name, value)
            return ack
