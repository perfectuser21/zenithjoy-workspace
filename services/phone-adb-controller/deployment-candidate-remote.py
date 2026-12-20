"""候选目录只读确认及一次安装；运输错误不等于远端未提交。"""
import base64
import ctypes
import hashlib
import json
import os
from pathlib import Path
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import zlib

mode, encoded = sys.argv[1:3]
spec = json.loads(zlib.decompress(base64.b64decode(encoded)))
protocol = spec.get('protocol', 'phone-package-transaction-v1')
if protocol not in ('phone-package-transaction-v1', 'phone-package-transaction-v2'):
    raise ValueError('unknown candidate protocol')
sha = spec['sha']
if len(sha) != 40 or any(c not in '0123456789abcdef' for c in sha):
    raise ValueError('invalid candidate SHA')
home = Path(os.environ['HOME'])
base = home / '.local/share/zenithjoy/phone-candidates'
final = base / sha


def directory(path, create=False):
    """逐层 lstat；只有真实 ENOENT 才是 absence。"""
    for parent in [*reversed(path.parents), path]:
        try:
            info = parent.lstat()
        except FileNotFoundError:
            if create:
                parent.mkdir(mode=0o700)
                info = parent.lstat()
            else:
                return False
        if not stat.S_ISDIR(info.st_mode) or stat.S_ISLNK(info.st_mode):
            raise ValueError('candidate directory is not a real directory')
        if (parent == home or home in parent.parents) and (info.st_uid != os.getuid() or info.st_mode & 0o022):
            raise ValueError('candidate directory owner/write permissions unsafe')
    return True


def pending(exclude=None):
    if not directory(base):
        return []
    return [p for p in base.iterdir() if p.name.startswith('.' + sha + '.') and p != exclude]


def regular(path, private=False, dependency=False):
    if not directory(path.parent):
        raise ValueError('candidate parent missing')
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid():
            raise ValueError('candidate file type/owner mismatch')
        if info.st_mode & 0o022:
            raise ValueError('candidate file is writable by other users')
        if (private or dependency) and info.st_mode & 0o077:
            raise ValueError('candidate identity is not private')
        if dependency and info.st_nlink != 1:
            raise ValueError('candidate dependency hardlink')
        if info.st_size > (65536 if private else 4 * 1024 * 1024 if dependency else 128 * 1024 * 1024):
            raise ValueError('candidate file too large')
        with os.fdopen(fd, 'rb', closefd=False) as stream:
            return stream.read()
    finally:
        os.close(fd)


def verify_retired(root):
    if protocol != 'phone-package-transaction-v2':
        return
    if not directory(root):
        raise ValueError('candidate runtime missing')
    if os.path.lexists(root / 'deployment-effects.py'):
        raise ValueError('retired authorization tool present')
    for name in (
        'official-agent-control.mjs',
        'wf-run.sh', 'wf-run-lib.sh', 'harvest-cron.sh', 'harvest-fallback.sh',
        'official-child-host.mjs',
        'single-video-recovery.js',
        'single-video-recovery-authority.js',
        'single-video-recovery-0353.js',
        'single-video-recovery-0353-authority.js',
        'qualification-maintenance-commander.mjs', 'official-skill-owner.mjs',
        'official-commander-sdk.mjs', 'legacy-commander-cli.mjs', 'commander-owner-reconcile.mjs',
        'official-model-turn.mjs',
        'official-owner-read-connection.mjs',
        'runner-official-commander.mjs',
        'leadgen-skill-agent.mjs',
        'official-gateway-dependencies.mjs',
        'official-gateway-runtime.json',
        'official-gateway-runtime.mjs',
        'vendor/official-gateway-client.LICENSE.txt',
        'vendor/official-gateway-client.mjs',
        'vendor/official-gateway-sdk.json',
        'scripts/build-official-gateway-sdk.mjs',
        'scripts/official-gateway-sdk-inputs.json',
        'cmdr-escort.txt',
        'cmdr-stream.txt'
    ):
        path = root / name
        if path.parent != root and not directory(path.parent):
            continue
        if os.path.lexists(path):
            raise ValueError('retired gateway file present: ' + name)
    legacy = root / 'commander'
    if directory(legacy):
        expected = {e['deployed_path'] for e in spec['files']}
        pinned = {'wf-agent-handoff.py': '011d221a520190a77bb21d328cbc1b4d4138a8509752b2cb5ef5d63c5cc0ee50', 'wf-agent-lib.py': '290b2dc9bdcaddee59af3a85104f48472c9f91765b69c7845aafdd1828ea6b0a'}
        for entry in legacy.iterdir():
            if entry.name in pinned and hashlib.sha256(regular(entry)).hexdigest() == pinned[entry.name]:
                continue
            if entry.name != 'skills' or entry.is_symlink():
                raise ValueError('retired Commander entry present')
        for entry in legacy.rglob('*'):
            if entry.is_symlink() or (not entry.is_dir() and entry.relative_to(root).as_posix() not in expected):
                raise ValueError('unexpected retired Commander file')


