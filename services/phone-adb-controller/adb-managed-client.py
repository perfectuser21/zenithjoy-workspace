#!/usr/bin/env python3
"""固定宿主策略的ADB客户端；不拥有任何server生命周期权限。"""
import types
import base64
import ipaddress
import hashlib
import json
import socket
import os
from pathlib import Path
import re
import subprocess
import sys


def policy_path():
    if 'ZJ_ADB_HOST_CONFIG' in os.environ:
        value = os.environ['ZJ_ADB_HOST_CONFIG']
        if not value or not os.path.isabs(value):
            raise ValueError('ADB_MANAGED_CONFIG_REQUIRED')
        return value
    default = Path.home() / '.config/zenithjoy/adb-service.json'
    if not os.path.lexists(default):
        raise ValueError('ADB_MANAGED_CONFIG_REQUIRED')
    return str(default)


def route_module():
    path = Path(__file__).resolve().with_name('adb-existing-route.py')
    module = types.ModuleType('managed_adb_route')
    module.__file__ = str(path)
    exec(compile(path.read_bytes(), str(path), 'exec'), module.__dict__)
    return module


def parse_args(argv, port):
    serial = None
    index = 0
    while index < len(argv) and argv[index].startswith('-'):
        option = argv[index]
        if option not in ('-H', '-P', '-s') or index + 1 >= len(argv):
            raise ValueError('ADB_MANAGED_ARGUMENT_REFUSED')
        value = argv[index + 1]
        if option == '-H' and value != '127.0.0.1':
            raise ValueError('ADB_MANAGED_ENDPOINT_MISMATCH')
        if option == '-P' and value != str(port):
            raise ValueError('ADB_MANAGED_ENDPOINT_MISMATCH')
        if option == '-s':
            if serial is not None or not re.fullmatch(r'[A-Za-z0-9_.:-]{1,200}', value):
                raise ValueError('ADB_MANAGED_SERIAL_INVALID')
            serial = value
        index += 2
    command = argv[index:]
    if not command:
        raise ValueError('ADB_MANAGED_COMMAND_REQUIRED')
    forbidden = {'start-server', 'kill-server', 'server', 'nodaemon', 'fork-server', 'connect',
                 'disconnect', 'reconnect', 'root', 'unroot', 'tcpip', 'usb', 'attach', 'detach',
                 'pair', 'mdns', 'keygen', 'host-features', 'server-status'}
    if command[0] in forbidden or command[0].startswith('-'):
        raise ValueError('ADB_MANAGED_LIFECYCLE_REFUSED')
    if command[0] in ('devices', 'version'):
        if serial is not None or command not in (['devices'], ['devices', '-l'], ['version']):
            raise ValueError('ADB_MANAGED_READ_ARGUMENTS_INVALID')
    elif serial is None:
        raise ValueError('ADB_MANAGED_SERIAL_REQUIRED')
    return serial, command


def parent_leaf(argv):
    path = os.environ.get('WFR_COLLECTION_LEAF_SOCKET')
    nonce = os.environ.get('WFR_COLLECTION_LEAF_NONCE', '')
    if not path or not os.path.isabs(path) or not re.fullmatch(r'[a-f0-9]{48}', nonce):
        raise ValueError('ADB_MANAGED_COLLECTION_PARENT_REQUIRED')
    try:
        with socket.socket(socket.AF_UNIX) as peer:
            peer.settimeout(300)
            peer.connect(path)
            peer.sendall(json.dumps({'nonce': nonce, 'argv': argv}).encode() + b'\n')
            peer.shutdown(socket.SHUT_WR)
            data = bytearray()
            while True:
                chunk = peer.recv(65536)
                if not chunk:
                    break
                data.extend(chunk)
                if len(data) > 12 * 1024 * 1024:
                    raise ValueError('ADB_MANAGED_COLLECTION_OUTPUT_LIMIT')
        result = json.loads(data)
        if result.get('ok') is not True or type(result.get('code')) is not int:
            raise ValueError('ADB_MANAGED_COLLECTION_PARENT_REJECTED')
        return result['code'], base64.b64decode(result['stdout'], validate=True), base64.b64decode(result['stderr'], validate=True)
    except (OSError, KeyError, TypeError, json.JSONDecodeError) as error:
        raise ValueError('ADB_MANAGED_COLLECTION_PARENT_UNAVAILABLE') from error


