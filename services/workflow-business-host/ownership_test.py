import copy
import json
from io import BytesIO
import socket
from threading import Thread
from time import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from uuid import uuid4
from ownership import Ownership, PROTOCOL
from service import Request, guard_owner
from business_receipts import BusinessReceipts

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
        for operation in ('record_read','record_update','record_insert','company_snapshot','describe',
                          'outbox_fields','outbox_deliver','outbox_read','external_record_read','action_reserve','action_reservation_read'):
            with self.subTest(operation=operation):
                self.assert_revoked_reply(operation)

    def test_guard_only_confirms_current_ownership(self):
        digest = b'c' * 64
        for command in (b'seal-audio ' + digest, b'verify-audio ' + digest + b' ' + digest, b'check'):
            with self.subTest(command=command):
                server, client = socket.socketpair()
                with client:
                    with server:
                        client.sendall(b'check\n' + command + b'\n')
                        client.shutdown(socket.SHUT_WR)
                        approvals = iter([True, command != b'check'])
                        guard_owner(server, lambda: next(approvals))
                    with client.makefile('rb') as stream:
                        self.assertEqual(stream.read(), b'yes\n')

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

class BusinessReceiptContract(unittest.TestCase):
    def setUp(self):
        self.receipts = BusinessReceipts()
        self.owner = SimpleNamespace(generation=str(uuid4()))
        self.source = {'operation': 'record_read', 'input': {'record_resource': 'review',
                       'payload': {'store': 'catalogue', 'id': 'target'}}}
        self.value = {'row': {'id': 'target'}, 'related': {'transcript': 'observed'}}
        self.deadline = int(time()*1000)+60000
        self.reference = self.receipts.publish(self.owner, self.source, self.value, 'a'*64, self.deadline)['reference']
        self.action = {'operation': 'record_update', 'input': {'record_resource': 'review',
                       'payload': {'store': 'catalogue', 'key': {'id': 'target'},
                                   'receipts': {'material': self.reference}}}}

    def test_same_authorized_read_can_prove_write(self):
        data = self.receipts.for_request(self.owner, self.action)
        self.assertEqual(data['material']['reference'], self.reference)
        self.assertEqual(data['material']['kind'], 'record_read')
        self.assertEqual(data['material']['result'], self.value)

    def test_wrong_run_resource_store_or_row_rejected(self):
        with self.assertRaises(PermissionError):
            self.receipts.for_request(SimpleNamespace(generation=str(uuid4())), self.action)
        for field, value in [('record_resource', 'different')]:
            action = copy.deepcopy(self.action)
            action['input'][field] = value
            with self.assertRaises(PermissionError):
                self.receipts.for_request(self.owner, action)
        for field, value in [('store', 'different'), ('key', {'id': 'another'})]:
            action = copy.deepcopy(self.action)
            action['input']['payload'][field] = value
            with self.assertRaises(PermissionError):
                self.receipts.for_request(self.owner, action)

    def test_empty_result_does_not_produce_reference_and_unissued_reference_is_rejected(self):
        self.assertIsNone(self.receipts.publish(self.owner, self.source, None, 'a'*64, self.deadline))
        self.action['input']['payload']['receipts']['material'] = 'native:'+str(uuid4())
        with self.assertRaises(PermissionError):
            self.receipts.for_request(self.owner, self.action)

    def test_expiry_and_revocation_before_publish(self):
        with patch('business_receipts.monotonic',return_value=float('inf')):
            with self.assertRaises(PermissionError):
                self.receipts.for_request(self.owner, self.action)
        response={'protocol':'foundation-business-receipt/v1','sha256':'b'*64,'result':self.value, 'deadline_ms':self.deadline}
        with self.assertRaises(PermissionError):
            self.receipts.output(self.owner,self.source,response,lambda:False)
        self.assertFalse(self.receipts.entries)

    def test_retired_audio_operations_cannot_issue_receipts(self):
        response = {'protocol':'foundation-business-receipt/v1','sha256':'d'*64,
                    'result':{'text':'sample'},'deadline_ms':self.deadline}
        for operation in ('capture_audio_original', 'witness_audio_original', 'asr'):
            with self.subTest(operation=operation):
                request = {'operation':operation, 'input':{'audio_resource':'sample'}}
                with self.assertRaisesRegex(ValueError, 'BUSINESS_RECEIPT_KIND'):
                    self.receipts.output(self.owner, request, response, lambda:True)
                self.assertEqual(list(self.receipts.entries), [self.reference])


if __name__=='__main__': unittest.main()