def presence():
    if pending():
        raise ValueError('same SHA candidate installation pending')
    if not directory(final):
        return {'protocol': 'candidate_presence_v1', 'state': 'absent'}
    if not directory(final / 'runtime'):
        raise ValueError('candidate runtime missing')
    verify_retired(final / 'runtime')
    identity = json.loads(regular(final / 'candidate-identity.json', private=True))
    if set(identity) != {'source_commit', 'release_id', 'manifest_sha256'} or identity != spec['identity']:
        raise ValueError('candidate identity mismatch')
    if hashlib.sha256(regular(final / 'run.sh')).hexdigest() != spec['wrapper_sha256']:
        raise ValueError('candidate wrapper digest mismatch')
    # 未执行远端JS前，核验整份固定文件闭包；不信未知collector自报绿。
    for entry in spec['files']:
        parts = entry['deployed_path'].split('/')
        if any(p in ('', '.', '..') for p in parts):
            raise ValueError('invalid candidate file path')
        data = regular(final / 'runtime' / entry['deployed_path'])
        if hashlib.sha256(data).hexdigest() != entry['content_sha256']:
            raise ValueError('candidate content digest mismatch: ' + entry['deployed_path'])
    for entry in spec.get('dependency_files', []):
        relative = entry['deployed_path']
        parts = relative.split('/')
        if (not relative.startswith('_dependencies/preflight-pg/')
                or any(p in ('', '.', '..') for p in parts) or entry.get('mode') != 0o600):
            raise ValueError('invalid dependency path/mode')
        path = final / 'runtime' / relative
        for parent in path.parents:
            if parent == final / 'runtime':
                break
            if not directory(parent) or parent.lstat().st_mode & 0o077:
                raise ValueError('candidate dependency directory is not private')
        if hashlib.sha256(regular(path, dependency=True)).hexdigest() != entry['content_sha256']:
            raise ValueError('candidate dependency digest mismatch')
    return {'protocol': 'candidate_presence_v1', 'state': 'present', 'identity': identity}


def rename_exclusive(source, target):
    # 不用 mv 的目录嵌套语义，也不允许覆盖迟到的最终目录。
    libc = ctypes.CDLL(None, use_errno=True)
    if sys.platform == 'darwin':
        result = libc.renamex_np(os.fsencode(source), os.fsencode(target), 4)  # RENAME_EXCL
    elif sys.platform.startswith('linux'):
        result = libc.renameat2(-100, os.fsencode(source), -100, os.fsencode(target), 1)
    else:
        raise ValueError('exclusive candidate rename unsupported')
    if result != 0:
        value = ctypes.get_errno()
        raise OSError(value, os.strerror(value))


def receive_archive(archive):
    expected, expected_hash = spec['archive_bytes'], spec['archive_sha256']
    if type(expected) is not int or not 0 < expected <= 128 * 1024 * 1024:
        raise ValueError('invalid candidate archive size')
    archive_hash = hashlib.sha256()
    received = reported = 0
    while chunk := sys.stdin.buffer.read1(65536):
        received += len(chunk)
        if received > expected:
            raise ValueError('candidate archive exceeds expected size')
        archive.write(chunk)
        archive_hash.update(chunk)
        if received - reported >= 65536 and received < expected:
            print(f'candidate_install_received_v1 {received}', flush=True)
            reported = received
    if received != expected or archive_hash.hexdigest() != expected_hash:
        raise ValueError('candidate archive length or digest mismatch')
    print(f'candidate_install_received_v1 {received}', flush=True)
    archive.seek(0)


def install_candidate(archive):
    stage = Path(tempfile.mkdtemp(prefix='.' + sha + '.', dir=base))
    try:
        if pending(stage) or final.exists() or final.is_symlink():
            raise ValueError('candidate writer appeared before extraction')
        subprocess.run(['tar', '-xf', '-', '-C', str(stage)], stdin=archive, check=True)
        if pending(stage) or final.exists() or final.is_symlink():
            raise ValueError('candidate writer appeared before commit')
        verify_retired(stage / 'runtime')
        rename_exclusive(stage, final)
    finally:
        # 只清理本人已终止操作的暂存，不碰任何其他未知安装。
        if stage.exists():
            shutil.rmtree(stage)


def cancel_install(signum, _frame):
    raise InterruptedError(f'candidate install interrupted by signal {signum}')


if mode == 'presence':
    print(json.dumps(presence()))
elif mode == 'install':
    directory(base, create=True)
    if presence()['state'] != 'absent':
        raise ValueError('candidate appeared before install; retry readback')
    if 'archive_bytes' in spec:
        signal.signal(signal.SIGHUP, cancel_install)
        signal.signal(signal.SIGTERM, cancel_install)
        # 未核验完整哈希之前，不得创建会挡住后续只读检查的命名暂存。
        with tempfile.TemporaryFile(dir=base) as archive:
            receive_archive(archive)
            if presence()['state'] != 'absent':
                raise ValueError('candidate appeared during transfer; retry readback')
            install_candidate(archive)
    else:
        install_candidate(sys.stdin.buffer)
else:
    raise ValueError('invalid candidate operation')
