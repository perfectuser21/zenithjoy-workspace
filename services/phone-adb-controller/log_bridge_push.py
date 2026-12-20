"""从预先核对的字节位置继续发送，未收到对应确认时保留原块。"""
import base64
import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import time

from log_chunk_sender import LogChunkSender, _DIR_FLAGS, _stamp


def _idle_hint(sender):
    """只用于空闲调度，不作内容验证或确认依据。状态不明确时必须走完整路径。"""
    try:
        root = os.open(sender.root, _DIR_FLAGS)
        try:
            directory = os.fstat(root)
            source = sender.source.lstat()
            checkpoint = os.stat(sender.state_name, dir_fd=root, follow_symlinks=False)
            lock = os.stat('.sender.lock', dir_fd=root, follow_symlinks=False)
            if (not all(stat.S_ISREG(item.st_mode) for item in (source, checkpoint, lock))
                    or checkpoint.st_size > 4096):
                return None
            state = sender._state(root)
            if state.get('pending') is not None or state['offset'] != source.st_size:
                return None
            return (_stamp(directory), _stamp(source), _stamp(checkpoint), _stamp(lock), state)
        finally:
            os.close(root)
    except (OSError, ValueError):
        return None


def _poll(sender, idle):
    before = _idle_hint(sender)
    started = time.monotonic()
    if before is not None and sender in idle:
        last, deadline = idle[sender]
        if started < deadline and last == before:
            return
    idle.pop(sender, None)
    # 只有完整核验确认无工作，且核验期间没有可见变化，才允许下一轮暂缓。
    if sender.send_once() is None and before is not None and before == _idle_hint(sender):
        idle[sender] = (before, started + 2.0)


def push(host, source_dir, target_host, target, retry):
    home = Path.home()
    binding = json.loads((home / '.config/zenithjoy/log-bridge-source.json').read_text())
    if host != binding['host'] or target != binding['target'] or target_host != binding['target_host']:
        raise ValueError('安装记录不匹配')
    generation = binding['generation']
    starts = binding['starts']
    if not starts or not target_host or target_host.startswith('-'):
        raise ValueError('缺少来源或目标')
    state = home / '.local/share/zenithjoy/log-bridge-state'
    state.mkdir(mode=0o700, parents=True, exist_ok=True)

    def request(**body):
        body.update(host=host, generation=generation, target=target, starts=starts)
        result = subprocess.run(['ssh', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=20',
                                 target_host, 'python3 ~/bin/log_bridge_receive.py'],
                                input=json.dumps(body).encode(), stdout=subprocess.PIPE,
                                check=True, timeout=60)
        return json.loads(result.stdout)

    def deliver(machine, source, run, offset, data, digest):
        return request(op='append', source=source, offset=offset,
                       data=base64.b64encode(data).decode(), sha256=digest)

    senders = []
    for name, offset in starts.items():
        sender = LogChunkSender(Path(source_dir) / name, state, host, name, generation, deliver)
        sender.initialize_observed(binding['observations'][name], offset)
        senders.append(sender)
    ready = False
    idle = {}
    while True:
        try:
            if not ready:
                if request(op='ready') != dict(ready=True, host=host, generation=generation, starts=starts):
                    raise ValueError('接收端未确认绑定')
                ready = True
            for sender in senders:
                _poll(sender, idle)
            delay = 0.5
            if idle:
                deadline = min(end for _, end in idle.values())
                delay = min(delay, max(0, deadline - time.monotonic()))
            time.sleep(delay)
        except (subprocess.SubprocessError, json.JSONDecodeError) as error:
            print('日志接收未确认，保留原位置重试', type(error).__name__, file=sys.stderr)
            ready = False
            idle.clear()
            time.sleep(max(1, retry))


if __name__ == '__main__':
    push(*sys.argv[1:5], int(sys.argv[5]))
