"""对照三机已安装的独立日志组件，防止旧部署器单独替换入口。"""
from pathlib import Path
import hashlib
import json
import subprocess
import sys

SENDER = ('log_bridge_push.py', 'log_chunk_sender.py')
RECEIVER = ('log_bridge_receive.py', 'log_live_projection.py', 'log_chunk_receiver.py', 'log_chunk_sender.py')
HOSTS = ('xian-m1', 'xian-m4')
TARGET = '/Users/administrator/.local/share/zenithjoy/log-bridge'


def read_installed(host, name):
    return subprocess.check_output(['ssh', '-o', 'BatchMode=yes', host, 'cat ~/' + name],
                                   timeout=30)


def verify(source, read=read_installed):
    for machine, directory, files in [('mmv', 'bin', RECEIVER)] + [(h, 'bin-harvest', SENDER) for h in HOSTS]:
        for name in files:
            data = (source / name).read_bytes()
            if not data or hashlib.sha256(read(machine, directory + '/' + name)).digest() != hashlib.sha256(data).digest():
                raise ValueError(f'{machine} 日志组件版本不一致: {name}')
    peers = json.loads(read('mmv', '.config/zenithjoy/log-bridge-peers.json'))
    for host in HOSTS:
        config = json.loads(read(host, '.config/zenithjoy/log-bridge-source.json'))
        matches = [value for value in peers.values() if value['host'] == host]
        if len(matches) != 1 or config['host'] != host or config['target_host'] != 'mmv' or config['target'] != TARGET:
            raise ValueError(f'{host} 日志来源绑定不符')
        if any(matches[0][k] != config[k] for k in ('target', 'generation', 'starts')):
            raise ValueError(f'{host} 接收起点或目标不符')
        if not config['starts'] or set(config['starts']) != set(config['observations']):
            raise ValueError(f'{host} 缺少日志源观察')
        for name, start in config['starts'].items():
            item = config['observations'][name]
            if (name not in ('harvest-cron.log', 'outreach.log') or item['source'] != name
                    or item['host'] != host or item['generation'] != config['generation']
                    or type(start) is not int or not 0 <= start <= item['complete_offset']):
                raise ValueError(f'{host} 来源观察与起点不一致')


if __name__ == '__main__':
    verify(Path(__file__).resolve().parent)
