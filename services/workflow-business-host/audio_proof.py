"""Seal verified native recordings to the authenticated business owner."""
import hmac
import json
import re

AUDIO_SEAL_OPERATIONS = ('capture_audio_original', 'witness_audio_original')
SHA256 = re.compile(rb'^[a-f0-9]{64}$')


def audio_proof_reply(line, operation, principal, key):
    if not line.endswith(b'\n'):
        return None
    args = line[:-1].split(b' ')
    if len(args) not in (2, 3) or not SHA256.fullmatch(args[1]):
        return None
    identity = json.dumps(principal, sort_keys=True, separators=(',', ':')).encode()
    tag = hmac.digest(key, b'foundation-native-audio/v1\x00' + identity + b'\x00' + args[1], 'sha256').hex().encode()
    if args[0] == b'seal-audio' and operation in AUDIO_SEAL_OPERATIONS and len(args) == 2:
        return b'proof ' + tag + b'\n'
    if args[0] == b'verify-audio' and len(args) == 3 and operation in (*AUDIO_SEAL_OPERATIONS, 'asr'):
        if hmac.compare_digest(tag, args[2]):
            return b'yes\n'
    return None