def client_version(binary, *, recheck=None, environment=None):
    if 'WFR_COLLECTION_LEAF_SOCKET' in os.environ:
        code, stdout, _ = parent_leaf(['version'])
        text = stdout.decode('utf8')
        if code or re.findall(r'^Android Debug Bridge version 1\.0\.([0-9]+)\r?$', text, re.M) != ['41']:
            raise ValueError('ADB_MANAGED_CLIENT_PROTOCOL_MISMATCH')
        return text
    try:
        output, retried = route_module().verified_client_version(binary, **({'environment': environment} if environment is not None else {}))
    except ValueError as error:
        if str(error) == 'ADB_ROUTE_CLIENT_PROTOCOL_MISMATCH':
            raise ValueError('ADB_MANAGED_CLIENT_PROTOCOL_MISMATCH') from error
        raise
    if retried and recheck is not None:
        recheck()
    return output


def forward_leaf(argv):
    code, stdout, stderr = parent_leaf(argv)
    sys.stdout.buffer.write(stdout)
    sys.stderr.buffer.write(stderr)
    return code


def main(argv):
    scoped = 'WFR_COLLECTION_LEAF_SOCKET' in os.environ
    if not scoped:
        os.environ['ZJ_ADB_HOST_CONFIG'] = policy_path()
    route = route_module()
    policy = route.read_host_policy(os.environ.get('WFR_COLLECTION_POLICY_FILE')) if scoped else route.read_host_policy()
    if not policy:
        raise ValueError('ADB_MANAGED_CONFIG_REQUIRED')
    binary = policy.get('adb_bin')
    if not isinstance(binary, str) or not os.path.isabs(binary) or not os.path.isfile(binary) or not os.access(binary, os.X_OK):
        raise ValueError('ADB_MANAGED_BINARY_INVALID')
    serial, command = parse_args(argv, policy['port'])
    if policy.get('schema_version') == 2:
        route.instance_module().verify_binary(policy)
        binary = policy['adb_realpath']
    for name, expected in [('ADB_SERVER_SOCKET', policy['endpoint']),
                           ('ANDROID_ADB_SERVER_PORT', str(policy['port'])),
                           ('ANDROID_ADB_SERVER_ADDRESS', '127.0.0.1'),
                           ('DOUYIN_ADB_PORT', str(policy['port']))]:
        if name in os.environ and os.environ[name] != expected:
            raise ValueError('ADB_MANAGED_ENV_ENDPOINT_MISMATCH')
    version_options = {'environment': route.instance_module().adb_environment(os.environ)} if policy.get('schema_version') == 2 else {}
    if command == ['version']:
        print(client_version(binary, **version_options), end='')
        return 0
    # 检查整个host（包括forbidden端口），不能devices时跳过附加server守卫。
    if command[0] == 'devices':
        host = route.inspect_managed_host(policy=policy)
        print('List of devices attached')
        for device in host['devices']:
            print(device['serial'] + '\t' + device['state'])
        return 0
    leaf_argv = ['-H', '127.0.0.1', '-P', str(policy['port']), '-s', serial, *command]
    if scoped and policy.get('schema_version') == 2 and os.environ.get('WFR_COLLECTION_PARENT_EPOCH') == '1':
        # The private producer selects the live locator and verifies fresh authority before and after executing the leaf.
        client_version(binary, **version_options)
        return forward_leaf(leaf_argv)
    locator = os.environ.get('WFR_REGISTERED_ADB_LOCATOR')
    if locator:
        match = re.fullmatch(r'([0-9.]+):([1-9][0-9]{0,4})', locator)
        if (scoped or policy.get('schema_version') != 2 or policy['transport'] != 'tcp'
                or os.environ.get('DOUYIN_REGISTERED_GUARD') != '1'
                or not os.path.isabs(os.environ.get('WFR_RUN_DIR', ''))
                or not match or int(match[2]) > 65535):
            raise ValueError('ADB_MANAGED_REGISTERED_LOCATOR_INVALID')
        try:
            ipaddress.IPv4Address(match[1])
        except ipaddress.AddressValueError as error:
            raise ValueError('ADB_MANAGED_REGISTERED_LOCATOR_INVALID') from error
    transport_serial = locator or serial
    def verify_target():
        if policy.get('schema_version') == 2:
            route.instance_module().verify_binary(policy)
        if scoped and policy.get('schema_version') == 2:
            # schema2已由固定源码registry授权；仅看该instance，不扫描或借用默认/其它epoch。
            measured = route.inspect_managed_host(policy)
            target = [r for r in measured['devices'] if r['serial'] == transport_serial]
            if target != [{'serial': transport_serial, 'state': 'device'}]:
                raise ValueError('ADB_MANAGED_INSTANCE_TARGET_UNAVAILABLE')
        elif scoped:
            actual = route.select_existing_unique_route(serial, policy['endpoint'])
            if actual != policy['port']:
                raise ValueError('ADB_MANAGED_ENDPOINT_MISMATCH')
            # 如宿主已有全局策略，仍须另过原严格检查，不能被本run策略削弱。
            if route.read_host_policy() is not None:
                route.select_route(serial, policy['endpoint'])
        else:
            route.select_route(transport_serial, policy['endpoint'])
    def verified_locator(**options):
        answer = route.instance_module().authorize_epoch(policy, serial, os.environ.get('WFR_RUN_DIR'), **options) or {}
        return answer.get('adb_serial', None if locator else serial)
    preflight_locator = None
    try:
        verify_target()
    except ValueError as error:
        if locator or policy.get('schema_version') != 2 or not str(error).startswith((
                'ADB_MANAGED_INSTANCE_TARGET_UNAVAILABLE', 'ADB_ROUTE_TARGET_UNAVAILABLE')):
            raise
        candidate = None
        if not scoped and policy['transport'] == 'tcp':
            devices = route.inspect_managed_host(policy)['devices']
            if len(devices) == 1 and devices[0]['state'] == 'device':
                # The live inventory supplies only a candidate. The final epoch proof
                # still binds this exact address to the requested hardware before exec.
                candidate = devices[0]['serial']
            if (not devices and os.environ.get('DOUYIN_REGISTERED_PREFLIGHT_RECOVERY') == '1'
                    and os.environ.get('DOUYIN_REGISTERED_GUARD') == '1'
                    and len(command) == 2 and command[0] == 'shell'
                    and hashlib.sha256(command[1].encode()).hexdigest()
                    == 'b28be8abeb6e377b135e1699742ca13aa812c56238c71e9f51813d90ad22bd74'):
                preflight_locator = verified_locator(registered_preflight=True)
        transport_serial = preflight_locator or candidate or verified_locator()
        if transport_serial == serial:
            raise
        verify_target()
    client_version(binary, recheck=verify_target, **version_options)
    ambient = route.instance_module().adb_environment(os.environ) if policy.get('schema_version') == 2 else os.environ
    env = dict(ambient, ADB_SERVER_SOCKET=policy['endpoint'])
    for name in ('ANDROID_ADB_SERVER_PORT', 'ANDROID_ADB_SERVER_ADDRESS', 'ANDROID_SERIAL',
                 'ADB_VENDOR_KEYS', 'ADB_LIBUSB', 'ADB_LOCAL_TRANSPORT_MAX_PORT'):
        env.pop(name, None)
    # numeric -H is deliberately not localhost: a missing server must not be spawned.
    if policy.get('schema_version') == 2:
        route.instance_module().verify_binary(policy)
        if (preflight_locator or verified_locator()) != transport_serial:
            raise ValueError('ADB_MANAGED_DEVICE_IDENTITY_CHANGED')
        route.instance_module().verify_binary(policy)
    if scoped:
        return forward_leaf(leaf_argv)
    actual = [*leaf_argv[:5], transport_serial, *command]
    os.execve(binary, [binary, *actual], env)


