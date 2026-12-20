"""双机安装闭包回退：只操作隔离目录，不连接设备。"""
import hashlib
import importlib.util
from pathlib import Path
import tempfile
import unittest

SERVICE = Path(__file__).resolve().parents[1]
NAMES = ('input-runtime-release.py', 'deployment-maintenance.py',
         'deployment-transaction.py', 'phone-lock-root.py')


class RegistryClosureRollbackTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        spec = importlib.util.spec_from_file_location('phone_transaction', SERVICE / 'deployment-transaction.py')
        self.transaction = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.transaction)

    def prepare_host(self, name, directories):
        home = self.root / name
        home.mkdir()
        entries, before = [], {}
        for directory in directories:
            folder = home / directory
            folder.mkdir(parents=True)
            for index, filename in enumerate(NAMES):
                path = folder / filename
                relative = str(path.relative_to(home))
                if index in (0, 3):
                    path.write_bytes(('old:' + relative).encode())
                    path.chmod(0o640)
                    before[relative] = path.read_bytes()
                else:
                    before[relative] = None
                raw = (SERVICE / filename).read_bytes()
                entries.append({'path': relative, 'after': {'kind': 'file',
                                'sha256': hashlib.sha256(raw).hexdigest(), 'mode': 0o755}})
        identity = {'target': name, 'source_commit': 'b' * 40,
                    'previous_source_commit': 'a' * 40,
                    'release_id': 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
                    'previous_release_id': 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'}
        self.transaction.prepare(home, 'fixture-rollback', entries, identity)
        return home, entries, before

    def test_partial_install_rolls_back_all_four_locations_and_modes(self):
        for name, directories in (('mmv', ('bin-harvest', '.openclaw/leadgen-scripts')),
                                  ('xian-m4', ('bin-harvest', '.local/bin'))):
            with self.subTest(host=name):
                home, entries, before = self.prepare_host(name, directories)
                for entry in entries[:6]:
                    path = home / entry['path']
                    path.write_bytes((SERVICE / path.name).read_bytes())
                    path.chmod(0o755)
                self.transaction.rollback(home, 'fixture-rollback')
                for relative, previous in before.items():
                    path = home / relative
                    if previous is None:
                        self.assertFalse(path.exists(), relative)
                    else:
                        self.assertEqual(path.read_bytes(), previous)
                        self.assertEqual(path.stat().st_mode & 0o777, 0o640)

    def test_unknown_writer_blocks_rollback_without_touching_other_files(self):
        home, entries, _ = self.prepare_host('xian-m4', ('bin-harvest', '.local/bin'))
        first = home / entries[0]['path']
        first.write_bytes((SERVICE / first.name).read_bytes())
        first.chmod(0o755)
        foreign = home / entries[1]['path']
        foreign.write_bytes(b'unknown writer')
        foreign.chmod(0o755)
        with self.assertRaisesRegex(ValueError, 'restore writer conflict'):
            self.transaction.rollback(home, 'fixture-rollback')
        self.assertEqual(first.read_bytes(), (SERVICE / first.name).read_bytes())
        self.assertEqual(foreign.read_bytes(), b'unknown writer')


if __name__ == '__main__':
    unittest.main()
