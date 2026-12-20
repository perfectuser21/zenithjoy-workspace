"""仅在测试创建的双机根内运行。无 GUI、SSH、Brain 或发布凭据。"""
import importlib.util
import json
import os
from pathlib import Path
import sys
import subprocess
from unittest.mock import patch

service = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(service))
from log_live_projection import LiveProjection

spec = importlib.util.spec_from_file_location('local_host', service / 'deployment-host.py')
host = importlib.util.module_from_spec(spec)
spec.loader.exec_module(host)
tx = host.tx
top = Path.cwd()
assert top.parent == Path('/tmp').resolve() and top.name.startswith('first-migration-')
fixture = json.load(sys.stdin)
targets = ('mmv', 'xian-m4')
homes = {name: top / name for name in targets}
assert fixture['homes'] == {k: str(v) for k, v in homes.items()}
old, new = fixture['old'], fixture['next']
link = '.codex-team1/skills/multi-platform-publish'
skill = '.agents/skills/multi-platform-publish/SKILL.md'
bridge = homes['mmv'] / '.local/share/zenithjoy/log-bridge'
legacy = '.openclaw/leadgen-scripts/'
sealed = 'v1-preserved'
source = top / 'source' / 'services/phone-adb-controller'
blobs = {tx.digest(p.read_bytes()): p.read_bytes() for p in source.rglob('*') if p.is_file()}
handoff = 'commander/wf-agent-handoff.py'
prior_bytes = (top / 'previous-handoff').read_bytes()
blobs[tx.digest(prior_bytes)] = prior_bytes
commander = json.dumps(old['commander'], separators=(',', ':')).encode()
blobs[tx.digest(commander)] = commander


def reject(fn, reason):
    try:
        fn()
    except ValueError as error:
        assert reason in str(error), error
    else:
        raise AssertionError(reason)


def state(version):
    # 只隔离 launchctl 观察。目标、文件、别名和 Commander 均由真读回器验证。
    with patch.object(host, 'gui_state', return_value=None):
        results = {name: host.current(home, name) for name, home in homes.items()}
    manifests = {name: value['manifest'] for name, value in results.items()}
    assert manifests == version['manifests']
    assert results['mmv'].get('commander_manifest') == (old['commander'] if version is old else None)
    entry = homes['mmv'] / link
    expected = homes['mmv'] / '.local/share/zenithjoy/publish-releases' / version['sha'] / skill
    assert entry.is_symlink() and entry.readlink() == expected.parent
    assert (entry / 'SKILL.md').read_bytes() == (top / 'source' / skill).read_bytes()
    return manifests


def write(home, entry):
    after = entry['after']
    path = tx.safe_path(home, entry['path'], leaf_link=True)
    if after['kind'] == 'symlink':
        tx.validate_link(home, entry['path'], after)
        tx.durable_mkdir(path.parent)
        tmp = path.with_name('codex-stage')
        tmp.symlink_to(after['target'])
        os.replace(tmp, path)
    else:
        tx.atomic_bytes(path, blobs[after['sha256']], after['mode'])
    assert tx.describe(path) == after


def seed():
    for version in (old, new):
        path = homes['mmv'] / '.local/share/zenithjoy/publish-releases' / version['sha'] / skill
        tx.atomic_bytes(path, (top / 'source' / skill).read_bytes())
    for target, home in homes.items():
        home.mkdir(exist_ok=True)
        for entry in old['writes'][target]:
            if entry['after']['kind'] == 'missing':
                assert entry['path'] in tx.MANIFESTS
                tx.atomic_bytes(home / entry['path'], tx.canonical(old['manifests'][target]))
            else:
                write(home, entry)
    tx.durable_mkdir(bridge)
    LiveProjection(bridge, 'xian-m4', 'first').initialize({'harvest-cron.log': 0})
    append(0, b'before\n')
    return state(old)


def append(offset, data):
    ack = LiveProjection(bridge, 'xian-m4', 'first').accept(
        'xian-m4', 'harvest-cron.log', 'first', offset, data, tx.digest(data))
    assert ack['end_offset'] == offset + len(data)


def identity(name):
    return dict(protocol=tx.V2, target=name, source_commit=new['sha'], previous_source_commit=old['sha'],
                release_id=new['manifests'][name]['release_id'], previous_release_id=old['manifests'][name]['release_id'])


def validate_baseline():
    for target, home in homes.items():
        def direct():
            tx.prepare(home, 'unsafe', new['writes'][target], identity(target))
        reject(direct, 'retired helper bytes')
        prior = home / 'bin-harvest' / handoff
        assert prior.read_bytes() == prior_bytes
        held = home / 'held-v1-handoff'
        prior.rename(held)
        try:
            reject(direct, 'retired file present')
        finally:
            held.rename(prior)
        assert not tx.active_file(home).exists()
    mmv = homes['mmv']
    for path in (mmv / '.openclaw/commander', mmv / legacy / 'wf-run.sh',
                 homes['xian-m4'] / 'bin-harvest/wf-run.sh'):
        missing = path.with_name('missing-fixture')
        path.rename(missing)
        try:
            state(old)
        except FileNotFoundError as error:
            assert str(error.filename).startswith(str(path))
        else:
            raise AssertionError('incomplete V1 was accepted')
        finally:
            missing.rename(path)
    for relative, reason in [(legacy + 'leadgen-client.mjs', 'previous runtime bytes differ'),
                             ('.openclaw/commander/wf-v2.py', 'previous Commander bytes differ')]:
        path = mmv / relative
        data, mode = tx.regular(path)
        tx.atomic_bytes(path, data + b'drift', mode)
        reject(lambda: state(old), reason)
        tx.atomic_bytes(path, data, mode)
    alias = mmv / legacy / 'deployment-manifest.json'
    data, mode = tx.regular(alias)
    tx.atomic_bytes(alias, tx.canonical(dict(old['manifests']['mmv'], protocol=tx.V2)))
    reject(lambda: state(old), 'previous aliases disagree')
    tx.atomic_bytes(alias, data, mode)
    state(old)


