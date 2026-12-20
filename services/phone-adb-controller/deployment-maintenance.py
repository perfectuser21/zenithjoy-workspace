#!/usr/bin/env python3
"""复用原serial.guard和不可自动回收的standalone owner，部署不操作手机。"""
from contextlib import contextmanager
import csv, fcntl, hashlib, importlib.util, json, os, pwd
from pathlib import Path
import re, stat, sys, tempfile, time

spec = importlib.util.spec_from_file_location('phone_transaction', Path(__file__).with_name('deployment-transaction.py'))
transaction = importlib.util.module_from_spec(spec)
spec.loader.exec_module(transaction)
require = transaction.require
root_spec = importlib.util.spec_from_file_location('phone_lock_root', Path(__file__).with_name('phone-lock-root.py'))
lock_root_tool = importlib.util.module_from_spec(root_spec)
root_spec.loader.exec_module(lock_root_tool)

def canonical_path(path):
    path = Path(path)
    require(path.is_absolute(), 'absolute maintenance path required')
    for item in [path, *path.parents]:
        require(not item.is_symlink(), 'maintenance symlink rejected')
    return path

def managed_registry(registry):
    path = Path(registry)
    return (path.is_absolute() and path.name == 'douyin-phone-profiles.tsv'
            and path.parent.name == 'openclaw' and path.parent.parent.name == '.config')

def registry_snapshot(registry):
    """冻结台账逻辑入口、单代指针和双表字节，不改旧事务记录格式。"""
    registry = Path(registry)
    paths = (registry, registry.with_name('douyin-account-routes.tsv'),
             registry.parent / '.phone-registry-current')

    def identity(path):
        try:
            info = path.lstat()
        except FileNotFoundError:
            return None
        target = os.readlink(path) if stat.S_ISLNK(info.st_mode) else None
        return (*RegistryGuard._identity(info), info.st_size, info.st_mtime_ns, info.st_ctime_ns, target)

    def capture():
        current = paths[2]
        if current.exists() or current.is_symlink():
            require(current.is_symlink() and re.fullmatch(
                r'\.phone-registry-generations/[a-f0-9]{64}', os.readlink(current)) is not None,
                'registry current pointer invalid')
            for entry, target in ((paths[0], '.phone-registry-current/profiles.tsv'),
                                  (paths[1], '.phone-registry-current/accounts.tsv')):
                require(entry.is_symlink() and os.readlink(entry) == target,
                        'registry table pointer invalid')
        result = []
        for index, path in enumerate(paths):
            named = identity(path)
            if named is None:
                require(index != 0, 'registry missing')
                result.append(None)
                continue
            if index == 2:
                result.append((named, None, None))
                continue
            try:
                target = path.resolve(strict=True)
            except (OSError, RuntimeError) as error:
                raise ValueError('registry target unavailable') from error
            require(all(not part.is_symlink() for part in (target, *target.parents)),
                    'registry resolved path changed')
            physical = identity(target)
            raw, _ = transaction.regular(target)
            require(identity(path) == named and identity(target) == physical,
                    'registry changed during snapshot')
            result.append((named, physical, transaction.digest(raw)))
        return result

    first = capture()
    require(first == capture(), 'registry changed during snapshot')
    return first

class RegistryGuard:
    """Brain 镜子与部署维护共用的非阻塞 guard；调用方须先于设备 guard 获取。"""
    def __init__(self, registry, fd, guard, directory):
        self.registry, self.fd, self.guard, self.directory = Path(registry), fd, guard, directory
        self.file_id = self._identity(os.fstat(fd))
        self.dir_id = self._identity(directory.lstat())
        self.snapshot = None

    @staticmethod
    def _identity(info):
        return (info.st_dev, info.st_ino, info.st_uid, info.st_mode, info.st_nlink)

    def check(self, registry):
        require(Path(registry) == self.registry, 'registry guard scope mismatch')
        directory, named, opened = self.directory.lstat(), self.guard.lstat(), os.fstat(self.fd)
        require(stat.S_ISDIR(directory.st_mode) and directory.st_uid == os.getuid()
                and not stat.S_IMODE(directory.st_mode) & 0o022
                and self._identity(directory) == self.dir_id, 'registry guard directory changed')
        require(stat.S_ISREG(named.st_mode) and named.st_uid == os.getuid()
                and named.st_nlink == 1 and not stat.S_IMODE(named.st_mode) & 0o022
                and self._identity(named) == self.file_id and self._identity(opened) == self.file_id,
                'registry guard changed')
        if self.snapshot is not None:
            require(registry_snapshot(registry) == self.snapshot, 'registry changed while guarded')

