"""发送端合同：临时文件和本地接收器，无网络或生产数据。"""
import importlib.util
import multiprocessing
import os
from pathlib import Path
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch

SERVICE = Path(__file__).resolve().parents[1]


def load_module(name, filename):
    spec = importlib.util.spec_from_file_location(name, SERVICE / filename)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


Receiver = load_module('test_log_chunk_receiver', 'log_chunk_receiver.py').LogChunkReceiver
sender_module = load_module('test_log_chunk_sender', 'log_chunk_sender.py')
Sender = sender_module.LogChunkSender
observe_boundary = load_module('test_log_source_boundary', 'log_source_boundary.py').observe_boundary


def send_in_process(source, state, receipts, host, name, generation, barrier, queue):
    receiver = Receiver(Path(receipts))
    sender = Sender(Path(source), Path(state), host, name, generation, receiver.accept)
    try:
        barrier.wait(timeout=10)
        queue.put(('ok', sender.send_once() is not None))
    except Exception as error:
        queue.put(('error', str(error)))


def accept_then_die(source, state, receipts, host, name, generation):
    receiver = Receiver(Path(receipts))
    def deliver(*args):
        receiver.accept(*args)
        os._exit(42)
    Sender(Path(source), Path(state), host, name, generation, deliver).send_once()


def initialize_observed_in_process(source, state, host, name, generation, observation, queue):
    sender = Sender(Path(source), Path(state), host, name, generation, lambda *args: None)
    try:
        sender.initialize_observed(observation, 0)
        queue.put('unexpected-success')
    except (ValueError, OSError):
        queue.put('rejected')