def unchanged():
    mmv = homes['mmv']
    assert tx.regular(mmv / '.openclaw/commander/runtime-manifest.json')[0] == commander
    assert tx.regular(mmv / '.openclaw/commander/wf-v2.py')[0] == (source / 'commander/wf-v2.py').read_bytes()
    assert tx.regular(mmv / legacy / 'deployment-manifest.json')[0] == tx.canonical(old['manifests']['mmv'])
    for f in old['manifests']['mmv']['files']:
        assert tx.digest(tx.regular(mmv / legacy / f['deployed_path'])[0]) == f['content_sha256']


def steps(transaction):
    # 隔离演练的目录交接，不在生产后端放开跨版本恢复。
    for name, home in homes.items():
        (home / 'bin-harvest').rename(home / sealed)
        yield name + ':sealed'
    for name, home in homes.items():
        stale = home / 'bin-harvest' / handoff
        tx.atomic_bytes(stale, prior_bytes)
        reject(lambda: tx.prepare(home, 'stale', new['writes'][name], identity(name)), 'retired helper bytes')
        assert not tx.active_file(home).exists()
        stale.unlink()
        entries = new['writes'][name]
        for helper in tx.FROZEN_HELPERS:
            wrong_sha = tx.digest(prior_bytes) if helper == handoff else '0'*64
            wrong = [dict(row, after=dict(row['after'], sha256=wrong_sha))
                     if row['path'] == 'bin-harvest/' + helper else row for row in entries]
            reject(lambda: tx.prepare(home, 'drift', wrong, identity(name)), 'retired helper bytes')
            assert not tx.active_file(home).exists()
        tx.prepare(home, transaction, entries, identity(name))
        yield name + ':prepared'
    for name, home in homes.items():
        for row in new['writes'][name]:
            if row['after']['kind'] == 'file':
                write(home, row)
        tx.verify_retirement(home, identity(name))
        yield name + ':files'
    write(homes['mmv'], next(r for r in new['writes']['mmv'] if r['path'] == link))
    yield 'mmv:codex'
    for name, home in homes.items():
        manifest = new['manifests'][name]
        for row in new['writes'][name]:
            if row['after']['kind'] != 'missing':
                continue
            relative = row['path']
            for f in manifest['files']:
                assert tx.digest(tx.regular((home / relative).parent / f['deployed_path'])[0]) == f['content_sha256']
            data = tx.canonical(manifest)
            tx.authorize(home, transaction, relative, dict(kind='file', mode=0o600, sha256=tx.digest(data)))
            tx.atomic_bytes(home / relative, data)
        yield name + ':manifest'
    for name, home in homes.items():
        tx.commit(home, transaction)
        yield name + ':committed'


def restore(transaction):
    for home in reversed(list(homes.values())):
        if tx.active_file(home).exists():
            tx.rollback(home, transaction, explicit=True)
    for name, home in homes.items():
        if tx.active_file(home).exists():
            tx.release(home, transaction, old['manifests'][name]['release_id'])
        if (home / sealed).exists():
            current = home / 'bin-harvest'
            if current.exists():
                assert not any(p.is_file() or p.is_symlink() for p in current.rglob('*'))
                current.rename(home / ('empty-' + transaction))
            (home / sealed).rename(current)
        assert not tx.active_file(home).exists()
    unchanged()
    return state(old)


def exercise():
    validate_baseline()
    stops = []
    for count in range(1, 12):
        transaction = 'pause-' + str(count)
        child = subprocess.run([sys.executable, '-I', '-B', __file__, 'stop', str(count)],
                               input=json.dumps(fixture), text=True, stdout=subprocess.PIPE, timeout=15)
        assert child.returncode == 97, child.returncode
        stops.append(child.stdout.strip())
        unchanged()
        restore(transaction)
    list(steps('complete'))
    unchanged()
    append(7, b'after\n')
    return dict(stops=stops, manifests=state(new))


def rollback():
    state(new)
    before = restore('complete')
    append(7, b'after\n')
    assert (bridge / 'xian-m4-live.log').read_bytes() == b'[xian-m4] before\n[xian-m4] after\n'
    return before


if sys.argv[1] == 'stop':
    count = int(sys.argv[2])
    for i, label in enumerate(steps('pause-' + str(count)), 1):
        if i == count:
            print(label, flush=True)
            os._exit(97)  # 不执行清理，必须从另一个进程读盘恢复
    raise AssertionError('unreachable interruption')

print(json.dumps({'seed': seed, 'exercise': exercise, 'rollback': rollback}[sys.argv[1]]()))