@contextmanager
def registry_guard(registry):
    if not managed_registry(registry):
        # 其他已有静态文件入口不属于 Brain 镜子互斥合同。
        yield None
        return
    directory = canonical_path(Path(registry).parent)
    guard = directory / '.phone-registry-agent.guard'
    try:
        named = guard.lstat()
        require(stat.S_ISREG(named.st_mode) and named.st_uid == os.getuid()
                and named.st_nlink == 1 and not stat.S_IMODE(named.st_mode) & 0o022,
                'registry guard invalid')
        fd = os.open(guard, os.O_RDWR | os.O_NOFOLLOW)
    except (OSError, ValueError) as error:
        raise ValueError('registry guard unavailable') from error
    try:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise ValueError('registry guard busy') from None
        token = RegistryGuard(registry, fd, guard, directory)
        require((named.st_dev, named.st_ino) == (os.fstat(fd).st_dev, os.fstat(fd).st_ino),
                'registry guard changed before lock')
        token.check(registry)
        token.snapshot = registry_snapshot(registry)
        token.check(registry)
        yield token
    finally:
        os.close(fd)

# One historical macOS alias only. This is not a general symlink exception.
LEGACY_ALIAS = Path('/private/tmp/openclaw-phone')

def legacy_binding(home, logical):
    home, logical = Path(home), Path(logical)
    if logical != LEGACY_ALIAS / 'locks' or not LEGACY_ALIAS.is_symlink():
        return canonical_path(logical), None
    require(home == Path(pwd.getpwuid(os.getuid()).pw_dir), 'legacy alias authoritative home mismatch')
    target = home / 'Library/Application Support/ZenithJoy/phone-runtime-20261011'
    canonical_path(LEGACY_ALIAS.parent)
    canonical_path(target / 'locks')
    # Parent timestamps are deliberately not frozen: /private/tmp is shared.
    parent = LEGACY_ALIAS.parent.lstat()
    require(stat.S_ISDIR(parent.st_mode) and parent.st_uid == 0 and
            stat.S_IMODE(parent.st_mode) == 0o1777, 'legacy alias parent invalid')
    for directory in [target / 'locks', target, *target.parents]:
        info = directory.lstat()
        require(stat.S_ISDIR(info.st_mode) and info.st_uid in (0, os.getuid()) and
                not stat.S_IMODE(info.st_mode) & 0o022, 'legacy physical directory invalid')
    for directory in (target, target / 'locks'):
        info = directory.lstat()
        require(info.st_uid == os.getuid() and stat.S_IMODE(info.st_mode) == 0o755,
                'legacy physical root ownership invalid')
    def snapshot():
        alias = LEGACY_ALIAS.lstat()
        require(stat.S_ISLNK(alias.st_mode) and alias.st_uid == os.getuid() and
                alias.st_gid == 0 and stat.S_IMODE(alias.st_mode) == 0o755,
                'legacy alias ownership invalid')
        link = os.readlink(LEGACY_ALIAS)
        require(link == str(target), 'legacy alias target invalid')
        physical = (target / 'locks').lstat()
        runtime = target.lstat()
        return {'home': str(home), 'logical_root': str(logical),
                'physical_root': str(target / 'locks'),
                'alias': [alias.st_dev, alias.st_ino, alias.st_ctime_ns,
                          alias.st_uid, alias.st_gid, alias.st_mode, link],
                'runtime': [runtime.st_dev, runtime.st_ino, runtime.st_uid, runtime.st_gid, runtime.st_mode],
                'root': [physical.st_dev, physical.st_ino, physical.st_uid, physical.st_gid, physical.st_mode]}
    binding = snapshot()
    require(LEGACY_ALIAS.joinpath('locks').resolve(strict=True) == target / 'locks',
            'legacy alias resolution invalid')
    canonical_path(target / 'locks')
    require(snapshot() == binding, 'legacy alias identity changed while binding')
    return target / 'locks', binding

