"""验证同 UID 的不同 Codex 根隔离，以及连接时身份与当前根进程仍存活。"""
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import unittest

HERE = Path(__file__).resolve().parent

@unittest.skipUnless(sys.platform == 'darwin', 'Darwin 内核审计接口')
class PeerIdentityTest(unittest.TestCase):
    def test_lineage(self):
        with tempfile.TemporaryDirectory() as raw:
            directory = Path(raw)
            helper = directory / 'identity'
            subprocess.run(['cc', '-Wall', '-Wextra', '-Werror', str(HERE/'peer_identity.c'), '-lbsm', '-o', str(helper)], check=True)
            server = socket.socket(socket.AF_UNIX)
            self.addCleanup(server.close)
            server.bind(str(directory/'socket'))
            server.listen()
            client = 'import socket,sys;s=socket.socket(socket.AF_UNIX);s.connect(sys.argv[1]);s.sendall(b"x");s.recv(1)'
            parent = 'import subprocess,sys;sys.exit(subprocess.run([sys.executable,"-c",sys.argv[1],sys.argv[2]],start_new_session=True).returncode)'
            children = [subprocess.Popen([sys.executable,'-c',parent,client,str(directory/'socket')],start_new_session=True) for _ in range(2)]
            peers = [server.accept()[0] for _ in children]
            for conn in peers: conn.recv(1)
            def start(p):
                return subprocess.check_output([helper,'start',str(p.pid)],text=True).strip()
            handles = [(child,start(child)) for child in children]
            def match(conn,p,t):
                return subprocess.run([helper,'match',str(conn.fileno()),str(p.pid),t],pass_fds=(conn.fileno(),)).returncode == 0
            try:
                for conn in peers:
                    self.assertEqual(sum(match(conn,p,t) for p,t in handles),1)
                    self.assertFalse(any(match(conn,p,str(int(t)+1)) for p,t in handles))
                self.assertEqual(sum(match(peers[0],p,t) for p,t in handles if match(peers[1],p,t)),0)
                for conn in peers: conn.sendall(b'x')
                for child in children: child.wait(timeout=5)
                self.assertFalse(any(match(peers[0],p,t) for p,t in handles))
            finally:
                for conn in peers: conn.close()
                for child in children:
                    if child.poll() is None: child.kill()
                    child.wait()
if __name__ == '__main__': unittest.main()
