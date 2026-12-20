"""接收侧合同先行测试：纯临时目录，不连接远端或业务数据库。"""
import hashlib
import importlib.util
import base64
from concurrent.futures import ThreadPoolExecutor
import multiprocessing
from pathlib import Path
import tempfile
import threading
import tracemalloc
import unittest
from unittest.mock import patch
import os
import stat

SOURCE = Path(__file__).resolve().parents[1] / 'log_chunk_receiver.py'
SPEC = importlib.util.spec_from_file_location('log_chunk_receiver', SOURCE)
receiver_module = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(receiver_module)


def accept_in_process(root, host, source, generation, data, barrier, result):
    try:
        instance = receiver_module.LogChunkReceiver(Path(root))
        barrier.wait(timeout=10)
        ack = instance.accept(host, source, generation, 0, data,
                              hashlib.sha256(data).hexdigest())
        result.put(('accepted', data, ack))
    except (ValueError, RuntimeError, OSError) as error:
        result.put(('rejected', data, str(error)))


def terminate_after_publish_link(root, host, source, generation, mode):
    instance = receiver_module.LogChunkReceiver(Path(root))
    original_unlink = os.unlink

    def terminate_temporary(name, *args, **kwargs):
        if str(name).startswith('.tmp-'):
            os._exit(73)
        return original_unlink(name, *args, **kwargs)

    with patch.object(receiver_module.os, 'unlink', side_effect=terminate_temporary):
        if mode == 'start':
            instance.initialize(host, source, generation, 17)
        else:
            payload = b'actual-process-interruption\n'
            instance.accept(host, source, generation, 0, payload, hashlib.sha256(payload).hexdigest())
    os._exit(74)


