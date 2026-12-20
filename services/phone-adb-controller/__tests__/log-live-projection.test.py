import hashlib
import json
import subprocess
from types import SimpleNamespace
import mmap
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import log_bridge_push
import log_bridge_receive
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

    def history(self):
        self.source = self.root / FIRST
        self.source.write_bytes(b'old\n' + b'x' * 262143 + b'\n')
        self.sender = LogChunkSender(self.source, self.root, HOST, FIRST, 'run1', self.bridge.accept)
        self.sender.initialize(4)
        self.sender.send_once()
        self.chunk = next(self.root.rglob('*.chunk'))
        self.files = dict(source=self.source, live=self.live, chunk=self.chunk)

    def count_reads(self, action):
        measured = dict.fromkeys(self.files, 0)
        inodes = {path.stat().st_ino: key for key, path in self.files.items()}

        def track(call):
            def read(fd, *args):
                data = call(fd, *args)
                label = inodes.get(os.fstat(fd).st_ino)
                if label:
                    measured[label] += len(data)
                return data
            return read

        with patch.object(os, 'read', track(os.read)), patch.object(os, 'pread', track(os.pread)):
            action()
        return measured

    def test_idle_and_small_append_only_reuse_within_content_checks(self):
        self.history()
        idle = self.count_reads(self.sender.send_once)
        with self.source.open('ab') as f:
            f.write(b'next\n')
        growth = self.count_reads(self.sender.send_once)
        self.assertEqual(self.sender.position(), self.source.stat().st_size)
        self.assertTrue(self.live.read_bytes().endswith(b'[xian-m4] next\n'))
        # mmap 可在元数据不变时改写内容，空闲也必须核验，禁止跨次使用缓存。
        self.assertEqual(idle['source'], 262148)
        # 发送前准备、落盘后、确认后各核验一次；投影写前、写后各一次。
        # 接收端保留发布前、发布后和补写前对历史分块的完整扫描。
        self.assertEqual(growth['chunk'], 3 * 262144)
        for key, passes in [('source', 3), ('live', 2)]:
            with self.subTest(key=key, growth=growth):
                self.assertLessEqual(growth[key], passes * self.files[key].stat().st_size + 1024)
                self.assertGreaterEqual(growth[key], passes * 262144)

    def test_same_size_same_mtime_rewrites_rejected(self):
        self.history()
        for label, path in self.files.items():
            original = path.read_bytes()
            stat = path.stat()
            path.write_bytes(b'!' + original[1:])
            os.utime(path, ns=(stat.st_atime_ns, stat.st_mtime_ns))
            with self.subTest(label=label), self.assertRaises(ValueError):
                if label == 'source':
                    self.sender.send_once()
                else:
                    self.send(FIRST, 4 + 262144, b'new\n')
            path.write_bytes(original)
        self.assertEqual(self.sender.position(), 4 + 262144)

    def test_changed_prefix_plus_growth_does_not_hide_overwrite(self):
        self.history()
        with self.source.open('r+b') as f:
            f.write(b'!')
            f.seek(0, os.SEEK_END)
            f.write(b'next\n')
        with self.assertRaises(ValueError):
            self.sender.send_once()
        self.assertEqual(self.sender.position(), 4 + 262144)

    def test_cold_start_and_explicit_readback_do_not_trust_warm_state(self):
        self.history()
        cold = LogChunkSender(self.source, self.root, HOST, FIRST, 'run1', self.bridge.accept)
        self.assertGreaterEqual(self.count_reads(cold.send_once)['source'], self.source.stat().st_size)
        other = LiveProjection(self.root, HOST, 'run1')
        offset = self.source.stat().st_size
        def deliver():
            other.accept(HOST, FIRST, 'run1', offset, b'z\n', hashlib.sha256(b'z\n').hexdigest())
        reads = self.count_reads(deliver)
        self.assertGreaterEqual(reads['live'], 2 * 262144)
        self.assertGreaterEqual(reads['chunk'], 262144)
        def recover():
            chunks = other.receiver.read_chunks(HOST, FIRST, 'run1')
            self.assertEqual(chunks, [self.chunk.read_bytes(), b'z\n'])
        self.assertGreaterEqual(self.count_reads(recover)['chunk'], 262144)

    def test_append_while_reading_does_not_lose_or_mix_blocks(self):
        self.history()
        with self.source.open('ab') as f:
            f.write(b'next\n')
        read = os.pread
        changed = []
        def append(fd, size, offset):
            data = read(fd, size, offset)
            if not changed and os.fstat(fd).st_ino == self.source.stat().st_ino:
                changed.append(True)
                with self.source.open('ab') as f:
                    f.write(b'last\n')
            return data
        with patch.object(os, 'pread', append):
            self.sender.send_once()
        self.sender.send_once()
        self.assertEqual(self.sender.position(), self.source.stat().st_size)
        self.assertTrue(self.live.read_bytes().endswith(b'[xian-m4] next\n[xian-m4] last\n'))

    def test_interrupted_before_projection_intent_replays_pending_once(self):
        self.history()
        offset = self.sender.position()
        with self.source.open('ab') as f:
            f.write(b'end\n')
        with patch('log_live_projection._save', side_effect=OSError('power loss')), self.assertRaises(OSError):
            self.sender.send_once()
        self.assertEqual(self.sender.position(), offset)
        self.assertEqual(len(self.bridge.receiver.read_chunks(HOST, FIRST, 'run1')), 2)
        new = LiveProjection(self.root, HOST, 'run1')
        self.sender.deliver = new.accept
        self.sender.send_once()
        self.assertEqual(self.sender.position(), offset + 4)
        self.assertEqual(self.live.read_bytes().count(b'[xian-m4] end\n'), 1)

    def test_mapped_overwrite_never_advances_or_appends(self):
        for label in ('source', 'chunk', 'live'):
            for mode in ('first', 'second', 'flush'):
                with self.subTest(label=label, mode=mode), tempfile.TemporaryDirectory() as tmp:
                    root = Path(tmp)
                    source = root / FIRST
                    source.write_bytes(b'junk\n')
                    projection = LiveProjection(root, HOST, 'run1')
                    projection.initialize({FIRST: 0})
                    sender = LogChunkSender(source, root, HOST, FIRST, 'run1', projection.accept)
                    sender.initialize(0)
                    sender.send_once()
                    live = root / projection.name
                    paths = dict(source=source, chunk=next(root.rglob('*.chunk')), live=live)
                    with paths[label].open('r+b') as f, mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_WRITE) as buf:
                        if mode == 'second':
                            buf[0] = buf[0]
                        if label == 'source':
                            sender.send_once()
                        else:
                            projection.accept(HOST, FIRST, 'run1', 0, b'junk\n', hashlib.sha256(b'junk\n').hexdigest())
                        buf[0] = ord('X')
                        if mode == 'flush':
                            buf.flush()
                        self.assertEqual(paths[label].read_bytes()[0], ord('X'))
                        old_live = live.read_bytes()
                        old_state = (root / projection.state).read_bytes()
                        if label == 'live':
                            with self.assertRaises(ValueError):
                                projection.accept(HOST, FIRST, 'run1', 0, b'junk\n', hashlib.sha256(b'junk\n').hexdigest())
                        with self.assertRaises(ValueError):
                            if label == 'source':
                                sender.send_once()
                            else:
                                projection.accept(HOST, FIRST, 'run1', 5, b'next\n', hashlib.sha256(b'next\n').hexdigest())
                        self.assertEqual(sender.position(), 5)
                        self.assertEqual(live.read_bytes(), old_live)
                        self.assertEqual((root / projection.state).read_bytes(), old_state)
                        self.assertEqual(len(list(root.rglob('*.chunk'))), 1)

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


class PushScheduleTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name)
        self.source = self.home / FIRST
        self.source.write_bytes(b'x' * 262143 + b'\n')
        info = self.source.stat()
        self.target = self.home / 'remote'
        self.target.mkdir()
        self.live = self.target / (HOST + '-live.log')
        observed = dict(host=HOST, source=FIRST, generation='run1', device=info.st_dev,
                        inode=info.st_ino, size=info.st_size, complete_offset=info.st_size,
                        prefix_sha256=hashlib.sha256(self.source.read_bytes()).hexdigest())
        self.cfg = dict(host=HOST, target=str(self.target), target_host='fixture', generation='run1',
                        starts={FIRST: info.st_size}, observations={FIRST: observed})
        path = self.home / '.config/zenithjoy/log-bridge-source.json'
        path.parent.mkdir(parents=True)
        path.write_text(json.dumps(self.cfg))
        self.now = 0
        self.calls = []
        self.append_times = []

    def run_push(self, on_sleep, *, fail_once=False):
        class Stop(Exception):
            pass

        def sleep(seconds):
            self.assertGreater(seconds, 0)
            self.now += seconds
            if on_sleep(self.now):
                raise Stop()

        def request(*args, **kwargs):
            req = json.loads(kwargs['input'])
            response = log_bridge_receive.receive(req, self.cfg)
            if req['op'] == 'append':
                self.append_times.append(self.now)
                if fail_once and len(self.append_times) == 1:
                    raise subprocess.TimeoutExpired('fixture', 1)
            return SimpleNamespace(stdout=json.dumps(response).encode())

        send = LogChunkSender.send_once
        def counted(sender):
            self.calls.append(self.now)
            return send(sender)

        clock = SimpleNamespace(monotonic=lambda: self.now, sleep=sleep)
        with patch.object(log_bridge_push, 'time', clock), patch.object(Path, 'home', return_value=self.home), \
                patch.object(log_bridge_push.subprocess, 'run', request), patch.object(LogChunkSender, 'send_once', counted):
            try:
                log_bridge_push.push(HOST, self.home, 'fixture', str(self.target), 1)
            except Stop:
                pass

    def test_idle_budget_and_immediate_growth_retry(self):
        def tick(now):
            if now == 2.5:
                with self.source.open('ab') as f:
                    f.write(b'new\n')
            return now >= 4.5
        self.run_push(tick, fail_once=True)
        self.assertEqual(self.append_times, [2.5, 3.5])
        self.assertEqual(self.calls, [0, 2, 2.5, 3.5, 4])
        self.assertEqual(self.live.read_bytes(), b'[xian-m4] new\n')

    def test_idle_state_replacement_forces_verification(self):
        def tick(now):
            if now == 0.5:
                state = next((self.home / '.local/share/zenithjoy/log-bridge-state').glob('*.json'))
                replacement = state.with_suffix('.replacement')
                replacement.write_bytes(state.read_bytes())
                replacement.replace(state)
            return now >= 1.5
        self.run_push(tick)
        self.assertEqual(self.calls, [0, 0.5])
        self.assertEqual(self.append_times, [])

    def test_idle_mapped_rewrite_detected_by_deadline_or_before_delivery(self):
        with self.source.open('r+b') as f, mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_WRITE) as buf:
            def tick(now):
                if now == 0.5:
                    buf[0] = ord('!')
                return now > 2
            with self.assertRaises(ValueError):
                self.run_push(tick)
        self.assertLessEqual(self.now, 2)
        self.assertEqual(self.append_times, [])
        self.assertEqual(self.live.read_bytes(), b'')

    def test_idle_truncation_not_delayed(self):
        def tick(now):
            if now == 0.5:
                self.source.write_bytes(b'')
            return now > 2
        with self.assertRaises(ValueError):
            self.run_push(tick)
        self.assertEqual(self.calls, [0, 0.5])
        self.assertEqual(self.append_times, [])


if __name__ == '__main__':
    unittest.main()