# Exact finite codes only: a new upstream code requires an explicit review.
INSTANCE_ERROR_CODES = frozenset({
    'ADB_INSTANCE_BINARY',
    'ADB_INSTANCE_CREDENTIAL_REQUIRED',
    'ADB_INSTANCE_EPOCH_AUTHORITY',
    'ADB_INSTANCE_EPOCH_INSTANCE',
    'ADB_INSTANCE_EPOCH_RUN_DIR',
    'ADB_INSTANCE_FILE',
    'ADB_INSTANCE_FILE_CHANGED',
    'ADB_INSTANCE_PATH',
    'ADB_INSTANCE_POLICY',
    'ADB_INSTANCE_PRIVATE_AUTH_AUTHORITY',
    'ADB_INSTANCE_REGISTRY_BINARY',
    'ADB_INSTANCE_REGISTRY_ENDPOINT',
    'ADB_INSTANCE_REGISTRY_IDENTITY',
    'ADB_INSTANCE_REGISTRY_INSTANCES',
    'ADB_INSTANCE_REGISTRY_PARTNERS',
    'ADB_INSTANCE_REGISTRY_POLICY',
    'ADB_INSTANCE_REGISTRY_ROW',
    'ADB_INSTANCE_REGISTRY_SCHEMA',
    'ADB_INSTANCE_REGISTRY_VERIFIER',
    'ADB_INSTANCE_SOURCE',
    'ADB_INSTANCE_SOURCE_BYTES',
    'ADB_INSTANCE_STARTUP_AUTHORITY',
    'ADB_INSTANCE_STARTUP_RECEIPT_REQUIRED',
    'ADB_INSTANCE_VERIFIER_AUTHORITY',
    'ADB_INSTANCE_VERIFIER_BINARY',
    'ADB_INSTANCE_VERIFIER_TIMEOUT',
    'ADB_INSTANCE_VERIFIER_EPOCH_ADMISSION_DRIFT',
    'ADB_INSTANCE_VERIFIER_EPOCH_ADMISSION_SCOPE',
    'ADB_INSTANCE_VERIFIER_EPOCH_AGENT_INPUT',
    'ADB_INSTANCE_VERIFIER_EPOCH_ARCHIVE',
    'ADB_INSTANCE_VERIFIER_EPOCH_BUSINESS_BINDING',
    'ADB_INSTANCE_VERIFIER_EPOCH_BUSINESS_CENTRAL',
    'ADB_INSTANCE_VERIFIER_EPOCH_BUSINESS_COMPANY',
    'ADB_INSTANCE_VERIFIER_EPOCH_BUSINESS_DRIFT',
    'ADB_INSTANCE_VERIFIER_EPOCH_BUSINESS_TASK',
    'ADB_INSTANCE_VERIFIER_EPOCH_BUSINESS_TASK_RUN',
    'ADB_INSTANCE_VERIFIER_EPOCH_CENTRAL_INVENTORY',
    'ADB_INSTANCE_VERIFIER_EPOCH_CLI_NOT_APPLICABLE',
    'ADB_INSTANCE_VERIFIER_EPOCH_CLI_USAGE',
    'ADB_INSTANCE_VERIFIER_EPOCH_DAEMON_IDENTITY',
    'ADB_INSTANCE_VERIFIER_EPOCH_DAEMON_LISTENER',
    'ADB_INSTANCE_VERIFIER_EPOCH_DAEMON_SCOPE',
    'ADB_INSTANCE_VERIFIER_EPOCH_DAEMON_SOURCE',
    'ADB_INSTANCE_VERIFIER_EPOCH_ENV_BINDING',
    'ADB_INSTANCE_VERIFIER_EPOCH_EVIDENCE_ROOT',
    'ADB_INSTANCE_VERIFIER_EPOCH_FROZEN_DRIFT',
    'ADB_INSTANCE_VERIFIER_EPOCH_FROZEN_REFERENCE',
    'ADB_INSTANCE_VERIFIER_EPOCH_HOST_INVENTORY',
    'ADB_INSTANCE_VERIFIER_EPOCH_LIVE_ROUTES',
    'ADB_INSTANCE_VERIFIER_EPOCH_PREFLIGHT_RECOVERY_FAILED',
    'ADB_INSTANCE_VERIFIER_EPOCH_LOCAL_HANDOFF',
    'ADB_INSTANCE_VERIFIER_EPOCH_POLICY_PATH',
    'ADB_INSTANCE_VERIFIER_EPOCH_RECORD_DIGEST',
    'ADB_INSTANCE_VERIFIER_EPOCH_REFERENCE_ID',
    'ADB_INSTANCE_VERIFIER_EPOCH_RUNTIME_SNAPSHOT',
    'ADB_INSTANCE_VERIFIER_EPOCH_SOURCE_POLICY',
})


if __name__ == '__main__':
    try:
        sys.exit(main(sys.argv[1:]))
    except Exception as error:
        message = str(error)
        safe = message if isinstance(error, ValueError) and (message in INSTANCE_ERROR_CODES or message.startswith(('ADB_MANAGED_', 'ADB_HOST_', 'ADB_ROUTE_'))) else 'ADB_MANAGED_FAILED'
        print(safe, file=sys.stderr)
        sys.exit(2)