def verify_legacy_binding(record):
    binding = record.get('legacy_binding')
    if binding is not None:
        _, actual = legacy_binding(binding['home'], record['legacy_root'])
        require(actual == binding, 'legacy alias binding identity changed')

def verify_review(record, root):
    verify_legacy_binding(record)
    try:
        return lock_root_tool.verify_review(record['legacy_root'], root, guards_held=True)
    finally:
        verify_legacy_binding(record)

def pinned_registry(home, registry):
    registry = Path(registry)
    canonical_path(registry.parent)
    if not registry.is_symlink():
        return canonical_path(registry), str(registry)
    expected = Path(home) / '.config/openclaw/douyin-phone-profiles.tsv'
    require(registry == expected, 'registry symlink location invalid')
    try:
        target = registry.resolve(strict=True)
    except (OSError, RuntimeError) as error:
        raise ValueError('registry symlink target unavailable') from error
    generations = expected.parent / '.phone-registry-generations'
    require(target.name == 'profiles.tsv' and target.parent.parent == generations and
            re.fullmatch('[a-f0-9]{64}', target.parent.name),
            'registry symlink target outside pinned generation')
    canonical_path(target)
    return target, str(registry)

def context(home, tx, registry, root):
    home = Path(home)
    transaction.owned(home, tx)
    registry, registry_pointer = pinned_registry(home, registry)
    root = canonical_path(root)
    require(root.is_dir(), 'device lock root missing')
    raw, _ = transaction.regular(registry)
    rows = list(csv.reader(raw.decode().splitlines(), delimiter='\t'))
    headers = [r for r in rows if r and r[0].lstrip('#') == 'profile']
    require(len(headers) == 1, 'unique registry header required')
    header = [key.lstrip('#') for key in headers[0]]
    require(len(set(header)) == len(header) and all(key in header for key in ('profile', 'serial')), 'invalid registry columns')
    serials = []
    for row in rows:
        if not row or row[0].startswith('#') or row[0] == 'profile':
            continue
        require(len(row) == len(header), 'invalid registry row')
        serial = row[header.index('serial')]
        require(re.fullmatch('[A-Za-z0-9_-]{1,80}', serial), 'invalid registry serial')
        serials.append(serial)
    require(serials and len(set(serials)) == len(serials), 'registry serials empty/repeated')
    marker = root / lock_root_tool.MARKER
    migration = lock_root_tool.verify(root) if marker.exists() else None
    if migration:
        require(type(migration.get('review_owners')) is int and migration['review_owners'] >= 0,
                'migration review count invalid')
    review_mode = bool(migration and migration['review_owners'])
    guard_names = {serial + '.guard' for serial in serials}
    binding = None
    if review_mode:
        old, binding = legacy_binding(home, migration['legacy_root'])
        frozen_guards = {path.name for path in root.glob('*.guard')}
        require(guard_names <= frozen_guards and
                {path.name for path in old.glob('*.guard')} == frozen_guards,
                'review guard set differs from registry or frozen roots')
        # Historical guards remain inert inventory, never new business devices.
        # Their original bytes are checked under the full guard set below.
        expected_owners = {serial + '.lock' for serial in serials}
        require(all({path.name for path in parent.glob('*.lock')} <= expected_owners
                    for parent in (root, old)), 'review owner outside current registry')
        guard_names = frozen_guards
    guard_identity = {}
    if review_mode:
        for parent in (root, old):
            for name in sorted(guard_names):
                path = canonical_path(parent / name)
                info = path.lstat()
                require(stat.S_ISREG(info.st_mode), 'review guard not regular')
                guard_identity[str(path)] = [info.st_dev, info.st_ino, info.st_ctime_ns]
    record = {'transaction': tx, 'owner': 'phone-deploy-' + tx,
            'registry': str(registry), 'registry_pointer': registry_pointer,
            'registry_sha256': hashlib.sha256(raw).hexdigest(),
            'lock_root': str(root), 'serials': sorted(serials),
            'mode': 'review-preserve' if review_mode else 'exclusive',
            'legacy_root': migration['legacy_root'] if review_mode else None,
            'migration_sha256': migration['source_sha256'] if review_mode else None,
            'guard_identity': guard_identity}
    if binding is not None:
        record['legacy_binding'] = binding
        verify_legacy_binding(record)
    return record

