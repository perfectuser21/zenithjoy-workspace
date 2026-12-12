"""Worker 私有控制通道登记运行，普通业务请求按本机内核的真实连接者绑定到本单。"""
import argparse
import errno
import fcntl
import signal
import functools
import json
import os
from pathlib import Path
import socket
import socketserver
import stat
import subprocess
import threading
from http.server import BaseHTTPRequestHandler
from business_receipts import BusinessReceipts
from ownership import Kernel, Ownership
from audio_proof import AUDIO_SEAL_OPERATIONS, audio_proof_reply


class Server(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    daemon_threads = True


class Request(BaseHTTPRequestHandler):
    def __init__(self, *args, owners, execute, **kwargs):
        self.owners = owners
        self.execute = execute
        super().__init__(*args, **kwargs)

    def log_message(self, *_):
        pass

    def do_POST(self):
        if self.path != '/business':
            return self.reply(404, {'code':'NOT_FOUND'})
        try:
            size = int(self.headers.get('Content-Length',0))
            if not 0 < size <= 2 * 1024 * 1024 or 'Transfer-Encoding' in self.headers:
                return self.reply(400, {'code':'INVALID_BODY'})
            self.connection.settimeout(15)
            self.owners.authorize(self.connection)
            req = json.loads(self.rfile.read(size))
            if (not isinstance(req,dict) or set(req) != {'operation','input'} or
                    not isinstance(req['operation'],str) or not isinstance(req['input'],dict)):
                return self.reply(400, {'code':'INVALID_BODY'})
            # 仅受管业务实现能读取绑定与数据库连接。模型提交的输入不能覆盖主体。
            principal = self.owners.authorize(self.connection)
            def authorized():
                return self.owners.authorize(self.connection) == principal
            result = self.execute(principal,req,authorized)
            if req['operation'] in ('record_read','record_update','record_insert','company_snapshot','describe','asr',
                                    *AUDIO_SEAL_OPERATIONS,
                                    'outbox_fields','outbox_deliver','outbox_read','external_record_read',
                                    'action_reserve','action_reservation_read') and not authorized():
                raise PermissionError('RUN_NOT_OWNED')
            return self.reply(200,result)
        except PermissionError:
            return self.reply(403,{'code':'RUN_NOT_OWNED'})
        except (TypeError,ValueError,UnicodeError):
            return self.reply(400,{'code':'INVALID_BODY'})
        except (OSError,subprocess.SubprocessError):
            return self.reply(503,{'code':'BUSINESS_RESULT_UNKNOWN'})

    def reply(self, status, result):
        raw = json.dumps(result,separators=(',',':')).encode()
        self.send_response(status)
        self.send_header('Content-Type','application/json')
        self.send_header('Cache-Control','no-store')
        self.send_header('Content-Length',str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)


def start(*, address, control, owners, execute):
    if control.family != socket.AF_UNIX or control.type != socket.SOCK_STREAM:
        raise ValueError('EXPECTED_PRIVATE_UNIX_STREAM')
    control.getpeername()
    folder = Path(address).parent
    metadata = folder.lstat()
    if (not stat.S_ISDIR(metadata.st_mode) or metadata.st_uid != os.geteuid() or
            metadata.st_mode & 0o022 or folder.resolve() != folder):
        raise PermissionError('INVALID_OPERATOR_SOCKET_DIRECTORY')
    handler = functools.partial(Request,owners=owners,execute=execute)
    lockfile = os.open(str(address)+'.lock', os.O_CREAT|os.O_NOFOLLOW|os.O_RDWR|os.O_NONBLOCK, 0o600)
    try:
        locked=os.fstat(lockfile)
        if not stat.S_ISREG(locked.st_mode) or locked.st_uid!=os.geteuid() or locked.st_nlink!=1 or locked.st_mode & 0o077:
            raise PermissionError('INVALID_SOCKET_LOCK')
        fcntl.flock(lockfile,fcntl.LOCK_EX|fcntl.LOCK_NB)
        try:
            stale=os.lstat(address)
        except FileNotFoundError:
            stale=None
        if stale:
            if not stat.S_ISSOCK(stale.st_mode) or stale.st_uid!=os.geteuid():
                raise PermissionError('INVALID_SOCKET_OWNER')
            with socket.socket(socket.AF_UNIX,socket.SOCK_STREAM) as probe:
                if probe.connect_ex(address)!=errno.ECONNREFUSED:
                    raise FileExistsError('ACTIVE_SOCKET')
            if os.path.samestat(stale,os.lstat(address)):
                os.unlink(address)
        serve(address,control,owners,handler)
    finally:
        os.close(lockfile)


def serve(address,control,owners,handler):
    with Server(address,handler) as server:
        identity=os.lstat(address)
        os.chmod(address,0o600)
        def control_loop():
            try:
                owners.serve_control(control)
            finally:
                server.shutdown()
        t = threading.Thread(target=control_loop,daemon=True)
        t.start()
        try:
            server.serve_forever(poll_interval=.1)
        finally:
            try:
                if os.path.samestat(identity,os.lstat(address)):
                    os.unlink(address)
            except FileNotFoundError:
                pass


if __name__ == '__main__':
    p = argparse.ArgumentParser()
    p.add_argument('--socket',required=True)
    p.add_argument('--control-fd',required=True,type=int)
    p.add_argument('--machine-id',required=True)
    p.add_argument('--identity-helper',required=True)
    p.add_argument('--backend',required=True)
    p.add_argument('--backend-node',help='宿主登记的 Node 可执行文件绝对路径')
    p.add_argument('--readback-backend',help='固定的宿主只读验收命令')
    args = p.parse_args()
    receipts = BusinessReceipts()
    def readback(owner):
        principal={k:getattr(owner,k) for k in ('task_id','run_id','machine_id','tenant_id')}
        command=([args.backend_node] if args.backend_node else [])+[args.readback_backend]
        output=subprocess.run(command,input=json.dumps({'principal':principal}).encode(),
                              stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,check=True,timeout=25,
                              close_fds=True,env={k:v for k,v in os.environ.items() if k not in
                              ('FOUNDATION_BUSINESS_GUARD_FD','FOUNDATION_BUSINESS_SOCKET','FOUNDATION_AGENT_CONTROL_FD')})
        if len(output.stdout)>32768:
            raise ValueError('READBACK_RESULT_SIZE')
        return json.loads(output.stdout)
    audio_proof_key = os.urandom(32)

    def execute(owner,request,authorized):
        principal = {k:getattr(owner,k) for k in ('task_id','run_id','machine_id','tenant_id')}
        held = receipts.for_request(owner,request)
        backend_input = {'principal':principal,'request':request}
        if held:
            backend_input['managed_receipts'] = held
        server,client = socket.socketpair()
        with server,client:
            def guard():
                try:
                    with server.makefile('rb') as stream:
                        while line := stream.readline(160):
                            if not authorized():
                                break
                            reply = b'yes\n' if line == b'check\n' else audio_proof_reply(
                                line, request['operation'], principal, audio_proof_key)
                            if reply is None:
                                break
                            server.sendall(reply)
                except (OSError,PermissionError,subprocess.SubprocessError):
                    pass
                finally:
                    try:
                        server.shutdown(socket.SHUT_RDWR)
                    except OSError:
                        pass
            checker = threading.Thread(target=guard,daemon=True)
            checker.start()
            with subprocess.Popen(([args.backend_node] if args.backend_node else [])+[args.backend],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,
                                  pass_fds=(client.fileno(),),env={**os.environ,'FOUNDATION_BUSINESS_GUARD_FD':str(client.fileno()),
                                  'FOUNDATION_BUSINESS_MANAGED_RECEIPTS':'1'}) as child:
                client.close()
                try:
                    data,_ = child.communicate(json.dumps(backend_input,allow_nan=False).encode(),timeout=120)
                except subprocess.TimeoutExpired:
                    child.kill()
                    child.wait()
                    raise
                if child.returncode:
                    raise OSError('BUSINESS_RESULT_UNKNOWN')
            return receipts.output(owner,request,json.loads(data),authorized)
    with socket.socket(fileno=args.control_fd) as control:
        signal.signal(signal.SIGTERM,lambda *_:control.shutdown(socket.SHUT_RDWR))
        start(address=args.socket,control=control,owners=Ownership(args.machine_id,Kernel(args.identity_helper),readback if args.readback_backend else None),execute=execute)
