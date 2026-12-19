#!/usr/bin/env python3
"""手机锁互斥及只读在跑任务检查；未知情况不允许回收。"""
import fcntl
import base64
import shlex
import zlib
import csv
import datetime
import json
import hashlib
import os
import signal
import time
import subprocess
import sys
import stat
import re
from pathlib import Path


def record_claim():
    path, owner = sys.argv[2:]
    os.makedirs(os.path.dirname(path), exist_ok=True)
    try:
        fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    except FileExistsError:
        print('run already claimed: standalone execution cannot be replayed', file=sys.stderr)
        sys.exit(2)
    with os.fdopen(fd, 'w') as handle:
        handle.write(owner + '\n')
        handle.flush()
        os.fsync(handle.fileno())
    print('run_claim=recorded owner=' + owner)


def runtime_contract():
    files = {}
    for path in sys.argv[2:]:
        with open(path, 'rb') as handle:
            files[os.path.basename(path)] = {'path': path, 'sha256': hashlib.sha256(handle.read()).hexdigest()}
    print(json.dumps({'contract_version': 'standalone_account_read_v1', 'files': files}))


def guarded():
    guard_path, serial, command, script, profile, *args = sys.argv[2:]
    os.makedirs(os.path.dirname(guard_path), exist_ok=True)
    fd = os.open(guard_path, os.O_CREAT | os.O_RDWR, 0o600)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        print('lock is held by another run: lock operation busy; preserving device', file=sys.stderr)
        sys.exit(2)
    os.set_inheritable(fd, True)
    os.environ['DOUYIN_LOCK_GUARDED'] = serial + ':' + command
    os.environ['DOUYIN_LOCK_GUARD_FD'] = str(fd)
    argv = ['/bin/zsh', script, '--profile', profile, command, *args]
    if command == '--lock-owner':
        bounded_command(argv, fd, os.path.join(os.path.dirname(guard_path), serial + ".lock", "owner"), args[0])
    else:
        os.execv('/bin/zsh', argv)


def is_recording_command(argv):
    return len(argv) > 6 and argv[4] == '--lock-owner' and argv[6] in ('record-start', 'record-stop')


def recording_unknown():
    print('RECORD_CAPTURE_EXIT_UNVERIFIED guarded recording canceled or guard readback failed; managed recorder requires independent readback; owner lock retained', file=sys.stderr, flush=True)


def mark_native_unknown(reason):
    path = os.environ.get('WFR_NATIVE_UNKNOWN_FILE')
    print('NATIVE_INNER_EXECUTION_TERMINATION_UNKNOWN', file=sys.stderr, flush=True)
    if path:
        try:
            fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_APPEND | os.O_NOFOLLOW, 0o600)
            with os.fdopen(fd, 'w') as target:
                target.write(reason + '\n')
        except OSError:
            print('native unknown marker write failed', file=sys.stderr, flush=True)


def bounded_command(argv, fd, owner_path=None, expected_owner=None):
    try:
        return _bounded_command(argv, fd, owner_path, expected_owner)
    except Exception:
        mark_native_unknown('guard_exception')
        if is_recording_command(argv):
            recording_unknown()
        raise


def account_evidence_run(owner):
    if re.fullmatch(r'[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}', owner):
        return owner
    # Foundation separates the exact lock owner from the Run UUID used by native evidence.
    foundation = re.fullmatch(r'wf[0-9]{3}-(?i:([a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}))', owner)
    return foundation[1] if foundation else None


