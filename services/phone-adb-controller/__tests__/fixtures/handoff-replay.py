"""仅在回归进程内提供离线终态场景。"""
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys


def replay_rpc(method, payload, timeout=20):
    fixture = Path(os.environ['HANDOFF_REPLAY'])
    if not fixture.is_absolute() or fixture.name != 'openclaw' or fixture.is_symlink():
        raise ValueError('invalid fixture')
    result = subprocess.run([str(fixture), 'gateway', 'call', method, '--params', json.dumps(payload),
                             '--json', '--timeout', str(int(timeout * 1000))],
                            stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=timeout + 2)
    if result.returncode:
        raise ValueError('child lifecycle RPC failed')
    return json.loads(result.stdout)


if __name__ == '__main__':
    sys.argv.pop(0)
    spec = importlib.util.spec_from_file_location('handoff', sys.argv[0])
    h = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(h)
    h.rpc = replay_rpc
    if sys.argv[1] == 'once':
        h.await_result(Path(sys.argv[2]), once=True)
    else:
        sys.exit(h.main())
