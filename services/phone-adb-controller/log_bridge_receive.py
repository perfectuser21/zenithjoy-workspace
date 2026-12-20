"""单次接收。安装端预先绑定已核验的来源、代次、起点和本地目录。"""
import base64
import json
import os
from pathlib import Path
import sys

from log_live_projection import LiveProjection


def receive(request, binding):
    host, generation = binding['host'], binding['generation']
    root = Path(binding['target'])
    if (request['host'], request['generation'], request['target']) != (host, generation, str(root)):
        raise ValueError('来源或目标与安装记录不符')
    if request['starts'] != binding['starts']:
        raise ValueError('起点不符')
    bridge = LiveProjection(root, host, generation)
    bridge.initialize(binding['starts'])
    if request['op'] == 'ready':
        return {'ready': True, 'host': host, 'generation': generation, 'starts': binding['starts']}
    if request['op'] != 'append':
        raise ValueError('未知操作')
    return bridge.accept(host, request['source'], generation, request['offset'],
                         base64.b64decode(request['data'], validate=True), request['sha256'])


if __name__ == '__main__':
    peers = json.loads((Path.home() / '.config/zenithjoy/log-bridge-peers.json').read_text())
    peer, _, _, _ = os.environ['SSH_CONNECTION'].split()
    binding = peers[peer]
    raw = sys.stdin.buffer.read(6 * 1024 * 1024 + 1)
    if len(raw) > 6 * 1024 * 1024:
        raise ValueError('输入过大')
    print(json.dumps(receive(json.loads(raw), binding)))
