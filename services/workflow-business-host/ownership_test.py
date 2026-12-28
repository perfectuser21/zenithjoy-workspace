import copy
import json
from io import BytesIO
import socket
from threading import Thread
from time import time
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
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

class PhaseControlContract(unittest.TestCase):
    def setUp(self):
        self.kernel = KernelFixture()
        self.kernel.peers = {22: (11, '1010', '2020')}
        self.packet = dict(object='fixture', order={'id': 'order'}, delivery={'ref': 'delivery'},
                           readback={'ref': 'source'})
        self.read = Mock(return_value=self.packet)
        self.owners = Ownership('host', self.kernel, phase_readback=self.read)
        self.registration = dict(protocol=PROTOCOL, request_id=uid(), op='register',
                                 task_id=uid(), run_id=uid(), tenant_id=uid(), machine_id='host',
                                 native_host_pid=11, native_host_birth='1010', root_pid=22, root_birth='2020')
        self.owners.control(self.registration)
        self.run = self.owners.authorize(22)
        self.query = dict(protocol=PROTOCOL, request_id=uid(), op='phase_readback', task_id=self.run.task_id,
                          run_id=self.run.run_id, generation=self.run.generation, phase='verify_stage', observations={})

    def revoke(self):
        result = self.owners.control(dict(protocol=PROTOCOL, request_id=uid(), op='revoke',
                                          run_id=self.run.run_id, generation=self.run.generation))
        self.assertTrue(result['ok'])

    def assert_denied(self, **changes):
        result = self.owners.control(dict(self.query, **changes))
        self.assertFalse(result['ok'])
        self.assertNotIn('data', result)

    def test_phase_readback_is_not_a_model_operation(self):
        body = json.dumps({'operation': 'phase_readback', 'input': self.packet}).encode()
        handler = SimpleNamespace(path='/business', headers={'Content-Length': str(len(body))},
                                  connection=Mock(), rfile=BytesIO(body), owners=Mock(), execute=Mock(), reply=Mock())
        Request.do_POST(handler)
        handler.reply.assert_called_once_with(400, {'code': 'INVALID_BODY'})
        handler.execute.assert_not_called()

    def test_private_channel_phase_and_disconnect(self):
        server, client = socket.socketpair()
        with server, client:
            thread = Thread(target=self.owners.serve_control, args=(server,))
            thread.start()
            client.sendall(json.dumps(self.query).encode() + b'\n')
            client.shutdown(socket.SHUT_WR)
            with client.makefile('rb') as reader:
                result = json.loads(reader.readline())
            thread.join(3)
        self.assertFalse(thread.is_alive())
        self.assertEqual(result, dict(protocol=PROTOCOL, request_id=self.query['request_id'],
                                      ok=True, data=self.packet))
        self.read.assert_called_once_with(self.run, 'verify_stage', {})
        self.assert_denied()

    def test_mismatched_identity_unknown_fields_and_revoked_run(self):
        for change in (dict(task_id=uid()), dict(run_id=uid()), dict(generation=uid()),
                       dict(phase='Verify_stage'), dict(phase='../review'), dict(phase=''),
                       dict(order={}), dict(data=self.packet)):
            self.assert_denied(**change)
        self.revoke()
        self.assert_denied()
        self.read.assert_not_called()

    def test_kernel_identity_checked_before_and_after_fetch(self):
        def expire(*_):
            self.kernel.peers.clear()
            return self.packet
        self.read.side_effect = expire
        self.assert_denied()
        self.assert_denied()
        self.read.assert_called_once()

    def test_replaced_generation_during_fetch(self):
        def replace(*_):
            self.revoke()
            self.assertTrue(self.owners.control(self.registration)['ok'])
            return self.packet
        self.read.side_effect = replace
        self.assert_denied()
        self.assertNotEqual(self.owners.authorize(22).generation, self.run.generation)

    def test_missing_original_and_size_including_envelope(self):
        for result in (None, {}, dict(self.packet, readback=None), dict(self.packet, extra=True),
                       dict(self.packet, order={'ref': 'a' * 32600})):
            self.read.return_value = result
            self.assert_denied()
        self.read.return_value = dict(self.packet, review={'ref': 'review'})
        self.assertEqual(self.owners.control(self.query)['data'], self.read.return_value)


