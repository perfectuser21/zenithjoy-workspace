"""Read-only source observations; these are not delivery or cutover receipts."""
import codecs
import hashlib
import os
from pathlib import Path
import re
import stat

_HOSTS = frozenset({'xian-m1', 'xian-m4'})
_SOURCES = frozenset({'harvest-cron.log', 'outreach.log'})
_GENERATION = re.compile(r'[A-Za-z0-9_-]{1,64}\Z')
_BLOCK = 65536
_MAX_LINE = 4 * 1024 * 1024


def _identity(info):
    return (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)


def _read_exact(fd, length, offset):
    data = os.pread(fd, length, offset)
    if len(data) != length:
        raise ValueError('读取期间日志长度变化')
    return data


def observe_boundary(source_path, host, source, generation):
    """Observe a stable file prefix ending in a complete UTF-8 line.

    A zero complete_offset means no complete line, not absence of undelivered data.
    This observation cannot establish whether any bytes reached a destination.
    Host and generation are caller declarations, not authenticated identity.
    """
    if (host not in _HOSTS or source not in _SOURCES
            or not isinstance(generation, str) or not _GENERATION.fullmatch(generation)):
        raise ValueError('无效来源身份')
    path = Path(source_path)
    if path.name != source:
        raise ValueError('来源文件名称不符')
    before_path = path.lstat()
    if not stat.S_ISREG(before_path.st_mode):
        raise ValueError('日志源不是普通文件')
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        before = os.fstat(fd)
        if not stat.S_ISREG(before.st_mode) or _identity(before_path) != _identity(before):
            raise ValueError('日志源身份变化')
        cursor = before.st_size
        complete_offset = 0
        while cursor:
            start = max(0, cursor - _BLOCK)
            data = _read_exact(fd, cursor - start, start)
            index = data.rfind(b'\n')
            if index >= 0:
                complete_offset = start + index + 1
                break
            cursor = start
        if before.st_size - complete_offset >= _MAX_LINE:
            raise ValueError('未完成日志行达到发送器上限')
        digest = hashlib.sha256()
        decoder = codecs.getincrementaldecoder('utf-8')('strict')
        position = 0
        line_size = 0
        while position < complete_offset:
            data = _read_exact(fd, min(_BLOCK, complete_offset - position), position)
            digest.update(data)
            decoder.decode(data, final=False)
            segment = 0
            while segment < len(data):
                newline = data.find(b'\n', segment)
                if newline < 0:
                    line_size += len(data) - segment
                    if line_size > _MAX_LINE:
                        raise ValueError('日志行超过发送器上限')
                    break
                line_size += newline - segment + 1
                if line_size > _MAX_LINE:
                    raise ValueError('日志行超过发送器上限')
                line_size = 0
                segment = newline + 1
            position += len(data)
        decoder.decode(b'', final=True)
        after = os.fstat(fd)
        after_path = path.lstat()
        if (not stat.S_ISREG(after_path.st_mode) or _identity(after) != _identity(before)
                or _identity(after_path) != _identity(before)):
            raise ValueError('读取期间日志源变化')
        return {'host': host, 'source': source, 'generation': generation,
                'device': before.st_dev, 'inode': before.st_ino, 'size': before.st_size,
                'complete_offset': complete_offset, 'prefix_sha256': digest.hexdigest()}
    finally:
        os.close(fd)
