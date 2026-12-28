"""阶段证据仅从本机 Brain 原单及宿主控制 FD 读取，不接收业务 HTTP 请求。"""
from datetime import datetime
import hashlib
import http.client
import json
import os
import re
import time
from uuid import UUID

SHA = re.compile('[0-9a-f]{64}')
MAX_AGE_MS = 300_000


def require(ok):
    if not ok:
        raise ValueError('PHASE_EVIDENCE_MISMATCH')


def digest(data):
    return hashlib.sha256(json.dumps(data, sort_keys=True, ensure_ascii=False, allow_nan=False,
                                     separators=(',', ':')).encode()).hexdigest()


def brain_task(task_id):
    require(str(UUID(task_id)) == task_id)
    connection = http.client.HTTPConnection('127.0.0.1', 5221, timeout=5)
    try:
        token = os.environ.get('BRAIN_INTERNAL_TOKEN')
        headers = {'Authorization': 'Bearer ' + token} if token else {}
        connection.request('GET', '/api/brain/tasks/' + task_id, headers=headers)
        response = connection.getresponse()
        require(response.status == 200)
        raw = response.read(4194305)
        require(len(raw) <= 4194304)
        return json.loads(raw)
    finally:
        connection.close()


def original(task, owner):
    payload, result = task['payload'], task['result']
    job = result['foundation_runner']
    run, binding = job['run'], job['managed_binding']
    workflow = payload['workflow_key']
    require(task['id'] == job['task_id'] == run['task_id'] == owner.task_id
            and task['status'] == 'in_progress' and task['claimed_by'] == 'foundation:' + owner.machine_id
            and not result.get('foundation_agent_process') and not result.get('foundation_reconciliation')
            and payload['source'] == 'notion_foundation' and payload['requires_native_agent'] is True
            and owner.machine_id == job['machine_id'] == payload['foundation_request']['machine_id']
            and owner.tenant_id == task['tenant_id'] == payload['tenant_id'] == job['tenant_id'] == binding['tenant_id']
            and SHA.fullmatch(run['definition_sha256'])
            and payload['managed_binding_key'] == binding['key'] == run['input']['binding_key'] == 'yuesheng_cloud_5045'
            and owner.run_id == job['run_id'] == run['run_id'] == run['input']['run_tag']
            and run['input'] == job['input'] and run['input']['business'] == payload['workflow_input']['business']
            and payload['workflow_input']['binding_key'] == binding['key']
            and job['execution_mode'] == 'native-parent' and job['completion_mode'] == 'skill-deliveries-v1'
            and workflow == run['contract']['workflow'] and job['release']['target'] == owner.machine_id + '/' + workflow
            and job['deadline_ms'] == run['deadline_ms'])
    revision = job['runtime']['profile_ref']['revision']
    require(re.fullmatch('[0-9a-f]{40}', revision))
    start = datetime.fromisoformat(task['started_at'].replace('Z', '+00:00'))
    require(start.tzinfo is not None)
    return job, workflow, revision, int(start.timestamp() * 1000)


def read_phase(owner, phase, observations, *, fetch=brain_task, clock=time.time):
    """取回不同线程独立核对的交件摘要。具体对象及外部查询结论由只读复核者负责。"""
    try:
        require(set(observations) == {'delivery', 'readback', 'definition_sha256'})
        sent, checked = observations['delivery'], observations['readback']
        require(set(sent) == {'thread', 'at', 'checks'} and set(checked) == set(sent) | {'proof', 'query'})
        for observation in (sent, checked):
            require(str(UUID(observation['thread'])) == observation['thread']
                    and type(observation['at']) is int and isinstance(observation['checks'], list)
                    and all(SHA.fullmatch(v) for v in observation['checks']))
        require(sent['thread'] != checked['thread'] and sent['checks'] == checked['checks'])
        hashes = sent['checks'] + [checked['proof'], checked['query']]
        require(all(SHA.fullmatch(v) for v in hashes) and len(set(hashes)) == len(hashes))
        job, workflow, revision, start = original(fetch(owner.task_id), owner)
        require(observations['definition_sha256'] == job['run']['definition_sha256'])
        now = int(clock() * 1000)
        require(start <= sent['at'] <= checked['at'] <= now < job['deadline_ms']
                and now - checked['at'] <= MAX_AGE_MS)
        activities = [a['key'] for a in job['run']['contract']['activities']]
        count = len(sent['checks'])
        require(0 < count <= len(activities) and phase in ('verify_stage', 'verify_final')
                and (phase == 'verify_final') == (count == len(activities)))
        # Worker 另以冻结的 verification.instances 校验阶段、作用域和版本。
        scope = activities[:count]
        batch = digest([owner.tenant_id, owner.task_id, owner.run_id, job['run']['definition_sha256'],
                        digest(job['input']), scope])
        common = dict(tenant_id=owner.tenant_id, id=owner.task_id, run_id=owner.run_id,
                      workflow_key=workflow, revision=revision, phase=phase, scope=scope, object_id=batch)
        def record(role, actor, source, at, **values):
            ref = digest([common, role, actor, source, at, values])
            return dict(common, role=role, ref=ref, actor=actor, source=source, at=at, side_effects=[], **values)
        # 004 比较的是本阶段原件集合的独立核对结果，不授予业务写入权。
        target = dict(activities=scope, matched=True)
        order = record('order', 'brain', 'frozen-order', start, expected=target,
                       via='independent-readback', max_age_ms=MAX_AGE_MS, semantic=False)
        delivery = record('delivery', sent['thread'], 'commander', sent['at'],
                          output=dict(activities=activities[:len(sent['checks'])], matched=bool(sent['checks'])),
                          originals=sent['checks'])
        readback = record('readback', checked['thread'], 'independent-readback', checked['at'],
                          output=dict(activities=activities[:len(checked['checks'])], matched=checked['checks']==sent['checks']),
                          originals=checked['checks'], proof=checked['proof'], query=checked['query'])
        refs = dict(order=order['ref'], delivery=delivery['ref'], readback=readback['ref'], review='')
        return dict(object=dict(common, refs=refs), order=order, delivery=delivery, readback=readback)
    except (ValueError, KeyError, TypeError, AttributeError, OSError, http.client.HTTPException, OverflowError):
        return None