@contextmanager
def guards(record):
    root = canonical_path(record['lock_root'])
    descriptors = []
    verify_legacy_binding(record)
    try:
        paths = [root / (serial + '.guard') for serial in record['serials']]
        if record['mode'] == 'review-preserve':
            paths = [canonical_path(path) for path in record['guard_identity']]
        for path in sorted(paths):
            path = canonical_path(path)
            fd = os.open(path, os.O_RDWR | os.O_NOFOLLOW)
            descriptors.append((fd, path))
            require(stat.S_ISREG(os.fstat(fd).st_mode), 'regular device guard required')
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                raise ValueError('phone maintenance: device guard busy') from None
        def check():
            verify_legacy_binding(record)
            for fd, path in descriptors:
                info, named = os.fstat(fd), path.lstat()
                require(stat.S_ISREG(named.st_mode) and (info.st_dev, info.st_ino) == (named.st_dev, named.st_ino),
                        'device guard replaced')
                if record['mode'] == 'review-preserve':
                    require([info.st_dev, info.st_ino, info.st_ctime_ns] == record['guard_identity'][str(path)],
                            'review guard identity changed')
        check()
        yield check
    finally:
        try:
            verify_legacy_binding(record)
        finally:
            for fd, _ in descriptors:
                os.close(fd)

def read_intent(home, tx, current):
    path = transaction.transaction_directory(home, tx) / 'maintenance.json'
    record = json.loads(transaction.regular(path)[0])
    require(record == current, 'maintenance registry or owner identity changed')
    return record

def owned_directory(path, owner):
    canonical_path(path)
    require(path.is_dir(), 'maintenance owner directory missing')
    require({p.name for p in path.iterdir()} == {'owner', 'standalone_review_required', 'acquired_at'},
            'maintenance owner has unknown state')
    for name in ('owner', 'standalone_review_required'):
        raw, _ = transaction.regular(path / name)
        require(raw.decode().strip() == owner, 'maintenance owner conflict')

def check_owners(record, allow_missing=False):
    root = Path(record['lock_root'])
    expected = {serial + '.lock' for serial in record['serials']}
    require(all(path.name in expected for path in root.glob('*.lock')), 'unknown device owner exists')
    for name in sorted(expected):
        path = root / name
        if allow_missing and not path.exists() and not path.is_symlink():
            continue
        owned_directory(path, record['owner'])

def retired_directories(record):
    result = []
    for serial in record['serials']:
        path = canonical_path(Path(record['lock_root']) / ('.phone-retired-' + record['transaction'] + '-' + serial))
        if not path.exists():
            continue
        require(path.is_dir(), 'retired owner directory required')
        names = {p.name for p in path.iterdir()}
        require(names <= {'owner', 'standalone_review_required', 'acquired_at'}, 'retired owner has unknown state')
        # owner最后删除。缺owner只有空目录合法，不能清理无法归属的残片。
        require('owner' in names or not names, 'retired owner identity missing')
        for name in names & {'owner', 'standalone_review_required'}:
            raw, _ = transaction.regular(path / name)
            require(raw.decode().strip() == record['owner'], 'retired owner conflict')
        if 'acquired_at' in names:
            transaction.regular(path / 'acquired_at')
        result.append(path)
    return result

def clean_retired(record, check=lambda: None):
    check()
    paths = retired_directories(record)
    for path in paths:
        for name in ('acquired_at', 'standalone_review_required', 'owner'):
            file = path / name
            if file.exists():
                check()
                file.unlink()
                transaction.sync_directory(path)
        check()
        path.rmdir()
        transaction.sync_directory(path.parent)

def acquire(home, tx, registry, root):
    with registry_guard(registry) as token:
        return _acquire_guarded(home, tx, registry, root, token)

