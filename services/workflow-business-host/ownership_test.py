import json
from io import BytesIO
import socket
from threading import Thread
from types import SimpleNamespace
import unittest
from uuid import uuid4
from ownership import Ownership, PROTOCOL
from service import Request
from audio_proof import audio_proof_reply

def uid(): return str(uuid4())
class KernelFixture:
    peers = {}
    def alive(self, run):
        return self.peers.get(run.root_pid) == (run.native_host_pid,run.native_host_birth,run.root_birth)
    def caller(self, client, run):
        return client == run.root_pid

class ControlContract(unittest.TestCase):
    def test_revoke_and_close(self):
        kernel=KernelFixture()
        kernel.peers={22:(11,'1010','2020'),33:(11,'1010','3030')}
        def readback(owner):
            return {'task_id':owner.task_id,'run_id':owner.run_id,'verified':True,'evidence':[{'ref':'fixture-row'}]}
        owners=Ownership('host',kernel,readback)
        left,right=socket.socketpair()
        thread=Thread(target=owners.serve_control,args=(left,));thread.start()
        reader=right.makefile('rb')
        def control(op,**fields):
            req={'protocol':PROTOCOL,'request_id':uid(),'op':op,**fields}
            right.sendall(json.dumps(req).encode()+b'\n')
            reply=json.loads(reader.readline())
            self.assertEqual(reply['request_id'],req['request_id'])
            return reply
        fields=dict(task_id=uid(),run_id=uid(),tenant_id=uid(),machine_id='host',native_host_pid=11,
                    native_host_birth='1010',root_pid=22,root_birth='2020')
        try:
            self.assertFalse(control('register',**dict(fields,root_birth='wrong'))['ok'])
            registered=control('register',**fields)
            self.assertTrue(registered['ok'])
            self.assertEqual(owners.authorize(22).task_id,fields['task_id'])
            with self.assertRaises(PermissionError): owners.authorize(33)
            self.assertFalse(control('revoke',run_id=fields['run_id'],generation=uid())['ok'])
            query=dict(task_id=fields['task_id'],run_id=fields['run_id'],generation=registered['generation'])
            self.assertFalse(control('readback',**query)['ok'])
            self.assertTrue(control('revoke',run_id=fields['run_id'],generation=registered['generation'])['ok'])
            self.assertFalse(control('readback',**dict(query,task_id=uid()))['ok'])
            self.assertFalse(control('readback',**dict(query,generation=uid()))['ok'])
            self.assertEqual(control('readback',**query)['data']['evidence'],[{'ref':'fixture-row'}])
            self.assertFalse(control('readback',**query)['ok'])
            with self.assertRaises(PermissionError): owners.authorize(22)
            self.assertTrue(control('register',**fields)['ok'])
            kernel.peers[22]=(11,'new-host','2020')
            with self.assertRaises(PermissionError): owners.authorize(22)
        finally:
            reader.close();right.close();thread.join(3);left.close()
        self.assertFalse(thread.is_alive())
        self.assertFalse(owners.active)

    def test_protected_result_revocation_after_backend_before_http_reply(self):
        for operation in ('record_read','record_update','record_insert','company_snapshot','describe','asr','capture_audio_original'):
            with self.subTest(operation=operation):
                self.assert_revoked_reply(operation)

    def test_audio_proof_requires_the_signed_manifest_and_original_principal(self):
        owner = dict(task_id=uid(), run_id=uid(), tenant_id=uid(), machine_id='host')
        key, digest = b'fixture-key', b'c' * 64
        seal = b'seal-audio ' + digest + b'\n'
        self.assertIsNone(audio_proof_reply(seal, 'asr', owner, key))
        proof = audio_proof_reply(seal, 'capture_audio_original', owner, key).split()[1]
        verify = b'verify-audio ' + digest + b' ' + proof + b'\n'
        self.assertEqual(audio_proof_reply(verify, 'asr', owner, key), b'yes\n')
        self.assertIsNone(audio_proof_reply(verify, 'record_read', owner, key))
        self.assertIsNone(audio_proof_reply(verify[:-1], 'asr', owner, key))
        self.assertIsNone(audio_proof_reply(verify, 'asr', owner, b'other-key'))
        for field in owner:
            with self.subTest(field=field):
                self.assertIsNone(audio_proof_reply(verify, 'asr', dict(owner, **{field:uid()}), key))
        self.assertIsNone(audio_proof_reply(verify.replace(digest,b'd'*64), 'asr', owner, key))

    def assert_revoked_reply(self, operation):
        original = object()
        revoked = False
        replies = []
        def authorize(_connection):
            if revoked:
                raise PermissionError('revoked')
            return original
        def execute(principal, _request, authorized):
            nonlocal revoked
            self.assertIs(principal, original)
            self.assertTrue(authorized())
            revoked = True
            return {'id':'protected-record'}
        body = json.dumps({'operation':operation,'input':{}}).encode()
        handler = SimpleNamespace(path='/business', headers={'Content-Length':str(len(body))},
            connection=SimpleNamespace(settimeout=lambda _:None), rfile=BytesIO(body),
            owners=SimpleNamespace(authorize=authorize), execute=execute,
            reply=lambda status, result:replies.append((status,result)))
        Request.do_POST(handler)
        self.assertEqual(replies,[(403,{'code':'RUN_NOT_OWNED'})])

if __name__=='__main__': unittest.main()
