"""隔离真实 flock 回归：台账写入不得在设备维护解锁期间切代。"""
from contextlib import contextmanager
import importlib.util
import fcntl
import os
from pathlib import Path
import subprocess
import sys
import unittest
from unittest.mock import patch

fixture_path = Path(__file__).with_name('deployment-maintenance.test.py')
spec = importlib.util.spec_from_file_location('maintenance_fixture', fixture_path)
fixture = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixture)

class RegistryGuardTest(unittest.TestCase):
    def setUp(self):
        self.case = fixture.MaintenanceTest('runTest')
        self.case.setUp()
        self.addCleanup(self.case.doCleanups)

    def test_registry_writer_cannot_switch_generation_during_device_release(self):
        config = self.case.registry.parent
        root = config / '.phone-registry-generations'
        first = root / ('a' * 64) / 'profiles.tsv'
        first.parent.mkdir(parents=True)
        self.case.registry.rename(first)
        second = root / ('b' * 64) / 'profiles.tsv'
        second.parent.mkdir(parents=True)
        second.write_text(first.read_text() + 'p3\tSERIAL3\ttrue\n')
        (first.parent / 'accounts.tsv').write_text('p1\t100\n')
        (second.parent / 'accounts.tsv').write_text('p1\t200\n')
        current = config / '.phone-registry-current'
        current.symlink_to(first.parent.relative_to(config), target_is_directory=True)
        self.case.registry.symlink_to('.phone-registry-current/profiles.tsv')
        (config / 'douyin-account-routes.tsv').symlink_to('.phone-registry-current/accounts.tsv')
        registry_guard = config / '.phone-registry-agent.guard'
        registry_guard.touch(mode=0o600)
        self.case.acquire()
        original_guards = self.case.module.guards
        attempts = []
        writer = '''import fcntl, os, pathlib, sys
guard, current, destination = map(pathlib.Path, sys.argv[1:])
with guard.open('a') as handle:
 try: fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
 except BlockingIOError: sys.exit(19)
 temporary = current.with_name('.writer-next')
 temporary.symlink_to(destination, target_is_directory=True)
 os.replace(temporary, current)
'''
        @contextmanager
        def race(record):
            with original_guards(record) as check:
                result = subprocess.run([sys.executable, '-c', writer, str(registry_guard),
                                         str(current), str(second.parent)], capture_output=True, timeout=5)
                attempts.append(result.returncode)
                yield check
        with patch.object(self.case.module, 'guards', race):
            result = self.case.module.release(self.case.home, 't1', self.case.registry, self.case.locks)
        self.assertTrue(result['released'])
        self.assertEqual(attempts, [19], '台账写入必须等待设备维护释放结束')
        self.assertEqual(self.case.registry.resolve(), first)

    def test_missing_symlink_hardlink_or_writable_guard_never_releases_owners(self):
        self.case.acquire()
        guard = self.case.registry.parent / '.phone-registry-agent.guard'
        for kind in ('missing', 'symlink', 'hardlink', 'writable'):
            with self.subTest(kind=kind):
                if guard.exists() or guard.is_symlink():
                    guard.unlink()
                alias = guard.with_name('guard-alias')
                if alias.exists() or alias.is_symlink():
                    alias.unlink()
                if kind == 'symlink':
                    alias.touch(mode=0o600)
                    guard.symlink_to(alias)
                elif kind == 'hardlink':
                    guard.touch(mode=0o600)
                    os.link(guard, alias)
                elif kind == 'writable':
                    guard.touch(mode=0o600)
                    guard.chmod(0o666)
                with self.assertRaisesRegex(ValueError, 'registry guard'):
                    self.case.module.release(self.case.home, 't1', self.case.registry, self.case.locks)
                self.assertEqual(len(list(self.case.locks.glob('*.lock'))), 2)

    def test_busy_registry_guard_preserves_all_owners_and_releases_cleanly(self):
        self.case.acquire()
        guard = self.case.registry.parent / '.phone-registry-agent.guard'
        code = "import fcntl,sys; f=open(sys.argv[1],'a'); fcntl.flock(f,fcntl.LOCK_EX); print('held',flush=True); sys.stdin.read()"
        process = subprocess.Popen([sys.executable, '-u', '-c', code, str(guard)],
                                   stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        try:
            self.assertEqual(process.stdout.readline().strip(), 'held')
            with self.assertRaisesRegex(ValueError, 'registry guard busy'):
                self.case.module.release(self.case.home, 't1', self.case.registry, self.case.locks)
            self.assertEqual(len(list(self.case.locks.glob('*.lock'))), 2)
        finally:
            process.stdin.close()
            process.wait(timeout=5)
            process.stdout.close()
        self.assertTrue(self.case.module.release(self.case.home, 't1', self.case.registry, self.case.locks)['released'])

    def test_guard_replacement_after_device_flocks_preserves_all_owners(self):
        self.case.acquire()
        guard = self.case.registry.parent / '.phone-registry-agent.guard'
        original = self.case.module.guards
        @contextmanager
        def race(record):
            with original(record) as check:
                guard.rename(guard.with_name('old-guard'))
                guard.touch(mode=0o600)
                yield check
        with patch.object(self.case.module, 'guards', race):
            with self.assertRaisesRegex(ValueError, 'registry guard'):
                self.case.module.release(self.case.home, 't1', self.case.registry, self.case.locks)
        self.assertEqual(len(list(self.case.locks.glob('*.lock'))), 2)

    def test_uncooperative_registry_replacement_during_release_preserves_owners(self):
        self.case.acquire()
        registry = self.case.registry
        original = self.case.module.guards
        @contextmanager
        def race(record):
            with original(record) as check:
                replacement = registry.with_name('foreign-registry')
                replacement.write_text(registry.read_text() + 'p3\tSERIAL3\ttrue\n')
                os.replace(replacement, registry)
                yield check
        with patch.object(self.case.module, 'guards', race):
            with self.assertRaisesRegex(ValueError, 'registry changed'):
                self.case.module.release(self.case.home, 't1', registry, self.case.locks)
        self.assertEqual(len(list(self.case.locks.glob('*.lock'))), 2)

    def test_nonmaintenance_input_barrier_holds_registry_guard_and_detects_account_only_switch(self):
        config = self.case.registry.parent
        root = config / '.phone-registry-generations'
        first = root / ('a' * 64)
        second = root / ('b' * 64)
        first.mkdir(parents=True)
        second.mkdir(parents=True)
        raw = self.case.registry.read_text()
        self.case.registry.unlink()
        for directory, account in ((first, 'first'), (second, 'second')):
            (directory / 'profiles.tsv').write_text(raw)
            (directory / 'accounts.tsv').write_text(account)
        current = config / '.phone-registry-current'
        current.symlink_to(first.relative_to(config), target_is_directory=True)
        self.case.registry.symlink_to('.phone-registry-current/profiles.tsv')
        (config / 'douyin-account-routes.tsv').symlink_to('.phone-registry-current/accounts.tsv')
        tool = self.case.input_tool()
        guard = config / '.phone-registry-agent.guard'
        code = "import fcntl,sys; f=open(sys.argv[1],'a'); fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)"
        with tool.device_barrier(self.case.registry, self.case.locks) as verify:
            child = subprocess.run([sys.executable, '-c', code, str(guard)], capture_output=True, timeout=5)
            self.assertEqual(child.returncode, 1)
            self.assertIn(b'BlockingIOError', child.stderr)
            replacement = config / '.uncooperative-next'
            replacement.symlink_to(second.relative_to(config), target_is_directory=True)
            os.replace(replacement, current)
            with self.assertRaisesRegex(ValueError, 'registry changed'):
                verify()

    def test_registry_guard_is_released_when_operation_raises(self):
        guard = self.case.registry.parent / '.phone-registry-agent.guard'
        with self.assertRaisesRegex(RuntimeError, 'fixture'):
            with self.case.module.registry_guard(self.case.registry):
                raise RuntimeError('fixture')
        with guard.open('a') as handle:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)

    def test_guard_token_cannot_authorize_another_registry(self):
        other = self.case.home / 'other-registry.tsv'
        other.write_text(self.case.registry.read_text())
        with self.case.module.registry_guard(self.case.registry) as token:
            with self.assertRaisesRegex(ValueError, 'scope mismatch'):
                token.check(other)
        self.assertFalse(list(self.case.locks.glob('*.lock')))

    def test_mismatched_account_pointer_preserves_owners(self):
        config = self.case.registry.parent
        generation = config / '.phone-registry-generations' / ('a' * 64)
        generation.mkdir(parents=True)
        self.case.registry.rename(generation / 'profiles.tsv')
        (generation / 'accounts.tsv').write_text('p1\t100\n')
        (config / '.phone-registry-current').symlink_to(generation.relative_to(config), target_is_directory=True)
        self.case.registry.symlink_to('.phone-registry-current/profiles.tsv')
        accounts = config / 'douyin-account-routes.tsv'
        accounts.symlink_to('.phone-registry-current/accounts.tsv')
        self.case.acquire()
        accounts.unlink()
        accounts.symlink_to('.phone-registry-current/profiles.tsv')
        with self.assertRaisesRegex(ValueError, 'registry table pointer invalid'):
            self.case.module.release(self.case.home, 't1', self.case.registry, self.case.locks)
        self.assertEqual(len(list(self.case.locks.glob('*.lock'))), 2)


if __name__ == '__main__':
    unittest.main()