class SenderContract(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='log-sender-contract-')
        self.addCleanup(self.tmp.cleanup)
        root = Path(self.tmp.name)
        self.source = root / 'harvest-cron.log'
        self.source.write_bytes(b'')
        self.state = root / 'sender-state'
        self.state.mkdir(mode=0o700)
        self.receipts = root / 'receiver-state'
        self.receipts.mkdir(mode=0o700)
        self.receiver = Receiver(self.receipts)
        self.host = 'xian-m4'
        self.name = 'harvest-cron.log'
        self.generation = 'test-generation-001'

    def new_sender(self, deliver=None):
        return Sender(self.source, self.state, self.host, self.name, self.generation,
                      deliver or self.receiver.accept)

    def begin(self, offset=0):
        self.receiver.initialize(self.host, self.name, self.generation, offset)
        sender = self.new_sender()
        sender.initialize(offset)
        return sender

    def received(self):
        return b''.join(self.receiver.read_chunks(self.host, self.name, self.generation))

    def append(self, data):
        with self.source.open('ab') as stream:
            stream.write(data)

    def test_uninitialized_sender_never_infers_eof(self):
        self.source.write_bytes(b'prior\n')
        self.receiver.initialize(self.host, self.name, self.generation, 0)
        sender = self.new_sender()
        with self.assertRaises((ValueError, RuntimeError, OSError)):
            sender.send_once()
        self.assertEqual(self.received(), b'')

    def test_observation_binding_requires_explicit_offset_and_allows_append(self):
        self.source.write_bytes(b'old\npartial')
        observation = observe_boundary(self.source, self.host, self.name, self.generation)
        sender = self.new_sender()
        with self.assertRaises(TypeError):
            sender.initialize_observed(observation)
        self.append(b'-continued\nnew\n')
        self.receiver.initialize(self.host, self.name, self.generation, 0)
        self.assertEqual(sender.initialize_observed(observation, 0), 0)
        sender.send_once()
        self.assertEqual(self.received(), b'old\npartial-continued\nnew\n')

    def test_observation_rejects_replacement_truncation_and_prefix_change(self):
        for change in ('replacement', 'truncate', 'rewrite'):
            with self.subTest(change=change), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp); source = root / self.name; source.write_bytes(b'old\npartial')
                state = root / 'state'; state.mkdir(mode=0o700)
                observation = observe_boundary(source, self.host, self.name, self.generation)
                if change == 'replacement':
                    other = root / 'new'; other.write_bytes(b'old\npartial'); other.replace(source)
                elif change == 'truncate':
                    source.write_bytes(b'old\n')
                else:
                    source.write_bytes(b'new\npartial')
                sender = Sender(source, state, self.host, self.name, self.generation, lambda *args: None)
                with self.assertRaises((ValueError, OSError)):
                    sender.initialize_observed(observation, 0)
                with self.assertRaises(ValueError):
                    sender.position()

    def test_observation_rejects_unobserved_and_unaligned_offsets(self):
        self.source.write_bytes(b'old\npartial')
        observation = observe_boundary(self.source, self.host, self.name, self.generation)
        sender = self.new_sender()
        for offset in (1, 5, None, -1):
            with self.subTest(offset=offset), self.assertRaises((ValueError, TypeError)):
                sender.initialize_observed(observation, offset)

    def test_observation_rejects_claims_and_changed_prefix_during_initialization(self):
        self.source.write_bytes(b'old\n')
        observation = observe_boundary(self.source, self.host, self.name, self.generation)
        sender = self.new_sender()
        for field, value in [('host', 'xian-m1'), ('generation', 'other'), ('prefix_sha256', '0'*64)]:
            changed = {**observation, field: value}
            with self.subTest(field=field), self.assertRaises(ValueError):
                sender.initialize_observed(changed, 0)
        original = sender_module._prefix
        calls = [0]
        def mutate(fd, offset):
            digest = original(fd, offset)
            calls[0] += 1
            if calls[0] == 1:
                self.source.write_bytes(b'new\n')
            return digest
        with patch.object(sender_module, '_prefix', side_effect=mutate), self.assertRaises(ValueError):
            sender.initialize_observed(observation, 0)
        with self.assertRaises(ValueError):
            sender.position()

    def test_observation_rejects_same_inode_rewrite_after_final_full_digest(self):
        self.source.write_bytes(b'old\n')
        observation = observe_boundary(self.source, self.host, self.name, self.generation)
        sender = self.new_sender()
        original = sender_module._prefix
        full_reads = [0]
        def mutate(fd, offset):
            digest = original(fd, offset)
            if offset == observation['complete_offset']:
                full_reads[0] += 1
                if full_reads[0] == 2:
                    self.source.write_bytes(b'new\n')
            return digest
        with patch.object(sender_module, '_prefix', side_effect=mutate), self.assertRaises(ValueError):
            sender.initialize_observed(observation, 0)
        with self.assertRaises(ValueError):
            sender.position()

    def test_observation_accepts_append_between_checks(self):
        self.source.write_bytes(b'old\n')
        observation = observe_boundary(self.source, self.host, self.name, self.generation)
        sender = self.new_sender()
        original = sender_module._prefix
        appended = [False]
        def append_between(fd, offset):
            digest = original(fd, offset)
            if offset == 0 and not appended[0]:
                appended[0] = True
                self.append(b'new\n')
            return digest
        with patch.object(sender_module, '_prefix', side_effect=append_between):
            self.assertEqual(sender.initialize_observed(observation, 0), 0)
        self.assertTrue(appended[0])

    def test_observation_rejects_fifo_without_blocking(self):
        self.source.write_bytes(b'old\n')
        observation = observe_boundary(self.source, self.host, self.name, self.generation)
        self.source.unlink()
        os.mkfifo(self.source)
        queue = multiprocessing.Queue()
        process = multiprocessing.Process(target=initialize_observed_in_process,
            args=(self.source, self.state, self.host, self.name, self.generation, observation, queue))
        process.start()
        process.join(2)
        if process.is_alive():
            process.terminate()
            process.join(5)
            self.fail('FIFO 使初始化阻塞')
        self.assertEqual(process.exitcode, 0)
        self.assertEqual(queue.get(timeout=2), 'rejected')

    def test_explicit_nonzero_start_never_sends_earlier_bytes(self):
        self.source.write_bytes(b'prior\nnew\n')
        sender = self.begin(len(b'prior\n'))
        sender.send_once()
        self.assertEqual(self.received(), b'new\n')
        self.assertEqual(self.new_sender().position(), len(b'prior\nnew\n'))

    def test_restart_delivers_lines_appended_while_stopped(self):
        sender = self.begin()
        self.append(b'before\n')
        sender.send_once()
        self.assertEqual(self.received(), b'before\n')
        self.append(b'during-stop\n')
        restarted = self.new_sender()
        restarted.send_once()
        self.assertEqual(self.received(), b'before\nduring-stop\n')
        self.assertEqual(restarted.position(), len(b'before\nduring-stop\n'))

    def test_lost_ack_retries_exact_block_without_duplicate(self):
        sender = self.begin()
        self.append(b'once\nonce\n')

        def accepted_then_lost(*args):
            self.receiver.accept(*args)
            raise ConnectionError('模拟确认丢失')

        with self.assertRaises((RuntimeError, OSError)):
            self.new_sender(accepted_then_lost).send_once()
        self.assertEqual(sender.position(), 0)
        self.assertEqual(self.received(), b'once\nonce\n')
        restarted = self.new_sender()
        restarted.send_once()
        self.assertEqual(restarted.position(), len(b'once\nonce\n'))
        self.assertEqual(self.received(), b'once\nonce\n')

    def test_invalid_ack_never_advances_checkpoint(self):
        sender = self.begin()
        self.append(b'line\n')

        def mismatched_ack(*args):
            ack = self.receiver.accept(*args)
            return {**ack, 'end_offset': ack['end_offset'] + 1}

        with self.assertRaises((ValueError, RuntimeError, OSError)):
            self.new_sender(mismatched_ack).send_once()
        self.assertEqual(sender.position(), 0)
        self.new_sender().send_once()
        self.assertEqual(self.received(), b'line\n')

    def test_ack_requires_exact_stream_identity_before_advancing(self):
        cases = [
            ('missing-host', 'host', None, True),
            ('wrong-host', 'host', 'xian-m1', False),
            ('wrong-host-type', 'host', 1, False),
            ('missing-source', 'source', None, True),
            ('wrong-source', 'source', 'outreach.log', False),
            ('wrong-source-type', 'source', False, False),
            ('missing-generation', 'generation', None, True),
            ('wrong-generation', 'generation', 'other-generation', False),
            ('wrong-generation-type', 'generation', ['test-generation-001'], False),
        ]
        for label, field, replacement, missing in cases:
            with self.subTest(label=label), tempfile.TemporaryDirectory(prefix='log-ack-identity-') as tmp:
                root = Path(tmp)
                source = root / self.name
                source.write_bytes(b'identity-line\n')
                state = root / 'state'
                state.mkdir(mode=0o700)
                target = root / 'target'
                target.mkdir(mode=0o700)
                receiver = Receiver(target)
                receiver.initialize(self.host, self.name, self.generation, 0)

                def ack_with_identity(*args):
                    ack = receiver.accept(*args)
                    return {**ack, 'host': self.host, 'source': self.name,
                            'generation': self.generation}

                def bad_ack(*args):
                    ack = ack_with_identity(*args)
                    if missing:
                        del ack[field]
                    else:
                        ack[field] = replacement
                    return ack

                sender = Sender(source, state, self.host, self.name, self.generation, bad_ack)
                sender.initialize(0)
                with self.assertRaises((ValueError, RuntimeError, OSError)):
                    sender.send_once()
                self.assertEqual(sender.position(), 0)
                self.assertEqual(receiver.read_chunks(self.host, self.name, self.generation),
                                 [b'identity-line\n'])
                restarted = Sender(source, state, self.host, self.name, self.generation,
                                   ack_with_identity)
                restarted.send_once()
                self.assertEqual(restarted.position(), len(b'identity-line\n'))
                self.assertEqual(receiver.read_chunks(self.host, self.name, self.generation),
                                 [b'identity-line\n'])

    def test_boolean_offsets_are_not_valid_ack(self):
        sender = self.begin()
        self.append(b'\n')
        def boolean_ack(*args):
            ack = self.receiver.accept(*args)
            return {**ack, 'start_offset': False, 'end_offset': True}
        with self.assertRaises((ValueError, RuntimeError, OSError)):
            self.new_sender(boolean_ack).send_once()
        self.assertEqual(sender.position(), 0)
        self.new_sender().send_once()
        self.assertEqual(self.received(), b'\n')

    def test_source_mutation_during_delivery_never_advances(self):
        sender = self.begin()
        self.append(b'old\n')
        def changed_after_accept(*args):
            ack = self.receiver.accept(*args)
            self.source.write_bytes(b'new\n')
            return ack
        with self.assertRaises((ValueError, RuntimeError, OSError)):
            self.new_sender(changed_after_accept).send_once()
        self.assertEqual(sender.position(), 0)
        with self.assertRaises((ValueError, RuntimeError, OSError)):
            self.new_sender().send_once()

    def test_pending_write_failure_does_not_send(self):
        sender = self.begin()
        self.append(b'line\n')
        calls = []
        with patch.object(sender_module, '_save', side_effect=OSError('simulated sync failure')):
            with self.assertRaises(OSError):
                self.new_sender(lambda *args: calls.append(args)).send_once()
        self.assertEqual(calls, [])
        self.assertEqual(sender.position(), 0)
        self.assertEqual(self.received(), b'')

    def test_crash_after_receive_replays_frozen_pending(self):
        sender = self.begin()
        self.append(b'before-crash\n')
        ctx = multiprocessing.get_context('spawn')
        process = ctx.Process(target=accept_then_die, args=(str(self.source), str(self.state),
            str(self.receipts), self.host, self.name, self.generation))
        process.start()
        process.join(timeout=20)
        if process.is_alive():
            process.terminate()
            process.join(timeout=5)
            self.fail('模拟进程未退出')
        self.assertEqual(process.exitcode, 42)
        self.assertEqual(sender.position(), 0)
        self.assertEqual(self.received(), b'before-crash\n')
        self.append(b'after-crash\n')
        sender.send_once()
        sender.send_once()
        self.assertEqual(self.received(), b'before-crash\nafter-crash\n')

    def test_checkpoint_save_failure_retries_without_duplicate(self):
        sender = self.begin()
        self.append(b'line\n')
        original_save = sender_module._save
        calls = 0
        def fail_checkpoint(*args):
            nonlocal calls
            calls += 1
            if calls == 2:
                raise OSError('simulated checkpoint failure')
            return original_save(*args)
        with patch.object(sender_module, '_save', side_effect=fail_checkpoint):
            with self.assertRaises(OSError):
                sender.send_once()
        self.assertEqual(sender.position(), 0)
        self.assertEqual(self.received(), b'line\n')
        sender.send_once()
        self.assertEqual(sender.position(), len(b'line\n'))
        self.assertEqual(self.received(), b'line\n')

    def test_two_threads_send_only_one_copy(self):
        sender = self.begin()
        self.append(b'one\n')
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda _: self.new_sender().send_once(), range(2)))
        self.assertEqual(sum(value is not None for value in results), 1)
        self.assertEqual(sender.position(), len(b'one\n'))
        self.assertEqual(self.received(), b'one\n')

    def test_two_processes_send_only_one_copy(self):
        sender = self.begin()
        self.append(b'one\n')
        ctx = multiprocessing.get_context('spawn')
        barrier, queue = ctx.Barrier(2), ctx.Queue()
        processes = [ctx.Process(target=send_in_process, args=(str(self.source), str(self.state),
            str(self.receipts), self.host, self.name, self.generation, barrier, queue)) for _ in range(2)]
        try:
            for process in processes:
                process.start()
            for process in processes:
                process.join(timeout=20)
            self.assertTrue(all(not p.is_alive() and p.exitcode == 0 for p in processes))
            results = [queue.get(timeout=5) for _ in processes]
            self.assertEqual(sorted(results), [('ok', False), ('ok', True)])
            self.assertEqual(sender.position(), len(b'one\n'))
            self.assertEqual(self.received(), b'one\n')
        finally:
            for process in processes:
                if process.is_alive():
                    process.terminate()
                    process.join(timeout=5)

    def test_state_and_source_symlinks_are_rejected(self):
        sender = self.begin()
        external = self.state.parent / 'outside'
        external.write_bytes(b'unchanged')
        state_file = self.state / sender.state_name
        state_file.unlink()
        state_file.symlink_to(external)
        with self.assertRaises((ValueError, RuntimeError, OSError)):
            sender.position()
        self.assertEqual(external.read_bytes(), b'unchanged')
        self.source.unlink()
        self.source.symlink_to(external)
        with self.assertRaises((ValueError, RuntimeError, OSError)):
            sender.send_once()

    def test_lost_ack_then_growth_retries_frozen_block_before_new_data(self):
        sender = self.begin()
        first = b'accepted-before-ack-loss\n'
        later = b'appended-after-ack-loss\n'
        self.append(first)

        def accepted_then_lost(*args):
            self.receiver.accept(*args)
            raise ConnectionError('模拟目标已接收但确认丢失')

        with self.assertRaises((RuntimeError, OSError)):
            self.new_sender(accepted_then_lost).send_once()
        self.assertEqual(sender.position(), 0)
        self.assertEqual(self.receiver.read_chunks(self.host, self.name, self.generation), [first])
        self.append(later)

        restarted = self.new_sender()
        restarted.send_once()
        self.assertEqual(restarted.position(), len(first))
        self.assertEqual(self.receiver.read_chunks(self.host, self.name, self.generation), [first])
        restarted.send_once()
        self.assertEqual(restarted.position(), len(first) + len(later))
        self.assertEqual(self.receiver.read_chunks(self.host, self.name, self.generation), [first, later])

    def test_partial_utf8_line_waits_until_complete(self):
        sender = self.begin()
        encoded = '中文\n'.encode('utf-8')
        self.append(b'first\n' + encoded[:1])
        sender.send_once()
        self.assertEqual(self.received(), b'first\n')
        self.assertEqual(sender.position(), len(b'first\n'))
        self.append(encoded[1:])
        self.new_sender().send_once()
        self.assertEqual(self.received(), b'first\n' + encoded)

    def test_replaced_source_is_rejected_without_advancing(self):
        sender = self.begin()
        self.append(b'old\n')
        sender.send_once()
        replacement = self.source.with_name('replacement.log')
        replacement.write_bytes(b'old\nnew\n')
        replacement.replace(self.source)
        with self.assertRaises((ValueError, RuntimeError, OSError)):
            self.new_sender().send_once()
        self.assertEqual(sender.position(), len(b'old\n'))
        self.assertEqual(self.received(), b'old\n')

    def test_truncated_and_regrown_source_does_not_skip_changes(self):
        sender = self.begin()
        self.append(b'old-prefix\n')
        sender.send_once()
        # 在同一 inode 上截断并写入更长内容，不能只比较当前文件长度。
        self.source.write_bytes(b'new-prefix\nnew-after\n')
        with self.assertRaises((ValueError, RuntimeError, OSError)):
            self.new_sender().send_once()
        self.assertEqual(sender.position(), len(b'old-prefix\n'))
        self.assertEqual(self.received(), b'old-prefix\n')


if __name__ == '__main__':
    unittest.main()
