import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import orders from './order-record-client.js';
import {readNativeCompanySnapshot} from './native-company-snapshot.mjs';
import {exact, need, privateFile} from './registered-activity/business-scope.mjs';

const name = /^[a-z][a-z0-9_]{0,63}$/;
const remoteId = /^[a-zA-Z0-9]{5,120}$/;
const recordId = /^rec[A-Za-z0-9]{6,40}$/;
const sensitive = /password|credential|secret|token|api_?key|private_?key|cookie|authorization/i;
const safeAlias = key => name.test(key) && !sensitive.test(key) && !['prototype','constructor'].includes(key);
const object = value => value && Object.getPrototypeOf(value)===Object.prototype;

function resourcesFor(scope) {
  const settings = scope.resource.native_external_record_reads;
  return settings && Object.hasOwn(settings,scope.workflow) ? settings[scope.workflow] : undefined;
}

function checkedGrant(grant) {
  need(grant,'EXTERNAL_RECORD_GRANT');
  exact(grant,['provider','base','table','credential_alias','company_policy','base_field','table_field','id_field','fields','matches']);
  need(grant.provider==='feishu' && [grant.base,grant.table].every(value=>typeof value==='string' && remoteId.test(value)) &&
    [grant.credential_alias,grant.company_policy,grant.base_field,grant.table_field,grant.id_field].every(value=>typeof value==='string' && safeAlias(value)),
  'EXTERNAL_RECORD_GRANT');
  const fields = object(grant.fields) && Object.entries(grant.fields);
  need(fields?.length>=1 && fields.length<=24 && fields.every(([alias,column])=>
    safeAlias(alias) && typeof column==='string' && column.length>0 && column.length<=120 && !sensitive.test(column)),
  'EXTERNAL_RECORD_FIELDS');
  const matches = object(grant.matches) && Object.entries(grant.matches);
  need(matches?.length>=1 && matches.every(([alias,key])=>Object.hasOwn(grant.fields,alias) && typeof key==='string' && safeAlias(key)),
  'EXTERNAL_RECORD_SCOPE');
  return grant;
}

export function describeExternalRecords(scope) {
  return Object.entries(resourcesFor(scope)??{})
    .filter(([resource])=>safeAlias(resource))
    .map(([record_resource,entry])=>({record_resource,payload_keys:[],fields:Object.keys(checkedGrant(entry).fields),
      capability:'read_only',conditional_update:false}));
}

function scalar(value) {
  if (value===undefined || value===null) return null;
  if (typeof value==='string' || typeof value==='number' || typeof value==='boolean') return value;
  if (Array.isArray(value) && value.every(item=>object(item)&&typeof item.text==='string'))
    return value.map(item=>item.text).join('');
  if (object(value) && typeof value.link==='string') return value.link;
  if (object(value) && typeof value.name==='string') return value.name;
  throw Error('BUSINESS_EXTERNAL_RECORD_FIELD_VALUE');
}

async function openRecords(context,route,deadlineAt) {
  return orders.orderClient(route,{
    env:{LEADGEN_FEISHU_CREDENTIALS:privateFile(context.credentials.feishu)},deadlineAt,
  });
}

export async function readExternalRecord(scope,principal,input,{
  connect, revalidate, openExternalRecords=openRecords,
}) {
  exact(input,['record_resource','payload']);
  exact(input.payload,[]);
  const key = input.record_resource;
  need(typeof key==='string' && safeAlias(key),'EXTERNAL_RECORD_RESOURCE');
  const available = resourcesFor(scope);
  const grant = checkedGrant(available && Object.hasOwn(available,key) && available[key]);
  const frozen = scope.business?.scope;
  const id = frozen && Object.hasOwn(frozen,grant.id_field) && frozen[grant.id_field];
  need(typeof id==='string' && recordId.test(id),'EXTERNAL_RECORD_SCOPE');

  const company = await readNativeCompanySnapshot(scope,principal,{},connect);
  const route = company.runtime_config[grant.company_policy];
  need(route?.status==='verified' && route.ssot==='feishu' &&
    route[grant.base_field]===grant.base && route[grant.table_field]===grant.table,'EXTERNAL_RECORD_COMPANY_ROUTE');
  if(scope.resource.context.profile && scope.resource.context.serial!=='none') {
    const account=company.device_binding;
    const expected=scope.resource.context.sender_id??scope.resource.context.account;
    need(account?.douyin_id===expected && typeof expected==='string' && expected.length>0,'EXTERNAL_RECORD_ACCOUNT');
  }
  await revalidate();
  need(scope.deadline>Date.now(),'DEADLINE');
  const client = await openExternalRecords(scope.resource.context,
    {account:grant.credential_alias,base:grant.base,lead:grant.table},scope.deadline);
  await revalidate();
  need(scope.deadline>Date.now(),'DEADLINE');
  const row = await client.get(id);
  need(row?.record_id===id && object(row.fields),'EXTERNAL_RECORD_SCOPE');
  const fields = Object.fromEntries(Object.entries(grant.fields).map(([alias,column])=>
    [alias,scalar(Object.hasOwn(row.fields,column)?row.fields[column]:null)]
  ));
  need(Object.entries(grant.matches).every(([alias,source])=>
    Object.hasOwn(frozen,source) && ['string','number','boolean'].includes(typeof frozen[source]) &&
    fields[alias]===frozen[source]),'EXTERNAL_RECORD_SCOPE');

  const latest = await readNativeCompanySnapshot(scope,principal,{},connect);
  need(isDeepStrictEqual(latest,company),'EXTERNAL_RECORD_COMPANY_CHANGED');
  const readback = {record_id:id,fields};
  need(Buffer.byteLength(JSON.stringify(readback))<=20*1024,'EXTERNAL_RECORD_OVERSIZED');
  return {task_id:principal.task_id,run_id:principal.run_id,company_id:company.company_id,
    tenant_id:company.tenant_id,policy_id:company.policy_id,policy_version:company.version,
    capability:'read_only',...readback,readback_sha256:createHash('sha256').update(JSON.stringify(readback)).digest('hex')};
}