class PhaseEvidenceContract(unittest.TestCase):
    def setUp(self):
        from phase_evidence import read_phase
        self.read = read_phase
        self.owner = SimpleNamespace(task_id=uid(), run_id=uid(), tenant_id=uid(), machine_id='unit')
        self.now = 1767225602000
        fields = dict(task_id=self.owner.task_id, run_id=self.owner.run_id)
        binding = dict(binding_key='yuesheng_cloud_5045', business={'private':'not-released'})
        data = dict(binding, run_tag=self.owner.run_id)
        wf = 'douyin_video_processing'
        run = dict(fields, deadline_ms=self.now+10000, input=data, definition_sha256='b'*64,
                   contract=dict(workflow=wf, activities=[dict(key=k) for k in
                       ['preflight','dedup','qualification','collection','cleanup']]))
        job = dict(fields, run=run, input=data, machine_id='unit', tenant_id=self.owner.tenant_id,
                   managed_binding=dict(key=binding['binding_key'],tenant_id=self.owner.tenant_id),
                   completion_mode='skill-deliveries-v1', execution_mode='native-parent',
                   release=dict(target='unit/'+wf), deadline_ms=run['deadline_ms'],
                   runtime=dict(profile_ref=dict(revision='a'*40)))
        self.task = dict(id=self.owner.task_id, tenant_id=self.owner.tenant_id, started_at='2026-01-01T00:00:00Z', status='in_progress',
                         claimed_by='foundation:unit', result=dict(foundation_runner=job),
                         payload=dict(tenant_id=self.owner.tenant_id, managed_binding_key=binding['binding_key'], source='notion_foundation',
                                      requires_native_agent=True, workflow_key=wf, workflow_input=binding,
                                      foundation_request=dict(machine_id='unit')))
        checks = [str(i)*64 for i in range(3)]
        self.observed = dict(definition_sha256='b'*64, delivery=dict(thread=uid(),at=self.now-10,checks=checks),
                             readback=dict(thread=uid(),at=self.now-5,checks=checks.copy(),query='c'*64,proof='d'*64))

    def packet(self, phase='verify_stage'):
        return self.read(self.owner, phase, self.observed, fetch=lambda _:self.task, clock=lambda:self.now/1000)

    def test_bound_phase_proof_excludes_business_content(self):
        packet = self.packet()
        self.assertEqual(packet['readback']['scope'], ['preflight','dedup','qualification'])
        self.assertNotIn('not-released', json.dumps(packet))
        self.assertEqual(packet['object']['refs']['delivery'],packet['delivery']['ref'])
        self.assertEqual(self.packet(), packet)
        self.assertIsNone(self.packet('verify_final'))
        for row in (self.observed['delivery'], self.observed['readback']):
            row['checks'].extend(['3'*64,'4'*64])
        self.assertIsNone(self.packet())
        self.assertNotEqual(self.packet('verify_final')['object']['object_id'],packet['object']['object_id'])

    def test_refuse_expired_unrelated_or_inferred_claims(self):
        original = self.observed['readback']
        for change in [dict(proof=''),dict(thread=self.observed['delivery']['thread']),dict(at=self.now+1),
                       dict(at=self.now-20),dict(checks=['9'*64]),dict(body='raw'),dict(query='d'*64)]:
            self.observed['readback'] = dict(original,**change)
            self.assertIsNone(self.packet())
        self.observed['readback'] = original
        for key,value in [('run_id',uid()),('tenant_id',uid()),('task_id',uid()),('machine_id','other')]:
            saved = getattr(self.owner,key)
            setattr(self.owner,key,value)
            self.assertIsNone(self.packet())
            setattr(self.owner,key,saved)
        for obj,key,value in [(self.task,'tenant_id',uid()),(self.task['payload'],'managed_binding_key','other'),
                              (self.task['result']['foundation_runner']['run'],'definition_sha256','a'*64),
                              (self.task['result']['foundation_runner']['run'],'definition_sha256','')]:
            saved = obj[key]
            obj[key] = value
            self.assertIsNone(self.packet())
            obj[key] = saved
        self.task['status']='completed'
        self.assertIsNone(self.packet())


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