class ReceiverContract(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='log-receiver-contract-')
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.receiver = receiver_module.LogChunkReceiver(self.root)
        self.host = 'xian-m4'
        self.source = 'harvest-cron.log'
        self.generation = 'generation-001'

    def initialize(self, offset=0, **identity):
        return self.receiver.initialize(
            identity.get('host', self.host), identity.get('source', self.source),
            identity.get('generation', self.generation), offset)

    def accept(self, start, data, digest=None, **identity):
        return self.receiver.accept(
            identity.get('host', self.host), identity.get('source', self.source),
            identity.get('generation', self.generation), start, data,
            digest or hashlib.sha256(data).hexdigest())

    def chunks(self, **identity):
        return self.receiver.read_chunks(
            identity.get('host', self.host), identity.get('source', self.source),
            identity.get('generation', self.generation))

    def test_requires_explicit_boundary_and_does_not_infer_eof(self):
        with self.assertRaises((ValueError, RuntimeError)):
            self.accept(0, b'first\n')
        self.initialize(17)
        with self.assertRaises((ValueError, RuntimeError)):
            self.accept(0, b'first\n')
        self.assertEqual(self.chunks(), [])
        self.accept(17, b'first\n')
        self.assertEqual(self.chunks(), [b'first\n'])

    def test_durable_readback_and_ack_loss_retry_is_idempotent(self):
        self.initialize()
        data = '重复的一行\n重复的一行\n'.encode('utf-8')
        ack = self.accept(0, data)
        self.assertEqual(ack['end_offset'], len(data))
        self.assertEqual(ack['sha256'], hashlib.sha256(data).hexdigest())
        # 等价于调用方在收到确认之前中断：新对象重新读回，再原样重试。
        self.receiver = receiver_module.LogChunkReceiver(self.root)
        self.assertEqual(self.chunks(), [data])
        repeated = self.accept(0, data)
        self.assertEqual(repeated['end_offset'], len(data))
        self.assertEqual(self.chunks(), [data])

    def test_ack_binds_complete_stream_identity_after_readback_and_retry(self):
        self.initialize()
        data = '身份确认\n'.encode('utf-8')
        first = self.accept(0, data)
        self.receiver = receiver_module.LogChunkReceiver(self.root)
        repeated = self.accept(0, data)
        for ack in (first, repeated):
            self.assertEqual(ack.get('host'), self.host)
            self.assertEqual(ack.get('source'), self.source)
            self.assertEqual(ack.get('generation'), self.generation)
            self.assertEqual(ack.get('start_offset'), 0)
            self.assertEqual(ack.get('end_offset'), len(data))
            self.assertEqual(ack.get('sha256'), hashlib.sha256(data).hexdigest())
        self.assertEqual(self.chunks(), [data])

    def test_directory_sync_failure_never_acknowledges_and_retry_resyncs(self):
        self.initialize()
        data = b'directory-sync\n'
        actual_fsync = os.fsync

        def fail_directory(fd):
            if stat.S_ISDIR(os.fstat(fd).st_mode):
                raise OSError('模拟目录同步失败')
            return actual_fsync(fd)

        with patch.object(receiver_module.os, 'fsync', side_effect=fail_directory):
            with self.assertRaises(OSError):
                self.accept(0, data)
        synced = []

        def record_sync(fd):
            if stat.S_ISDIR(os.fstat(fd).st_mode):
                synced.append(True)
            return actual_fsync(fd)

        with patch.object(receiver_module.os, 'fsync', side_effect=record_sync):
            self.accept(0, data)
        self.assertTrue(synced, '重试必须同步块所在目录才能确认')
        self.assertEqual(self.chunks(), [data])

    def test_root_replacement_is_rejected(self):
        root = self.root / 'store'
        root.mkdir()
        instance = receiver_module.LogChunkReceiver(root)
        moved = self.root / 'original-store'
        root.rename(moved)
        root.mkdir()
        with self.assertRaises((ValueError, RuntimeError, OSError)):
            instance.initialize(self.host, self.source, self.generation, 0)

    def test_retry_validates_history_without_retaining_all_payload_bytes(self):
        self.initialize()
        chunk = b'x' * (256 * 1024 - 1) + b'\n'
        for index in range(16):
            self.accept(index * len(chunk), chunk)
        self.assertFalse(tracemalloc.is_tracing(), '此测试需要独立的 Python 内存追踪')
        tracemalloc.start()
        try:
            self.accept(15 * len(chunk), chunk)
            _, peak = tracemalloc.get_traced_memory()
        finally:
            tracemalloc.stop()
        self.assertLess(peak, 3 * 1024 * 1024, '确认重试不得将全部历史内容留在内存')
        self.assertEqual(len(self.chunks()), 16)

    def test_file_sync_failure_never_acknowledges_and_retry_resends(self):
        self.initialize()
        data = b'file-sync\n'
        actual_fsync = os.fsync

        def fail_file(fd):
            if stat.S_ISREG(os.fstat(fd).st_mode):
                raise OSError('模拟文件同步失败')
            return actual_fsync(fd)

        with patch.object(receiver_module.os, 'fsync', side_effect=fail_file):
            with self.assertRaises(OSError):
                self.accept(0, data)
        self.receiver = receiver_module.LogChunkReceiver(self.root)
        self.assertEqual(self.chunks(), [])
        self.assertEqual(self.accept(0, data)['end_offset'], len(data))
        self.assertEqual(self.chunks(), [data])

    def test_interrupted_chunk_link_recovers_idempotently_without_losing_unknown_files(self):
        self.initialize()
        data = b'link-window\n'
        actual_unlink = os.unlink

        def fail_temporary(name, *args, **kwargs):
            if str(name).startswith('.tmp-'):
                raise OSError('模拟硬链接创建后中断')
            return actual_unlink(name, *args, **kwargs)

        with patch.object(receiver_module.os, 'unlink', side_effect=fail_temporary):
            with self.assertRaises(OSError):
                self.accept(0, data)
        chunks = list(self.root.rglob('*.chunk'))
        self.assertEqual(len(chunks), 1)
        aliases = list(chunks[0].parent.glob('.tmp-*'))
        self.assertEqual(len(aliases), 1)
        self.assertEqual(chunks[0].stat().st_ino, aliases[0].stat().st_ino)
        unknown = chunks[0].parent / ('.tmp-' + 'a' * 32)
        unknown.write_bytes(b'unknown-preserve')
        self.receiver = receiver_module.LogChunkReceiver(self.root)
        self.assertEqual(self.chunks(), [data])
        self.assertEqual(unknown.read_bytes(), b'unknown-preserve')
        ack = self.accept(0, data)
        self.assertEqual(ack['end_offset'], len(data))
        self.assertEqual(ack['sha256'], hashlib.sha256(data).hexdigest())
        self.assertEqual(self.chunks(), [data])
        self.assertEqual(unknown.read_bytes(), b'unknown-preserve')

    def test_interrupted_initial_boundary_link_recovers_without_guessing_offset(self):
        actual_unlink = os.unlink

        def fail_temporary(name, *args, **kwargs):
            if str(name).startswith('.tmp-'):
                raise OSError('模拟起点链接创建后中断')
            return actual_unlink(name, *args, **kwargs)

        with patch.object(receiver_module.os, 'unlink', side_effect=fail_temporary):
            with self.assertRaises(OSError):
                self.initialize(17)
        starts = list(self.root.rglob('start.json'))
        self.assertEqual(len(starts), 1)
        aliases = list(starts[0].parent.glob('.tmp-*'))
        self.assertEqual(len(aliases), 1)
        self.assertEqual(starts[0].stat().st_ino, aliases[0].stat().st_ino)
        self.receiver = receiver_module.LogChunkReceiver(self.root)
        self.initialize(17)
        with self.assertRaises((ValueError, RuntimeError, OSError)):
            self.initialize(18)
        self.assertEqual(self.accept(17, b'after\n')['end_offset'], 23)
        self.assertEqual(self.chunks(), [b'after\n'])

    def test_process_exit_after_chunk_link_recovers_without_duplicate(self):
        self.initialize()
        ctx = multiprocessing.get_context('spawn')
        child = ctx.Process(target=terminate_after_publish_link,
                            args=(str(self.root), self.host, self.source, self.generation, 'chunk'))
        child.start()
        child.join(timeout=20)
        if child.is_alive():
            child.terminate()
            child.join(timeout=5)
            self.fail('隔离子进程未结束')
        self.assertEqual(child.exitcode, 73)
        self.receiver = receiver_module.LogChunkReceiver(self.root)
        payload = b'actual-process-interruption\n'
        self.assertEqual(self.chunks(), [payload])
        self.assertEqual(self.accept(0, payload)['end_offset'], len(payload))
        self.assertEqual(self.chunks(), [payload])

    def test_process_exit_after_start_link_preserves_explicit_boundary(self):
        ctx = multiprocessing.get_context('spawn')
        child = ctx.Process(target=terminate_after_publish_link,
                            args=(str(self.root), self.host, self.source, self.generation, 'start'))
        child.start()
        child.join(timeout=20)
        if child.is_alive():
            child.terminate()
            child.join(timeout=5)
            self.fail('隔离子进程未结束')
        self.assertEqual(child.exitcode, 73)
        self.receiver = receiver_module.LogChunkReceiver(self.root)
        self.initialize(17)
        with self.assertRaises((ValueError, RuntimeError)):
            self.initialize(0)
        self.assertEqual(self.accept(17, b'next\n')['end_offset'], 22)

    def test_interrupted_corrupt_chunk_is_not_acknowledged_or_erased(self):
        self.initialize()
        data = b'original\n'
        actual_unlink = os.unlink

        def fail_temporary(name, *args, **kwargs):
            if str(name).startswith('.tmp-'):
                raise OSError('模拟链接创建后中断')
            return actual_unlink(name, *args, **kwargs)

        with patch.object(receiver_module.os, 'unlink', side_effect=fail_temporary):
            with self.assertRaises(OSError):
                self.accept(0, data)
        chunks = list(self.root.rglob('*.chunk'))
        self.assertEqual(len(chunks), 1)
        aliases = list(chunks[0].parent.glob('.tmp-*'))
        self.assertEqual(len(aliases), 1)
        chunks[0].write_bytes(b'corrupt!\n')
        self.receiver = receiver_module.LogChunkReceiver(self.root)
        with self.assertRaises((ValueError, RuntimeError, OSError)):
            self.accept(0, data)
        self.assertEqual(chunks[0].read_bytes(), b'corrupt!\n')
        self.assertEqual(aliases[0].read_bytes(), b'corrupt!\n')

    def test_interrupted_ambiguous_aliases_are_preserved_and_blocked(self):
        self.initialize()
        data = b'ambiguous\n'
        actual_unlink = os.unlink

        def fail_temporary(name, *args, **kwargs):
            if str(name).startswith('.tmp-'):
                raise OSError('模拟链接创建后中断')
            return actual_unlink(name, *args, **kwargs)

        with patch.object(receiver_module.os, 'unlink', side_effect=fail_temporary):
            with self.assertRaises(OSError):
                self.accept(0, data)
        chunks = list(self.root.rglob('*.chunk'))
        self.assertEqual(len(chunks), 1)
        original = list(chunks[0].parent.glob('.tmp-*'))
        self.assertEqual(len(original), 1)
        extra = chunks[0].parent / ('.tmp-' + 'b' * 32)
        os.link(chunks[0], extra)
        self.assertEqual(chunks[0].stat().st_nlink, 3)
        self.receiver = receiver_module.LogChunkReceiver(self.root)
        with self.assertRaises((ValueError, RuntimeError, OSError)):
            self.accept(0, data)
        for path in (chunks[0], original[0], extra):
            self.assertEqual(path.read_bytes(), data)

    def test_formal_chunk_replaced_during_read_cannot_be_acknowledged(self):
        self.initialize()
        data = b'read-identity\n'
        self.accept(0, data)
        original_stat = os.stat
        replaced = []

        def replace_before_stat(name, *args, **kwargs):
            if str(name).endswith('.chunk') and kwargs.get('dir_fd') is not None and not replaced:
                directory = kwargs['dir_fd']
                os.rename(name, 'preserved-original', src_dir_fd=directory, dst_dir_fd=directory)
                fd = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600, dir_fd=directory)
                try:
                    os.write(fd, data)
                finally:
                    os.close(fd)
                replaced.append(True)
            return original_stat(name, *args, **kwargs)

        with patch.object(receiver_module.os, 'stat', side_effect=replace_before_stat):
            with self.assertRaises((ValueError, RuntimeError, OSError)):
                self.accept(0, data)
        self.assertEqual(replaced, [True])
        self.assertEqual(len(list(self.root.rglob('preserved-original'))), 1)

    def test_recovery_sync_failure_never_acknowledges(self):
        self.initialize()
        data = b'recovery-sync\n'
        actual_unlink, actual_fsync = os.unlink, os.fsync

        def fail_temporary(name, *args, **kwargs):
            if str(name).startswith('.tmp-'):
                raise OSError('模拟链接创建后中断')
            return actual_unlink(name, *args, **kwargs)

        with patch.object(receiver_module.os, 'unlink', side_effect=fail_temporary):
            with self.assertRaises(OSError):
                self.accept(0, data)
        self.receiver = receiver_module.LogChunkReceiver(self.root)

        def fail_directory(fd):
            if stat.S_ISDIR(os.fstat(fd).st_mode):
                raise OSError('模拟恢复时目录同步失败')
            return actual_fsync(fd)

        with patch.object(receiver_module.os, 'fsync', side_effect=fail_directory):
            with self.assertRaises(OSError):
                self.accept(0, data)
        self.receiver = receiver_module.LogChunkReceiver(self.root)
        self.assertEqual(self.accept(0, data)['end_offset'], len(data))
        self.assertEqual(self.chunks(), [data])

    def test_recovery_file_sync_failure_keeps_alias_and_never_acknowledges(self):
        self.initialize()
        data = b'recovery-file-sync\n'
        actual_unlink, actual_fsync = os.unlink, os.fsync

        def interrupt_unlink(name, *args, **kwargs):
            if str(name).startswith('.tmp-'):
                raise OSError('模拟发布链接后中断')
            return actual_unlink(name, *args, **kwargs)

        with patch.object(receiver_module.os, 'unlink', side_effect=interrupt_unlink):
            with self.assertRaises(OSError):
                self.accept(0, data)
        chunks = list(self.root.rglob('*.chunk'))
        aliases = list(chunks[0].parent.glob('.tmp-*'))
        self.assertEqual(len(aliases), 1)

        def fail_file(fd):
            if stat.S_ISREG(os.fstat(fd).st_mode):
                raise OSError('模拟恢复时文件同步失败')
            return actual_fsync(fd)

        self.receiver = receiver_module.LogChunkReceiver(self.root)
        with patch.object(receiver_module.os, 'fsync', side_effect=fail_file):
            with self.assertRaises(OSError):
                self.accept(0, data)
        self.assertEqual(aliases[0].read_bytes(), data)
        self.receiver = receiver_module.LogChunkReceiver(self.root)
        self.assertEqual(self.accept(0, data)['end_offset'], len(data))

    def test_multiple_streams_keep_distinct_order_and_byte_offsets(self):
        self.initialize()
        self.initialize(host='xian-m1', source='outreach.log')
        first = '中文\n'.encode('utf-8')
        second = b'same\nsame\n'
        self.accept(0, first)
        self.accept(len(first), second)
        self.accept(0, b'other\n', host='xian-m1', source='outreach.log')
        self.assertEqual(self.chunks(), [first, second])
        self.assertEqual(self.chunks(host='xian-m1', source='outreach.log'), [b'other\n'])

    def test_conflicting_retry_overlaps_and_gaps_do_not_change_data(self):
        self.initialize()
        self.accept(0, b'one\n')
        for start, data in [(0, b'two\n'), (1, b'ne\n'), (8, b'later\n')]:
            with self.subTest(start=start, data=data):
                with self.assertRaises((ValueError, RuntimeError)):
                    self.accept(start, data)
                self.assertEqual(self.chunks(), [b'one\n'])

    def test_incorrect_digest_and_incomplete_line_not_acknowledged(self):
        self.initialize()
        with self.assertRaises((ValueError, RuntimeError)):
            self.accept(0, b'ok\n', digest='0' * 64)
        with self.assertRaises((ValueError, RuntimeError)):
            self.accept(0, '未完成'.encode('utf-8'))
        self.assertEqual(self.chunks(), [])
        self.accept(0, '完成\n'.encode('utf-8'))
        self.assertEqual(self.chunks(), ['完成\n'.encode('utf-8')])

    def test_empty_and_invalid_utf8_are_not_acknowledged(self):
        self.initialize()
        for data in (b'', b'\xff\xfe\n', b'\xe4\xb8\n'):
            with self.subTest(data=data):
                with self.assertRaises((ValueError, RuntimeError)):
                    self.accept(0, data)
                self.assertEqual(self.chunks(), [])

    def test_root_symlink_does_not_grant_storage_access(self):
        alias = self.root.parent / (self.root.name + '-alias')
        alias.symlink_to(self.root, target_is_directory=True)
        self.addCleanup(alias.unlink)
        with self.assertRaises((ValueError, RuntimeError, OSError)):
            receiver_module.LogChunkReceiver(alias)

    def test_storage_symlink_cannot_modify_external_directory(self):
        with tempfile.TemporaryDirectory(prefix='log-receiver-outside-') as outside:
            external = Path(outside)
            sentinel = external / 'sentinel'
            sentinel.write_bytes(b'outside-must-not-change')
            (self.root / self.host).symlink_to(external, target_is_directory=True)
            try:
                self.initialize()
                self.accept(0, b'contained\n')
            except (ValueError, RuntimeError, OSError):
                pass
            self.assertEqual(sentinel.read_bytes(), b'outside-must-not-change')
            self.assertEqual(sorted(p.name for p in external.iterdir()), ['sentinel'])

    def test_damaged_chunk_is_rejected_after_restart_and_retry(self):
        self.initialize()
        data = b'unique-integrity-fixture-59213\n'
        self.accept(0, data)
        # 不依赖块文件命名；只篡改可识别的载荷字节或其 base64 表示。
        representations = (data, base64.b64encode(data))
        altered = []
        for path in self.root.rglob('*'):
            if path.is_symlink() or not path.is_file():
                continue
            content = path.read_bytes()
            for needle in representations:
                if needle in content:
                    replacement = bytes([needle[0] ^ 1]) + needle[1:]
                    path.write_bytes(content.replace(needle, replacement))
                    altered.append(path)
                    break
        if not altered:
            self.skipTest('未能通过可识别载荷定位持久块，不能确认内部损坏读回行为')
        self.receiver = receiver_module.LogChunkReceiver(self.root)
        with self.assertRaises((ValueError, RuntimeError, OSError)):
            self.chunks()
        with self.assertRaises((ValueError, RuntimeError, OSError)):
            self.accept(0, data)

    def test_competing_receivers_cannot_both_ack_different_first_chunk(self):
        self.initialize()
        barrier = threading.Barrier(2)
        data_set = (b'first-a\n', b'first-b\n')

        def send(data):
            instance = receiver_module.LogChunkReceiver(self.root)
            barrier.wait(timeout=10)
            try:
                result = instance.accept(self.host, self.source, self.generation, 0,
                                         data, hashlib.sha256(data).hexdigest())
                return ('accepted', data, result)
            except (ValueError, RuntimeError, OSError) as error:
                return ('rejected', data, str(error))

        with ThreadPoolExecutor(max_workers=2) as pool:
            futures = [pool.submit(send, data) for data in data_set]
            outcomes = [future.result(timeout=20) for future in futures]
        winners = [row for row in outcomes if row[0] == 'accepted']
        self.assertEqual(len(winners), 1, outcomes)
        restarted = receiver_module.LogChunkReceiver(self.root)
        self.assertEqual(restarted.read_chunks(self.host, self.source, self.generation),
                         [winners[0][1]])

    def test_competing_processes_cannot_both_ack_different_first_chunk(self):
        self.initialize()
        context = multiprocessing.get_context('spawn')
        barrier = context.Barrier(2)
        result = context.Queue()
        processes = [context.Process(target=accept_in_process,
                                     args=(str(self.root), self.host, self.source,
                                           self.generation, data, barrier, result))
                     for data in (b'process-a\n', b'process-b\n')]
        try:
            for process in processes:
                process.start()
            for process in processes:
                process.join(timeout=20)
            self.assertTrue(all(not process.is_alive() and process.exitcode == 0
                                for process in processes), '并发子进程未正常退出')
            outcomes = [result.get(timeout=5) for _ in processes]
            winners = [row for row in outcomes if row[0] == 'accepted']
            self.assertEqual(len(winners), 1, outcomes)
            restarted = receiver_module.LogChunkReceiver(self.root)
            self.assertEqual(restarted.read_chunks(self.host, self.source, self.generation),
                             [winners[0][1]])
        finally:
            for process in processes:
                if process.is_alive():
                    process.terminate()
                    process.join(timeout=5)

    def test_invalid_identity_and_boundary_change_are_rejected(self):
        for identity in [dict(host='../xian-m4'), dict(source='../secret'),
                         dict(generation='../escape'), dict(host='unknown')]:
            with self.subTest(identity=identity):
                with self.assertRaises((ValueError, RuntimeError)):
                    self.initialize(**identity)
        self.initialize(17)
        self.initialize(17)  # 完全相同的起点可安全重读。
        with self.assertRaises((ValueError, RuntimeError)):
            self.initialize(18)
        self.assertEqual(self.chunks(), [])


if __name__ == '__main__':
    unittest.main()
