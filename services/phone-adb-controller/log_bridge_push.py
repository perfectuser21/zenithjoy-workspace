"""从预先核对的字节位置继续发送，未收到对应确认时保留原块。"""
import base64
import json
import os
from pathlib import Path
import subprocess
import sys
import time

from log_chunk_sender import LogChunkSender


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
    while True:
        try:
            if not ready:
                if request(op='ready') != dict(ready=True, host=host, generation=generation, starts=starts):
                    raise ValueError('接收端未确认绑定')
                ready = True
            for sender in senders:
                sender.send_once()
            time.sleep(0.5)
        except (subprocess.SubprocessError, json.JSONDecodeError) as error:
            print('日志接收未确认，保留原位置重试', type(error).__name__, file=sys.stderr)
            ready = False
            time.sleep(max(1, retry))


if __name__ == '__main__':
    push(*sys.argv[1:5], int(sys.argv[5]))
