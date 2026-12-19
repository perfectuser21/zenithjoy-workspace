import {isDeepStrictEqual} from 'node:util';
import records from '../order-record-client.js';
import {isRecord, requireBinding} from './binding.mjs';
import {checkCompany} from './business-scope.mjs';
import {createDataProvider, withFactPool} from './data-provider.mjs';
import {openOrders} from './order-record-access.mjs';
import {deliverOnce, deliveryDigest} from './outbox-delivery.mjs';
import {createScopedRecordStore} from './scoped-record-store.mjs';

function get(value, segments) {
  return segments.reduce((item, field) => item != null && Object.hasOwn(item, field) ? item[field] : undefined, value);
}
function plain(value) {
  if (Array.isArray(value)) return value.map(entry => typeof entry?.text === 'string' ? entry.text : '').join('');
  if (isRecord(value) && typeof value.link === 'string') return value.link;
  return value;
}
function externalOrder(api, markerField, recipientField, recipient) {
  return {
    async find(fields) {
      const matches = [], duplicates = [];
      for (const record of await api.all()) {
        if (typeof record.record_id !== 'string' || !isRecord(record.fields)) continue;
        const row = {id:record.record_id, fields:Object.fromEntries(Object.keys(fields).map(name => [name,plain(record.fields[name])]))};
        if (row.fields[markerField] === fields[markerField]) matches.push(row);
        else if (String(row.fields[recipientField] ?? '').toLowerCase() === recipient.toLowerCase()) duplicates.push(row);
      }
      return {matches,duplicates};
    },
    create: fields => api.post(fields),
  };
}

function deliveryConfig(binding) {
  const configs = Object.values(binding.record_stores ?? {}).flatMap(store =>
    store.delivery === undefined ? [] : [store.delivery]);
  requireBinding(isRecord(configs[0]) && configs.every(config => isDeepStrictEqual(config, configs[0])), 'delivery_grant');
  return configs[0];
}

async function readOriginalOrder(row, api, config) {
  const {id_field:idField,recipient_field:recipientField,marker}=config;
  if (row.state === 'pending') return {state:'pending',[idField]:null};
  const recipient=get(row.payload,config.bound_fields[recipientField]);
  requireBinding(typeof recipient==='string' && recipient.length>0,'delivery_readback');
  const sameRecipient=record=>String(plain(record?.fields?.[recipientField])??'').toLowerCase()===recipient.toLowerCase();
  const unknown={state:'unknown',[idField]:null};
  if (row.state === 'protected') {
    const prior=await api.get(row[idField]);
    return prior?.record_id===row[idField] && sameRecipient(prior) ? {state:'protected',[idField]:row[idField]} : unknown;
  }
  const fields=row.fields, sha256=row.fields_sha256;
  requireBinding(isRecord(fields) && deliveryDigest(fields)===sha256 &&
    fields[marker.field]===marker.prefix+row.id+':'+row.payload_sha256+marker.suffix &&
    fields[recipientField]===recipient,'delivery_fields');
  let id=row[idField];
  if (row.state === 'attempted') {
    const {matches,duplicates}=await externalOrder(api,marker.field,recipientField,recipient).find(fields);
    if (matches.length!==1 || duplicates.length!==0) return unknown;
    id=matches[0].id;
  }
  const record=await api.get(id);
  if (record?.record_id!==id || !sameRecipient(record) || Object.entries(fields).some(([name,value])=>
    !isDeepStrictEqual(plain(record.fields?.[name]),value))) return unknown;
  return {state:row.state==='confirmed'?'confirmed':'observed',[idField]:id,fields_sha256:sha256};
}

