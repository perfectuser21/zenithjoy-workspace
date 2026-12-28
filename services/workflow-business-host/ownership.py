"""在服务端保留当前运行归属。控制消息只从受管 supervisor 传入的已连接 FD 读取。"""
from dataclasses import dataclass
import json
import re
import socket
import subprocess
from time import monotonic
from threading import RLock
from uuid import UUID, uuid4

PROTOCOL = "foundation-agent-root/v1"


def canonical_uuid(value):
    return isinstance(value, str) and str(UUID(value)) == value


@dataclass(frozen=True)
class Run:
    task_id: str
    run_id: str
    tenant_id: str
    machine_id: str
    native_host_pid: int
    native_host_birth: str
    root_pid: int
    root_birth: str
    generation: str


class Kernel:
    def __init__(self, helper):
        self.helper = helper

    def birth(self, pid):
        return subprocess.check_output([self.helper, 'start', str(pid)], timeout=2).decode().strip()

    def alive(self, owner):
        try:
            return (self.birth(owner.native_host_pid) == owner.native_host_birth and
                    self.birth(owner.root_pid) == owner.root_birth and
                    subprocess.run([self.helper, 'ancestor', str(owner.root_pid), str(owner.native_host_pid),
                                    owner.native_host_birth], timeout=2).returncode == 0)
        except (OSError, subprocess.SubprocessError):
            return False

    def caller(self, connection, owner):
        fd = connection.fileno()
        return subprocess.run([self.helper, 'match', str(fd), str(owner.root_pid), owner.root_birth],
                              pass_fds=(fd,), timeout=2).returncode == 0


class Ownership:
    def __init__(self, machine_id, kernel, readback=None, *, phase_readback=None):
        self.machine_id = machine_id
        self.kernel = kernel
        self.readback = readback
        self.phase_readback = phase_readback
        self.revoked = None
        self.active = {}
        self.lock = RLock()

    def _phase(self, req, reply):
        if (not self.phase_readback or
                set(req) != {'protocol', 'op', 'request_id', 'task_id', 'run_id', 'generation', 'phase', 'observations'} or
                not re.fullmatch(r'[a-z][a-z0-9_]{0,63}', req['phase'])):
            return reply
        with self.lock:
            run = self.active.get(req['run_id'])
            if (not run or req['generation'] != run.generation or req['task_id'] != run.task_id
                    or not self.kernel.alive(run)):
                return reply
        result = self.phase_readback(run, req['phase'], req['observations'])
        with self.lock:
            if self.active.get(run.run_id) != run or not self.kernel.alive(run):
                return reply
        required = {'object', 'order', 'delivery', 'readback'}
        if (not isinstance(result, dict) or not required <= set(result) <= required | {'review'}
                or not result['object'] or any(not isinstance(result[k], dict) or not result[k]
                                              for k in result if k != 'object')):
            return reply
        response = dict(reply, ok=True, data=result)
        if len(json.dumps(response, allow_nan=False).encode()) + 1 > 32768:
            return reply
        return response

    def control(self, req):
        reply = dict(protocol=PROTOCOL, request_id=req.get('request_id'), ok=False)
        try:
            if req.get('protocol') != PROTOCOL or not canonical_uuid(req['request_id']):
                return reply
            if req.get('op') == 'phase_readback':
                return self._phase(req, reply)
            with self.lock:
                if req.get('op') == 'register':
                    fields = set(Run.__annotations__) - {'generation'}
                    if set(req) != fields | {'op', 'protocol', 'request_id'}:
                        return reply
                    run = Run(**{k: req[k] for k in fields},generation=str(uuid4()))
                    if (not all(canonical_uuid(v) for v in [run.task_id,run.run_id,run.tenant_id]) or
                            run.machine_id != self.machine_id or run.run_id in self.active or
                            not all(type(p) is int and p > 1 for p in [run.root_pid,run.native_host_pid]) or
                            run.root_pid == run.native_host_pid or
                            not all(isinstance(b,str) and re.fullmatch(r'[1-9][0-9]{0,19}', b)
                                    for b in [run.root_birth,run.native_host_birth]) or
                            any(r.root_pid == run.root_pid for r in self.active.values()) or not self.kernel.alive(run)):
                        return reply
                    self.revoked = None
                    self.active[run.run_id] = run
                    return dict(reply,ok=True,generation=run.generation)
                if req.get('op') == 'revoke' and set(req) == {'protocol','op','request_id','run_id','generation'}:
                    if not canonical_uuid(req['run_id']) or not canonical_uuid(req['generation']):
                        return reply
                    run = self.active.get(req['run_id'])
                    if run and run.generation != req['generation']:
                        return reply
                    if run:
                        del self.active[run.run_id]
                        self.revoked = (run, monotonic())
                    return dict(reply, ok=True)
                if req.get('op') == 'readback' and set(req) == {'protocol','op','request_id','task_id','run_id','generation'}:
                    if not self.revoked or not self.readback:
                        return reply
                    run, revoked_at = self.revoked
                    if monotonic() - revoked_at > 60 or not all(req[k] == getattr(run,k) for k in ('task_id','run_id','generation')):
                        return reply
                    self.revoked = None
                    result = self.readback(run)
                    if (not isinstance(result,dict) or set(result) != {'task_id','run_id','verified','evidence'}
                            or result['verified'] is not True or result['run_id'] != run.run_id or result['task_id'] != run.task_id
                            or not isinstance(result['evidence'],list) or not result['evidence']
                            or not all(isinstance(e,dict) and set(e)=={'ref'} and isinstance(e['ref'],str) and e['ref'] for e in result['evidence'])
                            or len(json.dumps(result).encode()) > 32768):
                        return reply
                    return dict(reply,ok=True,data=result)
        except (TypeError, ValueError, KeyError, OSError, subprocess.SubprocessError):
            pass
        return reply

    def authorize(self, connection):
        with self.lock:
            found = [run for run in self.active.values()
                     if self.kernel.alive(run) and self.kernel.caller(connection,run)]
            if len(found) != 1:
                raise PermissionError('RUN_NOT_OWNED')
            return found[0]

    def serve_control(self, channel: socket.socket):
        try:
            with channel.makefile('rb') as source:
                while True:
                    data = source.readline(4097)
                    if not data or len(data)>4096 or not data.endswith(b'\n'):
                        return
                    request = json.loads(data)
                    if not isinstance(request,dict):
                        return
                    reply = self.control(request)
                    channel.sendall(json.dumps(reply).encode()+b'\n')
        finally:
            with self.lock:
                self.active.clear()
                self.revoked = None
