#!/usr/bin/env python3
import hashlib
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from log_source_boundary import observe_boundary


class SourceBoundaryTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.source = self.root / 'harvest-cron.log'

    def observe(self):
        return observe_boundary(self.source, 'xian-m1', 'harvest-cron.log', 'generation-1')

    def test_complete_and_partial_utf8_lines(self):
        complete = '第一行\nsecond\n'.encode()
        self.source.write_bytes(complete + '末'.encode()[:2])
        result = self.observe()
        info = self.source.stat()
        self.assertEqual(result, {'host': 'xian-m1', 'source': 'harvest-cron.log',
            'generation': 'generation-1', 'device': info.st_dev, 'inode': info.st_ino,
            'size': len(complete) + 2, 'complete_offset': len(complete),
            'prefix_sha256': hashlib.sha256(complete).hexdigest()})

    def test_large_prefix_crosses_read_blocks(self):
        complete = b'a' * 65535 + '中\n'.encode() + b'b' * 65536 + b'\n'
        self.source.write_bytes(complete + b'partial')
        result = self.observe()
        self.assertEqual(result['complete_offset'], len(complete))
        self.assertEqual(result['prefix_sha256'], hashlib.sha256(complete).hexdigest())

    def test_complete_line_larger_than_sender_limit_is_rejected(self):
        self.source.write_bytes(b'x' * (4 * 1024 * 1024) + b'\n')
        with self.assertRaises(ValueError):
            self.observe()

    def test_oversized_complete_line_after_prior_line_is_rejected(self):
        self.source.write_bytes(b'previous\n' + b'x' * (4 * 1024 * 1024) + b'\n')
        with self.assertRaises(ValueError):
            self.observe()

    def test_complete_line_at_sender_limit_is_accepted(self):
        line = b'x' * (4 * 1024 * 1024 - 1) + b'\n'
        self.source.write_bytes(line)
        self.assertEqual(self.observe()['complete_offset'], len(line))

    def test_unfinished_line_at_sender_limit_is_rejected(self):
        for prefix in (b'', b'previous\n'):
            with self.subTest(prefix=prefix):
                self.source.write_bytes(prefix + b'x' * (4 * 1024 * 1024))
                with self.assertRaises(ValueError):
                    self.observe()

    def test_unfinished_line_below_sender_limit_is_observed(self):
        prefix = b'previous\n'
        self.source.write_bytes(prefix + b'x' * (4 * 1024 * 1024 - 1))
        result = self.observe()
        self.assertEqual(result['complete_offset'], len(prefix))
        self.assertEqual(result['prefix_sha256'], hashlib.sha256(prefix).hexdigest())

    def test_empty_and_no_complete_line_observe_zero_boundary(self):
        for data in (b'', b'partial'):
            with self.subTest(data=data):
                self.source.write_bytes(data)
                result = self.observe()
                self.assertEqual(result['size'], len(data))
                self.assertEqual(result['complete_offset'], 0)
                self.assertEqual(result['prefix_sha256'], hashlib.sha256(b'').hexdigest())

    def test_invalid_utf8_in_complete_line_rejected(self):
        self.source.write_bytes(b'bad\xff\n')
        with self.assertRaises(ValueError):
            self.observe()

    def test_invalid_identity_and_missing_file_rejected(self):
        with self.assertRaises((ValueError, OSError)):
            self.observe()
        self.source.write_bytes(b'hello\n')
        for host, name, generation in [('other', 'harvest-cron.log', 'g1'),
                                        ('xian-m1', 'other.log', 'g1'),
                                        ('xian-m1', 'harvest-cron.log', '../g1')]:
            with self.subTest(host=host, name=name, generation=generation):
                with self.assertRaises(ValueError):
                    observe_boundary(self.source, host, name, generation)

    def test_symlink_and_non_regular_file_rejected(self):
        other = self.root / 'other'; other.write_bytes(b'hello\n')
        self.source.symlink_to(other)
        with self.assertRaises((ValueError, OSError)):
            self.observe()
        self.source.unlink(); self.source.mkdir()
        with self.assertRaises((ValueError, OSError)):
            self.observe()

    def test_growth_during_read_rejected(self):
        self.source.write_bytes(b'line\n')
        original = os.pread
        def grow(fd, count, offset):
            data = original(fd, count, offset)
            with self.source.open('ab') as f:
                f.write(b'new\n')
            return data
        with patch('log_source_boundary.os.pread', side_effect=grow):
            with self.assertRaises((ValueError, OSError)):
                self.observe()

    def test_path_replacement_during_read_rejected(self):
        self.source.write_bytes(b'line\n')
        replacement = self.root / 'replacement'; replacement.write_bytes(b'line\n')
        original = os.pread
        def replace(fd, count, offset):
            data = original(fd, count, offset)
            if replacement.exists():
                replacement.replace(self.source)
            return data
        with patch('log_source_boundary.os.pread', side_effect=replace):
            with self.assertRaises((ValueError, OSError)):
                self.observe()


if __name__ == '__main__':
    unittest.main()
