import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {readNativeCompanySnapshot} from '../native-company-snapshot.mjs';

const workflow = 'archive_curation';
function fixture(value) {
  const company_id=randomUUID(), tenant_id=randomUUID(), task_id=randomUUID(), run_id=randomUUID();
  const line='external-archive', policy_id='v34-policy', version=34;
  const principal={task_id,run_id,tenant_id,machine_id:'fixture-mac'};
  const snapshot={company_id,tenant_id,version,config_status:'enabled',
    runtime_config:{policy_id,routing:{line_key:line},
      planning_policy:{terms:[value],token:'redact-this'},ungranted:'hide-this'}};
  const resource={context:{company_id,tenant_id,line,verification:{policy_id,policy_version:version}},
    native_company_snapshots:{[workflow]:{fields:['runtime_config.planning_policy']}}};
  const scope={workflow,resource,deadline:Date.now()+30000};
  const events=[];
  const connect=async()=>({query:async (_query,args)=>{
    assert.deepEqual(args,[company_id,tenant_id,version,line,policy_id]);
    return {rows:[{db:'zenithjoy',snapshot}]};
  },end:async()=>{events.push('closed');}});
  return {read:()=>readNativeCompanySnapshot(scope,principal,{},connect),events};
}

test('公司快照完整返回与生产规模相当的授权字段，保留中文与非 BMP 字符', async()=>{
  const original='选题📘'.repeat(5800)+'Z'.repeat(11100);
  assert.equal(Buffer.byteLength(original),69100);
  const {read,events}=fixture(original);
  const result=await read();
  assert.deepEqual(result.runtime_config.planning_policy,{terms:[original]});
  assert.equal(result.runtime_config.ungranted,undefined);
  assert.deepEqual(events,['closed']);
});

test('公司快照拒绝超 UTF-8 容量或 JSON 转义后过大的授权投影', async()=>{
  for (const original of ['x'.repeat(129*1024),'\u007f'.repeat(58*1024)]) {
    const {read,events}=fixture(original);
    await assert.rejects(read(),/BUSINESS_COMPANY_SNAPSHOT_OVERSIZED/);
    assert.deepEqual(events,['closed']);
  }
});