def guarded_budget_file(path, limit):
    if not path.is_absolute() or path.resolve(strict=True) != path:
        raise ValueError('invalid guarded budget source path')
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as handle:
        info = os.fstat(handle.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid() or info.st_mode & 0o077:
            raise ValueError('unprotected guarded budget source')
        contents = handle.read(limit + 1)
        if not contents or len(contents) > limit:
            raise ValueError('invalid guarded budget source size')
        return contents


def foundation_tcp_interaction(argv):
    if (os.environ.get('DOUYIN_MANAGED_NATIVE_UI') != '1'
            or os.environ.get('DOUYIN_MANAGED_PNG_CAPTURE') != '1'
            or os.environ.get('WFR_COLLECTION_LEAF_SOCKET')
            or os.environ.get('DOUYIN_MANAGED_OUTREACH') == '1'):
        return False
    command = argv[6]
    if (command in ('private-message-send', 'account-switch', 'native-audio-evidence')
            or command.startswith('record-')
            or any(arg.split('=', 1)[0] in ('--outward', '--allow-repeat') for arg in argv[7:])):
        return False
    owner = argv[5]
    run = account_evidence_run(owner) if owner.startswith('wf') else None
    if not run or not re.fullmatch(r'[A-Za-z0-9_-]{1,80}', argv[3]):
        return False
    directory = Path(os.environ.get('WFR_RUN_DIR', ''))
    try:
        if not directory.is_absolute() or directory.name != run or directory.resolve(strict=True) != directory:
            return False
        info = directory.lstat()
        if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.geteuid() or stat.S_IMODE(info.st_mode) != 0o700:
            return False
        frozen = json.loads(guarded_budget_file(directory / 'run-definition.json', 2 * 1024 * 1024))
        identity = frozen['run_identity']
        if (identity['run_id'] != run or identity['profile'] != argv[3]
                or frozen['foundation_worker']['run_id'] != run):
            return False
        scope = frozen['discovery_phone_scope']
        binding = scope['policy_binding']
        config = Path(os.environ.get('ZJ_ADB_HOST_CONFIG', ''))
        if str(config) != binding['policy_path']:
            return False
        raw = guarded_budget_file(config, 64 * 1024)
        policy = json.loads(raw)
        return (policy['schema_version'] == 2 and policy['transport'] == 'tcp'
                and policy == scope['policy'] and hashlib.sha256(raw).hexdigest() == binding['policy_sha256'])
    except (OSError, ValueError, TypeError, KeyError, RuntimeError):
        return False


def guarded_command_budget(argv):
    # This selects a bound, not authority; the original guard/owner checks remain.
    controller = (len(argv) >= 7 and all(isinstance(v, str) and v for v in argv)
                  and argv[0] == '/bin/zsh' and os.path.isabs(argv[1])
                  and os.path.basename(argv[1]) == 'douyin-phone-adb'
                  and argv[2] == '--profile' and argv[4] == '--lock-owner')
    card = (controller and len(argv) == 12 and argv[6] == 'commenter-profile-card-link'
            and re.fullmatch(r'[0-9]{16,24}', argv[7])
            and re.fullmatch(r'[A-Za-z0-9+/]+={0,2}', argv[9])
            and re.fullmatch(r'[a-f0-9]{64}', argv[10])
            and re.fullmatch(r'[A-Za-z0-9_.-]+', argv[11]))
    account = (controller and len(argv) == 9 and argv[6] == 'account-current'
               and argv[8] in ('--single-dump', '--verify-own-profile')
               and re.fullmatch(r'[A-Za-z0-9_-]{1,80}', argv[3])
               and (run := account_evidence_run(argv[5]))
               and argv[7].startswith(run + '-')
               and (run == argv[5] or len(argv[7]) > len(run) + 1)
               and re.fullmatch(r'[A-Za-z0-9_.-]{1,160}', argv[7]))
    open_and_link = (controller and len(argv) == 10 and argv[6] == 'open-video'
                     and argv[9] == '--resolve-link'
                     and os.environ.get('DOUYIN_MANAGED_VIDEO_OPEN') == '1'
                     and os.environ.get('DOUYIN_MANAGED_CURRENT_VIDEO_LINK') == '1'
                     and os.environ.get('DOUYIN_DETAIL_PLAYBACK') == 'continuous_identity'
                     and re.fullmatch(r'[A-Za-z0-9_-]{1,80}', argv[3])
                     and re.fullmatch(r'[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}', argv[5])
                     and re.fullmatch(r'[0-9]{16,24}', argv[7])
                     and argv[8].startswith(argv[5] + '-')
                     and re.fullmatch(r'[A-Za-z0-9_.-]{1,160}', argv[8]))
    cap = 280
    if open_and_link:
        # Reserve 30 seconds for termination and reporting before the outer limit.
        cap = 690
    elif card:
        cap = 360
    elif account:
        # Leave time to report or clean up before the 360-second outer command limit.
        cap = 340
    elif controller and foundation_tcp_interaction(argv):
        # Reserve 30 seconds before the Foundation host's 420-second limit.
        cap = 390
    budget = int(os.environ.get('DOUYIN_GUARDED_COMMAND_TIMEOUT_SECONDS', str(cap)))
    if not 1 <= budget <= cap:
        print(f'guarded command budget must be 1..{cap} seconds', file=sys.stderr)
        sys.exit(2)
    return budget


def _bounded_command(argv, fd, owner_path=None, expected_owner=None):
    budget = guarded_command_budget(argv)
    canceled = [0]
    for sig in (signal.SIGTERM, signal.SIGINT):
        signal.signal(sig, lambda signum, frame: canceled.__setitem__(0, 128 + signum))
    if canceled[0]:
        sys.exit(canceled[0])
    child = subprocess.Popen(argv, pass_fds=(fd,), start_new_session=True)
    deadline = time.monotonic() + budget
    root_reaped = False
    while not canceled[0] and time.monotonic() < deadline:
        try:
            code = child.wait(timeout=0.1)
        except subprocess.TimeoutExpired:
            continue
        root_reaped = True
        if not canceled[0]:
            require_group_ended(child.pid)
            if not owner_matches(owner_path, expected_owner):
                raise RuntimeError('guarded command owner preservation unproven')
            if not canceled[0]:
                sys.exit(code if code >= 0 else 128 - code)
        break
    mark_native_unknown('guard_canceled_or_timeout')
    if is_recording_command(argv):
        recording_unknown()
    # 不先reap根进程，避免PID被复用；终止整个原进程组后才回收并放开guard。
    for sig in (() if root_reaped else (signal.SIGTERM, signal.SIGKILL)):
        try:
            os.killpg(child.pid, sig)
        except ProcessLookupError:
            pass
        except PermissionError:
            pass  # 必须经下方统一真实组回读，不能凭信号调用接受清场。
        if sig == signal.SIGTERM:
            time.sleep(0.2)
    require_group_ended(child.pid)
    child.wait(timeout=2)
    if not owner_matches(owner_path, expected_owner):
        raise RuntimeError('guarded command owner preservation unproven')
    print('lock=preserved owner=' + expected_owner, file=sys.stderr)
    # The recorder intentionally owns a separate session. Ending this command's
    # group cannot prove that recorder ended; propagate unknown to Commander so
    # the owner/video leases are retained and cleanup/retry/Skill cannot run.
    if is_recording_command(argv):
        sys.exit(canceled[0] or 124)
    if not canceled[0]:
        print('guarded command timeout: whole command and children terminated; owner lock retained', file=sys.stderr)
    sys.exit(canceled[0] or 124)


def require_group_ended(pid):
    rows = subprocess.run(['/bin/ps', '-axo', 'pgid=,stat='], check=True,
                          capture_output=True, text=True, timeout=2).stdout.splitlines()
    if any(len(parts := row.split()) == 2 and parts[0] == str(pid)
           and not parts[1].startswith('Z') for row in rows):
        raise RuntimeError('guarded command termination unproven: live process group remains')

def owner_matches(path, expected):
    with open(path, encoding='utf-8', newline='') as handle:
        text = handle.read()
    return text in (expected, expected + '\n')


def verify_owner():
    path, expected = sys.argv[2:]
    try:
        if not owner_matches(path, expected):
            raise ValueError('owner mismatch')
    except (ValueError, OSError):
        print('exact owner file protocol does not match current run', file=sys.stderr)
        sys.exit(2)


def verify_guard(path=None):
    # 实际继承FD须对应本设备guard；取得同一open-description锁，父进程持续持有。
    try:
        fd = int(os.environ.get('DOUYIN_LOCK_GUARD_FD', ''))
        if fd < 3:
            raise ValueError('invalid fd')
        actual, expected = os.fstat(fd), os.stat(path if path is not None else sys.argv[2])
        if (actual.st_dev, actual.st_ino) != (expected.st_dev, expected.st_ino):
            raise ValueError('guard file mismatch')
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except (ValueError, OSError):
        print('guard descriptor ownership is not verifiable', file=sys.stderr)
        sys.exit(2)


def persist_quarantine():
    """Hold the existing device guard; publish quarantine before the legacy review marker.

    Any partially created flag stays in place and blocks all automatic cleanup.
    """
    requested, expected = Path(sys.argv[2]), sys.argv[3]
    try:
        if not requested.is_absolute() or not requested.name.endswith('.lock') or requested.is_symlink():
            raise ValueError('lock path')
        # macOS temporary fixtures may use /var's canonical /private/var alias.
        # The inherited guard inode below still pins the physical device lock.
        lock = requested.resolve(strict=True)
        directory = lock.lstat()
        if not stat.S_ISDIR(directory.st_mode) or directory.st_uid != os.geteuid() or directory.st_mode & 0o022:
            raise ValueError('lock directory')
        verify_guard(str(lock.with_suffix('.guard')))

        def sync_directory():
            fd = os.open(lock, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            try:
                current = os.fstat(fd)
                if (current.st_dev, current.st_ino) != (directory.st_dev, directory.st_ino):
                    raise ValueError('lock directory changed')
                os.fsync(fd)
            finally:
                os.close(fd)

        def read_regular(path):
            fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
            try:
                value = os.fstat(fd)
                if not stat.S_ISREG(value.st_mode) or value.st_uid != os.geteuid() or value.st_nlink != 1 or value.st_mode & 0o022 or value.st_size > 512:
                    raise ValueError('owner or marker file')
                return os.read(fd, 513)
            finally:
                os.close(fd)

        owner = read_regular(lock / 'owner')
        if owner not in (expected.encode(), (expected + '\n').encode()):
            raise ValueError('exact owner changed')
        for name in ('standalone_quarantined', 'standalone_review_required'):
            target = lock / name
            try:
                fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
            except FileExistsError:
                if read_regular(target) != owner:
                    raise ValueError('existing marker differs')
                sync_directory()
                continue
            try:
                # First persist the existence: a crash or short write remains a quarantine.
                sync_directory()
                offset = 0
                while offset < len(owner):
                    count = os.write(fd, owner[offset:])
                    if count <= 0:
                        raise ValueError('marker short write')
                    offset += count
                os.fsync(fd)
            finally:
                os.close(fd)
                sync_directory()
            if read_regular(target) != owner or read_regular(lock / 'owner') != owner:
                raise ValueError('marker readback changed')
        if read_regular(lock / 'owner') != owner or any(read_regular(lock / name) != owner for name in ('standalone_quarantined', 'standalone_review_required')):
            raise ValueError('quarantine readback')
    except (OSError, ValueError) as error:
        reason = str(error) if isinstance(error, ValueError) else 'filesystem errno ' + str(error.errno)
        print('quarantine persistence or exact-owner readback failed; partial quarantine retained: ' + reason, file=sys.stderr)
        sys.exit(2)


def stop_child():
    pid, parent = map(int, sys.argv[2:4])
    if pid <= 1 or parent <= 1:
        raise ValueError('invalid child identity')

    def send_group(sig):
        try:
            os.killpg(pid, sig)
        except ProcessLookupError:
            pass

    def send_child(sig):
        # 建组之前仍按直接孩子终止；已结束且PID易主时不能杀后来者。
        result = subprocess.run(['/bin/ps', '-o', 'ppid=', '-p', str(pid)],
                                capture_output=True, text=True, timeout=1)
        if result.returncode == 0 and result.stdout.strip() == str(parent):
            try:
                os.kill(pid, sig)
            except ProcessLookupError:
                pass

    send_group(signal.SIGTERM)
    send_child(signal.SIGTERM)
    time.sleep(0.2)
    # 业务命令可能屏蔽TERM；有界升级后再wait，不能清场时孩子还在操作UI。
    send_group(signal.SIGKILL)
    send_child(signal.SIGKILL)


# Complete MMV bytes compressed before SSH; safe_to_reap still reads all fields.
TASK_TRANSPORT_MAX_BYTES = 64 * 1024 * 1024
TASK_TRANSPORT_MAX_ENCODED = 90 * 1024 * 1024

def decode_task_transport(text):
    if len(text) > TASK_TRANSPORT_MAX_ENCODED + 1024:
        raise ValueError('task transport envelope too large')
    wire = json.loads(text)
    if (not isinstance(wire, dict)
            or set(wire) != {'version', 'encoding', 'size', 'sha256', 'data'}
            or type(wire.get('version')) is not int or wire['version'] != 1
            or wire.get('encoding') != 'gzip-base64'
            or type(wire.get('size')) is not int or not 0 <= wire['size'] <= TASK_TRANSPORT_MAX_BYTES
            or not isinstance(wire.get('sha256'), str) or len(wire['sha256']) != 64
            or any(c not in '0123456789abcdef' for c in wire['sha256'])
            or not isinstance(wire.get('data'), str) or len(wire['data']) > TASK_TRANSPORT_MAX_ENCODED):
        raise ValueError('invalid task transport envelope')
    try:
        packed = base64.b64decode(wire['data'], validate=True)
        decoder = zlib.decompressobj(16 + zlib.MAX_WBITS)
        raw = decoder.decompress(packed, TASK_TRANSPORT_MAX_BYTES + 1)
        if (len(raw) > TASK_TRANSPORT_MAX_BYTES or not decoder.eof
                or decoder.unused_data or decoder.unconsumed_tail
                or len(raw) != wire['size']
                or hashlib.sha256(raw).hexdigest() != wire['sha256']):
            raise ValueError('invalid task transport payload')
        return json.loads(raw)
    except (TypeError, UnicodeError, zlib.error) as error:
        raise ValueError('invalid task transport payload') from error

def task_transport_command(query):
    # No pipe: a failed curl must not yield a successful encoder envelope.
    program = ("import base64,gzip,hashlib,json,subprocess,sys; "
               "r=subprocess.run(['curl','-fsS','--connect-timeout','3','-m','8',sys.argv[1]],"
               "check=True,capture_output=True); "
               "b=r.stdout; "
               "assert len(b)<=64*1024*1024, 'task response too large'; "
               "print(json.dumps({'version':1,'encoding':'gzip-base64','size':len(b),"
               "'sha256':hashlib.sha256(b).hexdigest(),"
               "'data':base64.b64encode(gzip.compress(b,mtime=0)).decode('ascii')},separators=(',',':')))")
    return 'python3 -c ' + shlex.quote(program) + ' ' + shlex.quote(query)

def task_list():
    # 当前 Brain /tasks 忽略 offset：逐次扩大 limit；满页继续，超界拒绝回收。
    for limit in (200, 400, 800, 1600, 3200, 6400, 12800):
        query = 'http://localhost:5221/api/brain/tasks?status=in_progress&limit=' + str(limit)
        response = subprocess.run(
            [os.environ.get('DOUYIN_LOCK_SSH_BIN', '/usr/bin/ssh'),
             '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', 'mmv',
             task_transport_command(query)],
            check=True, capture_output=True, text=True, timeout=15)
        tasks = decode_task_transport(response.stdout)
        if not isinstance(tasks, list):
            raise ValueError('Brain response is not a task list')
        ids = []
        for task in tasks:
            if not isinstance(task, dict) or not isinstance(task.get('id'), str) or task.get('status') != 'in_progress' or not isinstance(task.get('task_type'), str):
                raise ValueError('invalid task row')
            ids.append(task['id'])
        if len(set(ids)) != len(ids):
            raise ValueError('duplicate task ids')
        if len(tasks) < limit:
            return tasks
    raise ValueError('task list remains truncated')


def device_values(value):
    serials, profiles = set(), set()
    if isinstance(value, dict):
        for key, item in value.items():
            if isinstance(item, str):
                if key in ('serial', 'phone_serial', 'device_serial', 'phoneSerial', 'deviceSerial'):
                    serials.add(item.lower())
                if key in ('profile', 'phone_profile', 'device_profile', 'phoneProfile'):
                    profiles.add(item.lower())
            nested_serials, nested_profiles = device_values(item)
            serials.update(nested_serials)
            profiles.update(nested_profiles)
    elif isinstance(value, list):
        for item in value:
            nested_serials, nested_profiles = device_values(item)
            serials.update(nested_serials)
            profiles.update(nested_profiles)
    return serials, profiles


def safe_to_reap():
    owner, serial, profile = sys.argv[2:]
    try:
        tasks = task_list()
        for task in tasks:
            raw = json.dumps(task, ensure_ascii=False).lower()
            serials, profiles = device_values(task.get('payload'))
            task_id = task['id'].lower()
            if (owner.lower() in raw or (len(task_id) >= 8 and task_id in owner.lower())
                    or serial.lower() in raw or profile.lower() in profiles):
                print('active-task')
                return 1
            if task.get('task_type') in ('qiumi_task', 'workflow_run', 'device_job') and not serials:
                # 外部手机任务字段分散；未命中本机不能据此证明属于另一手机。
                print('device-uncertain')
                return 1
        # 旧执行链未必有 Brain task；宿主上有活采收/触达进程时一律保留。
        live = subprocess.run([os.environ.get('DOUYIN_LOCK_PGREP_BIN', '/usr/bin/pgrep'), '-f', '[w]f-run.sh|[h]arvest-keyword.sh|[b]atch2.sh|[o]utreach-tick.sh|[d]iscover-keyword.sh'],
                              capture_output=True, timeout=3)
        if live.returncode != 1:
            print('local-process-or-unknown')
            return 1
        print('idle')
        return 0
    except (ValueError, OSError, subprocess.SubprocessError):
        print('brain-unavailable-or-incomplete')
        return 1


# ── 对外动作账 / 锁回执证据（1010，Brain 任务 d1b395c7）──────────────────
# 独立核验员只采信能回读的凭据：账本按行只追加（O_APPEND + flock，绝不改写已有行），
# 锁回执记下每次 lock-acquire / lock-release 的原始回执与随后 lock-status 回读原文。
LEDGER_SCHEMA = 'outward_ledger_v1'
RECEIPT_SCHEMA = 'lock_receipt_v1'
INT_FIELDS = {'x', 'y', 'wait_ms', 'rc', 'tap_rc', 'attempt_seq'}
BOOL_FIELDS = {'allow_repeat'}
RESERVED = {'schema', 'seq', 'event', 'at', 'at_epoch_ms', 'action_seq', 'prior_attempt_seqs'}


def _now():
    now = time.time()
    return datetime.datetime.fromtimestamp(now).astimezone().isoformat(timespec='milliseconds'), int(now * 1000)


def _fields(pairs):
    fields = {}
    for pair in pairs:
        key, _, value = pair.partition('=')
        if not key or key in RESERVED:
            continue
        if key in INT_FIELDS and value.lstrip('-').isdigit():
            value = int(value)
        elif key in BOOL_FIELDS:
            value = value == '1'
        fields[key] = value
    return fields


def _ledger_rows(text):
    rows = []
    for number, line in enumerate(text.splitlines(), 1):
        if not line.strip():
            continue
        try:
            rows.append(json.loads(line))
        except ValueError:
            print('outward ledger line %d is not valid JSON; refusing to guess what already happened' % number, file=sys.stderr)
            sys.exit(2)
    return rows


def outward_ledger_append():
    """precheck：只判不写（重复则记一行 refused）；attempt：点击前记账；result：点击后记结果。"""
    path, mode, *pairs = sys.argv[2:]
    if mode not in ('precheck', 'attempt', 'result'):
        sys.exit(2)
    fields = _fields(pairs)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    fd = os.open(path, os.O_CREAT | os.O_RDWR | os.O_APPEND, 0o644)
    with os.fdopen(fd, 'r+') as handle:
        fcntl.flock(handle.fileno(), fcntl.LOCK_EX)
        handle.seek(0)
        rows = _ledger_rows(handle.read())
        action = fields.get('action')
        prior = [row.get('seq') for row in rows if row.get('event') == 'attempt' and row.get('action') == action]
        at, at_ms = _now()
        row = {'schema': LEDGER_SCHEMA, 'seq': len(rows) + 1}
        code, message = 0, ''
        if mode in ('precheck', 'attempt') and prior and not fields.get('allow_repeat'):
            row.update({'event': 'refused', 'reason': 'repeat_refused', **fields, 'prior_attempt_seqs': prior})
            code, message = 3, 'prior_attempts=%d' % len(prior)
        elif mode == 'precheck':
            print('clear prior_attempts=%d' % len(prior))
            return 0
        elif mode == 'attempt':
            row.update({'event': 'attempt', **fields, 'action_seq': len(prior) + 1})
            message = 'attempt_seq=%d action_seq=%d' % (row['seq'], len(prior) + 1)
        else:
            row.update({'event': 'result', **fields})
            message = 'result_seq=%d' % row['seq']
        row.update({'at': at, 'at_epoch_ms': at_ms})
        handle.write(json.dumps(row, ensure_ascii=False) + '\n')
        handle.flush()
        os.fsync(handle.fileno())
    print(message)
    return code


def outward_ledger_read():
    path, run_id, evidence_id = sys.argv[2:]
    doc = {'schema': LEDGER_SCHEMA, 'run_id': run_id, 'evidence_id': evidence_id, 'ledger_path': path,
           'exists': os.path.exists(path), 'sha256': None, 'entries': [],
           'summary': {'attempts_by_action': {}, 'refused_by_action': {}, 'results_by_action': {}}}
    if doc['exists']:
        with open(path, 'rb') as handle:
            raw = handle.read()
        doc['sha256'] = hashlib.sha256(raw).hexdigest()
        doc['entries'] = _ledger_rows(raw.decode('utf-8'))
        names = {'attempt': 'attempts_by_action', 'refused': 'refused_by_action', 'result': 'results_by_action'}
        for row in doc['entries']:
            bucket = doc['summary'].get(names.get(row.get('event'), ''), None)
            if bucket is not None:
                bucket[row.get('action')] = bucket.get(row.get('action'), 0) + 1
    print(json.dumps(doc, ensure_ascii=False, indent=2))
    return 0


def lock_receipt():
    path, kind, run_id, evidence_id, *pairs = sys.argv[2:]
    fields = _fields(pairs)
    readback = fields.get('readback', '')
    first = readback.splitlines()[0] if readback else ''
    state = first[5:].split(' ', 1)[0] if first.startswith('lock=') else 'unknown'
    owner = next((tok[6:] for tok in first.split() if tok.startswith('owner=')), None)
    at, at_ms = _now()
    doc = {'schema': RECEIPT_SCHEMA, 'evidence_id': evidence_id, 'run_id': run_id, 'kind': kind, 'events': []}
    if os.path.exists(path):
        try:
            with open(path) as handle:
                old = json.load(handle)
            if isinstance(old.get('events'), list):
                doc['events'] = old['events']
        except (ValueError, OSError, AttributeError):
            os.replace(path, '%s.corrupt-%d' % (path, at_ms))
    event = {'seq': len(doc['events']) + 1, 'at': at, 'at_epoch_ms': at_ms, **fields,
             'result': 'ok' if fields.get('rc') == 0 else 'fail',
             'readback_command': 'lock-status', 'readback_state': state, 'readback_owner': owner}
    doc['events'].append(event)
    doc['latest'] = event
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = '%s.tmp-%d' % (path, os.getpid())
    with open(tmp, 'w') as handle:
        json.dump(doc, handle, ensure_ascii=False, indent=2)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(tmp, path)
    print('lock_receipt=%s readback_state=%s' % (evidence_id, state))
    return 0


if __name__ == '__main__':
    if sys.argv[1] == 'record-claim':
        record_claim()
    elif sys.argv[1] == 'runtime-contract':
        runtime_contract()
    elif sys.argv[1] == 'guard':
        guarded()
    elif sys.argv[1] == 'owner-check':
        verify_owner()
    elif sys.argv[1] == 'guard-check':
        verify_guard()
    elif sys.argv[1] == 'persist-quarantine':
        persist_quarantine()
    elif sys.argv[1] == 'stop':
        stop_child()
    elif sys.argv[1] == 'run':
        os.setsid()
        os.execvp(sys.argv[2], sys.argv[2:])
    elif sys.argv[1] == 'profiles':
        serials = set(sys.argv[2:])
        path = os.environ.get('DOUYIN_PHONE_REGISTRY', os.path.expanduser('~/.config/openclaw/douyin-phone-profiles.tsv'))
        with open(path, newline='') as handle:
            columns = None
            for row in csv.reader(handle, delimiter='\t', quoting=csv.QUOTE_NONE):
                if not row:
                    continue
                if row[0] in ('profile', '#profile'):
                    columns = {name.lstrip('#'): i for i, name in enumerate(row)}
                    continue
                if row[0].startswith('#'):
                    continue
                pi, si = (columns.get('profile', -1), columns.get('serial', -1)) if columns else (0, 1)
                if min(pi, si) < 0 or max(pi, si) >= len(row):
                    continue
                if row[si] in serials:
                    print(row[pi] + '\t' + row[si])
    elif sys.argv[1] == 'safe-to-reap':
        sys.exit(safe_to_reap())
    elif sys.argv[1] == 'outward-ledger-append':
        sys.exit(outward_ledger_append())
    elif sys.argv[1] == 'outward-ledger-read':
        sys.exit(outward_ledger_read())
    elif sys.argv[1] == 'lock-receipt':
        sys.exit(lock_receipt())
    else:
        sys.exit(2)
