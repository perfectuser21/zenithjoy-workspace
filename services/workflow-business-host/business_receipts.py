"""Bounded, process-local receipts from the managed business backend."""
from collections import OrderedDict
import json
import re
from threading import Lock
from time import monotonic, time
from uuid import uuid4

PRODUCERS = {'record_read': 'record_read', 'company_snapshot': 'company_snapshot',
             'asr': 'asr_transcribe'}
WRITES = {'record_update', 'record_insert'}
MAX_ITEM_BYTES = 384 * 1024
MAX_TOTAL_BYTES = 12 * 1024 * 1024
MAX_RECEIPTS = 512
MAX_PER_OWNER = 64
MAX_REFERENCES = 12
DIGEST = re.compile(r'[a-f0-9]{64}')


def fingerprint(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'))


def record_binding(request):
    data = request['input']
    payload = data['payload']
    key = ({field: value for field, value in payload.items() if field != 'store'}
           if request['operation'] == 'record_read' else payload.get('key'))
    return (data['record_resource'], payload.get('store'), fingerprint(key))


class BusinessReceipts:
    def __init__(self):
        self.entries = OrderedDict()
        self.size = 0
        self.lock = Lock()

    def _delete(self, reference):
        self.size -= len(self.entries.pop(reference)[2])

    def publish(self, owner, request, result, digest, deadline_ms):
        kind = PRODUCERS.get(request['operation'])
        if not kind or result is None:
            return None
        if not isinstance(digest, str) or not DIGEST.fullmatch(digest):
            raise ValueError('BUSINESS_RECEIPT_DIGEST')
        seconds = deadline_ms / 1000 - time() if type(deadline_ms) is int else 0
        if seconds <= 0:
            raise PermissionError('BUSINESS_RECEIPT_EXPIRED')
        binding = record_binding(request) if kind == 'record_read' else None
        reference = 'native:' + str(uuid4())
        receipt = {'reference': reference, 'kind': kind, 'sha256': digest, 'result': result}
        data = json.dumps(receipt, separators=(',', ':'), allow_nan=False).encode()
        if len(data) > MAX_ITEM_BYTES:
            raise ValueError('BUSINESS_RECEIPT_SIZE')
        with self.lock:
            oldest = [key for key, entry in self.entries.items() if entry[0] == owner]
            if len(oldest) >= MAX_PER_OWNER:
                self._delete(oldest[0])
            while self.entries and (self.size + len(data) > MAX_TOTAL_BYTES or
                                    len(self.entries) >= MAX_RECEIPTS):
                self._delete(next(iter(self.entries)))
            self.entries[reference] = (owner, binding, data, monotonic() + seconds)
            self.size += len(data)
        return {'reference': reference, 'sha256': digest}

    def for_request(self, owner, request):
        if request['operation'] not in WRITES:
            return {}
        payload = request['input'].get('payload')
        references = payload.get('receipts') if isinstance(payload, dict) else None
        if not isinstance(references, dict):
            return {}
        resolved = {}
        with self.lock:
            for label, reference in references.items():
                # Unprefixed action names retain their legacy transport contract.
                if not isinstance(reference, str) or not reference.startswith('native:'):
                    continue
                if len(resolved) >= MAX_REFERENCES:
                    raise ValueError('BUSINESS_RECEIPT_COUNT')
                entry = self.entries.get(reference)
                if not entry:
                    raise PermissionError('BUSINESS_RECEIPT_UNKNOWN')
                issuer, binding, data, expires = entry
                if monotonic() >= expires:
                    self._delete(reference)
                    raise PermissionError('BUSINESS_RECEIPT_EXPIRED')
                if issuer != owner or (binding is not None and binding != record_binding(request)):
                    raise PermissionError('BUSINESS_RECEIPT_SCOPE')
                resolved[label] = json.loads(data)
        return resolved

    def output(self, owner, request, response, authorized):
        if not isinstance(response, dict) or response.get('protocol') != 'foundation-business-receipt/v1':
            return response
        if set(response) != {'protocol', 'sha256', 'result', 'deadline_ms'}:
            raise ValueError('BUSINESS_RECEIPT_RESULT')
        if not authorized():
            raise PermissionError('RUN_NOT_OWNED')
        result = response['result']
        if result is None:
            return None
        if not isinstance(result, dict) or 'receipt' in result:
            raise ValueError('BUSINESS_RECEIPT_RESULT')
        receipt = self.publish(owner, request, result, response['sha256'], response['deadline_ms'])
        if receipt is None:
            raise ValueError('BUSINESS_RECEIPT_KIND')
        return {**result, 'receipt': receipt}
