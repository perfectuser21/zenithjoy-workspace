import json
from pathlib import Path
import sys
import unittest

SOURCE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SOURCE))
from log_bridge_preflight import HOSTS, RECEIVER, SENDER, TARGET, verify


class PreflightTest(unittest.TestCase):
    def setUp(self):
        self.files = {}
        self.peers = {}
        for name in RECEIVER:
            self.files['mmv', 'bin/' + name] = (SOURCE / name).read_bytes()
        for host in HOSTS:
            for name in SENDER:
                self.files[host, 'bin-harvest/' + name] = (SOURCE / name).read_bytes()
            source = 'harvest-cron.log'
            binding = dict(host=host, generation='v1', target=TARGET, starts={source: 15})
            self.peers[host] = binding
            observation = dict(host=host, generation='v1', source=source, complete_offset=15)
            self.files[host, '.config/zenithjoy/log-bridge-source.json'] = json.dumps(
                dict(binding, target_host='mmv', observations={source: observation})).encode()

    def read(self, host, path):
        if path == '.config/zenithjoy/log-bridge-peers.json':
            return json.dumps(self.peers).encode()
        return self.files[host, path]

    def test_reject_old_module(self):
        verify(SOURCE, self.read)
        self.files['xian-m1', 'bin-harvest/log_chunk_sender.py'] = b'old'
        with self.assertRaisesRegex(ValueError, '版本'):
            verify(SOURCE, self.read)

    def test_reject_other_cursor(self):
        self.peers['xian-m4']['starts']['harvest-cron.log'] = 16
        with self.assertRaisesRegex(ValueError, '起点'):
            verify(SOURCE, self.read)


if __name__ == '__main__':
    unittest.main()