def _acquire_guarded(home, tx, registry, root, token):
    if token is not None:
        token.check(registry)
    current = context(home, tx, registry, root)
    directory = transaction.transaction_directory(home, tx)
    intent = directory / 'maintenance.json'
    with guards(current) as check_devices:
        def check():
            if token is not None:
                token.check(registry)
            check_devices()
        check()
        if intent.exists():
            read_intent(home, tx, current)
            if current['mode'] == 'review-preserve':
                verify_review(current, root)
            else:
                check_owners(current, allow_missing=True)
                clean_retired(current, check)
        else:
            if current['mode'] == 'review-preserve':
                verify_review(current, root)
            else:
                require(not list(Path(root).glob('*.lock')), 'device owner exists; deployment cannot reap')
            check()
            transaction.atomic_bytes(intent, transaction.canonical(current))
        if current['mode'] == 'review-preserve':
            check()
            return current
        for serial in current['serials']:
            path = Path(root) / (serial + '.lock')
            if path.exists():
                continue
            stage = Path(tempfile.mkdtemp(prefix='.phone-deploy-', dir=root))
            try:
                for name, value in [('owner', current['owner']), ('standalone_review_required', current['owner']),
                                    ('acquired_at', str(int(time.time())))]:
                    transaction.atomic_bytes(stage / name, (value + '\n').encode())
                check()
                os.rename(stage, path)
                transaction.sync_directory(Path(root))
            finally:
                if stage.exists():
                    for file in stage.iterdir():
                        file.unlink()
                    stage.rmdir()
        require(context(home, tx, registry, root) == current, 'registry changed while acquiring device maintenance')
        check_owners(current)
        check()
    return current

def verify(home, tx, registry, root, guards_held=False, registry_guard_token=None):
    if registry_guard_token is not None:
        require(isinstance(registry_guard_token, RegistryGuard), 'registry guard token invalid')
        registry_guard_token.check(registry)
        return _verify_guarded(home, tx, registry, root, guards_held, registry_guard_token)
    with registry_guard(registry) as token:
        return _verify_guarded(home, tx, registry, root, guards_held, token)

def _verify_guarded(home, tx, registry, root, guards_held, token):
    if token is not None:
        token.check(registry)
    current = context(home, tx, registry, root)
    read_intent(home, tx, current)
    if current['mode'] == 'review-preserve':
        if guards_held:
            verify_review(current, root)
        else:
            with guards(current) as check:
                verify_review(current, root)
                check()
    else:
        check_owners(current)
    if token is not None:
        token.check(registry)
    return current

def release(home, tx, registry, root):
    with registry_guard(registry) as token:
        return _release_guarded(home, tx, registry, root, token)

def _release_guarded(home, tx, registry, root, token):
    if token is not None:
        token.check(registry)
    current = context(home, tx, registry, root)
    read_intent(home, tx, current)
    with guards(current) as check_devices:
        def check():
            if token is not None:
                token.check(registry)
            check_devices()
        check()
        if current['mode'] == 'review-preserve':
            verify_review(current, root)
            check()
            return {'released': False, 'review_preserved': True, 'transaction': tx}
        # Validate all owners first; an unrelated owner never causes partial unlocking.
        check_owners(current, allow_missing=True)
        clean_retired(current, check)
        for serial in current['serials']:
            path = Path(root) / (serial + '.lock')
            if not path.exists():
                continue
            owned_directory(path, current['owner'])
            check()
            # 一次rename移走整个owner；恢复中断不能留下半个owner目录被误判。
            retired = Path(root) / ('.phone-retired-' + tx + '-' + serial)
            require(not retired.exists(), 'previous maintenance release cleanup pending')
            os.rename(path, retired)
            transaction.sync_directory(Path(root))
            clean_retired(current, check)
    return {'released': True, 'transaction': tx}

if __name__ == '__main__':
    try:
        action, tx = sys.argv[1:3]
        home = Path(pwd.getpwuid(os.getuid()).pw_dir).resolve()
        registry = home / '.config/openclaw/douyin-phone-profiles.tsv'
        root = home / '.local/share/zenithjoy/phone-locks'
        require(action in ('acquire', 'verify', 'release'), 'invalid maintenance action')
        result = globals()[action](home, tx, registry, root)
        if action == 'release':
            print(json.dumps(result))
        else:
            print(json.dumps({'transaction':tx, 'mode':result['mode'], 'verified':True}))
    except (OSError, ValueError, KeyError) as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
