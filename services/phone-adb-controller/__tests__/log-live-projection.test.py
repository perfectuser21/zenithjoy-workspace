import hashlib
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from log_live_projection import LiveProjection
from log_chunk_sender import LogChunkSender

HOST = 'xian-m4'
FIRST = 'harvest-cron.log'
SECOND = 'outreach.log'


class ProjectionTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.live = self.root / (HOST + '-live.log')
        self.live.write_bytes(b'old\n')
        self.bridge = LiveProjection(self.root, HOST, 'run1')
        self.bridge.initialize({FIRST: 4, SECOND: 0})

    def send(self, source, offset, data):
        return self.bridge.accept(HOST, source, 'run1', offset, data, hashlib.sha256(data).hexdigest())

    def test_restart_lost_ack_two_sources(self):
        source = self.root / FIRST
        source.write_bytes(b'old\n')
        def sender():
            return LogChunkSender(source, self.root, HOST, FIRST, 'run1', self.bridge.accept)
        sender().initialize(4)
        with source.open('ab') as f:
            f.write(b'one\n')
        sender().send_once()
        with source.open('ab') as f:
            f.write(b'during\npart')
        self.bridge = LiveProjection(self.root, HOST, 'run1')
        self.send(SECOND, 0, b'other\n')
        sender().send_once()
        self.send(FIRST, 8, b'during\n')
        with source.open('ab') as f:
            f.write(b'ial\n')
        sender().send_once()
        self.assertEqual(self.live.read_bytes(), b'old\n[xian-m4] one\n[xian-m4] other\n[xian-m4] during\n[xian-m4] partial\n')

    def test_crash_mid_append_then_other_source(self):
        def interrupt(fd, data):
            import os
            os.write(fd, data[:6])
            raise OSError('interrupted')
        with patch('log_live_projection._append', interrupt), self.assertRaises(OSError):
            self.send(FIRST, 4, b'a\nb\n')
        self.bridge = LiveProjection(self.root, HOST, 'run1')
        self.send(SECOND, 0, b'c\n')
        self.send(FIRST, 4, b'a\nb\n')
        self.assertEqual(self.live.read_bytes(), b'old\n[xian-m4] a\n[xian-m4] b\n[xian-m4] c\n')

    def test_reject_changed_output_and_wrong_source(self):
        with self.assertRaises(ValueError):
            self.bridge.accept('xian-m1', FIRST, 'run1', 4, b'a\n', hashlib.sha256(b'a\n').hexdigest())
        self.live.write_bytes(b'bad\n')
        with self.assertRaises(ValueError):
            self.send(FIRST, 4, b'a\n')
        self.assertEqual(self.live.read_bytes(), b'bad\n')


if __name__ == '__main__':
    unittest.main()