export function createOutboxDeliveryTool(deps = {}, companyOptions = {}) {
  return createDataProvider(['outbox_fields','outbox_deliver','outbox_read'], async (request, supplied) => {
    const {pool,c,binding,input,kind,authorizeDelivery,externalRoute}=request;
    const config = deliveryConfig(binding);
    const authorize=authorizeDelivery && (async ()=>{
      await checkCompany(pool,c,companyOptions);
      await authorizeDelivery();
    });
    const open=async()=>{
      if (authorize) await authorize();
      return supplied.openOrders(c,binding.deadline_ms,externalRoute);
    };
    const permitted = new Set([...config.allowed_fields, ...Object.keys(config.bound_fields), ...Object.keys(config.fixed_fields)]);
    if (kind === 'outbox_fields') {
      requireBinding(Object.keys(input).length === 0, 'delivery_fields');
      const api = await open();
      return {fields:(await api.fields()).filter(field => permitted.has(field.field_name))
        .map(field=>({name:field.field_name,type:field.type}))};
    }

    const key = Object.fromEntries(Object.entries(config.key).map(([name,path]) => [name,get(binding,path)]));
    requireBinding(Object.values(key).every(value => typeof value==='string' && value.length>0),'delivery_key');
    const store = createScopedRecordStore(pool, config.policy, {...c, run_id:binding.run_id}, {authorizeUpdate:authorize});
    const boundRow = row => isRecord(row?.payload) && row.run_tag === binding.run_id &&
      typeof row.id==='string' && row.id.length>0 && row.qualification_status==='passed' &&
      row.payload_sha256===deliveryDigest(row.payload);
    if (kind === 'outbox_read') {
      requireBinding(Object.keys(input).length===0,'delivery_grant');
      const row=await store.read(key);
      requireBinding(boundRow(row) && ['pending','attempted','confirmed','protected'].includes(row.state),'delivery_record');
      const order = row.state==='pending'
        ? {state:'pending',[config.id_field]:null}
        : await readOriginalOrder(row,await open(),config);
      return {...order,outbox_id:row.id,payload_sha256:row.payload_sha256};
    }

    const required = ['key','outbox_id','payload_sha256','qualification_status','fields'];
    requireBinding(Object.keys(input).length === required.length && required.every(key => Object.hasOwn(input,key)), 'delivery_grant');
    requireBinding(isDeepStrictEqual(input.key,key), 'delivery_key');
    requireBinding(isRecord(input.fields) && Object.entries(input.fields).every(([name,value]) =>
      permitted.has(name) && name !== config.marker.field && ['string','number'].includes(typeof value) &&
      (!config.allowed_fields.includes(name) || String(value).length <= 12000)), 'delivery_fields');

    return supplied.lock(c.line, async ()=>{
      const row = await store.read(key);
      requireBinding(boundRow(row) && row.id===input.outbox_id &&
        input.qualification_status===row.qualification_status && row.payload_sha256===input.payload_sha256, 'delivery_record');
      // Agent supplies the complete business fields. Frozen bindings reject drift before reserving the effect.
      for (const [name,path] of Object.entries(config.bound_fields)) {
        const original = get(row.payload,path);
        requireBinding(typeof original === 'string' && original.length > 0 && input.fields[name] === original, 'delivery_fields');
      }
      for (const [name,requiredValue] of Object.entries(config.fixed_fields)) {
        requireBinding(input.fields[name] === requiredValue, 'delivery_fields');
      }
      const fields = {...input.fields, [config.marker.field]:config.marker.prefix+row.id+':'+row.payload_sha256+config.marker.suffix};
      const api = await open();
      return deliverOnce({
        store,key,fields,authorize,
        external:externalOrder(api,config.marker.field,config.recipient_field,fields[config.recipient_field]),
        idField:config.id_field,attemptField:config.attempt_field,expectedFields:config.policy.update.expected,
      });
    });
  }, {openOrders,lock:records.withOrderLock,...deps},[],companyOptions);
}

export async function readFact(request) {
  return withFactPool(request,'dispatch.receipt',async pool=>{
    const {binding,args}=request,c=binding.resource.context;
    const config=deliveryConfig(binding);
    requireBinding(isRecord(args) && Object.keys(args).length===0,'delivery_grant');
    const key=Object.fromEntries(Object.entries(config.key).map(([field,path])=>[field,get(binding,path)]));
    requireBinding(Object.values(key).every(value=>typeof value==='string'&&value.length>0),'delivery_key');
    const store=createScopedRecordStore(pool,config.policy,{...c,run_id:binding.run_id});
    const row=await store.read(key);
    if (!row) return {status:'available',source:'outbox',facts:{rows:[],records:[]}};
    requireBinding(row.run_tag===binding.run_id &&
      isRecord(row.payload) && deliveryDigest(row.payload)===row.payload_sha256,'delivery_record');
    const found=[];
    if(row.state==='confirmed'){
      requireBinding(isRecord(row.fields) && deliveryDigest(row.fields)===row.fields_sha256,'delivery_fields');
      const api=await openOrders(c,binding.cleanup_deadline_ms);
      const record=await api.get(row[config.id_field]);
      requireBinding(record?.record_id===row[config.id_field] && Object.entries(row.fields).every(([name,value])=>
        plain(record.fields?.[name])===value),'delivery_readback');
      found.push(record);
    }
    return {status:'available',source:'outbox/platform',facts:{rows:[row],records:found}};
  });
}

export const invokeCapability = createOutboxDeliveryTool();
