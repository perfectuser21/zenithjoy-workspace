import records from '../order-record-client.js';
import {isRecord, requireBinding} from './binding.mjs';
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

export function createOutboxDeliveryTool(deps = {}) {
  return createDataProvider(['outbox_fields','outbox_deliver'], async ({pool,c,binding,activityKey,input,kind}, supplied) => {
    const config = binding.record_stores?.[activityKey]?.delivery;
    requireBinding(isRecord(config), 'delivery_grant');
    if(kind==='outbox_fields'){
      requireBinding(Object.keys(input).length===0,'delivery_fields');
      const api=await supplied.openOrders(c,binding.deadline_ms);
      return {fields:(await api.fields()).filter(field=>config.allowed_fields.includes(field.field_name))
        .map(field=>({name:field.field_name,type:field.type}))};
    }
    requireBinding(isRecord(input.fields) && Object.keys(input).length === 1 &&
      Object.keys(input.fields).every(name => config.allowed_fields.includes(name) &&
        ['string','number'].includes(typeof input.fields[name]) && String(input.fields[name]).length <= 12000),
      'delivery_grant');
    const values = Object.fromEntries(Object.entries(config.key).map(([name,path]) => [name,get(binding,path)]));
    requireBinding(Object.values(values).every(value => typeof value==='string' && value.length>0), 'delivery_key');
    const store = createScopedRecordStore(pool, config.policy, {...c, run_id:binding.run_id});
    return supplied.lock(c.line, async ()=>{
      const row = await store.read(values);
      requireBinding(isRecord(row?.payload) && row.run_tag===binding.run_id &&
        row.qualification_status==='passed' && row.payload_sha256===deliveryDigest(row.payload), 'delivery_record');
      const enforced = Object.fromEntries(Object.entries(config.bound_fields).map(([name,source]) => [name,get(row.payload,source)]));
      requireBinding(Object.values(enforced).every(value => typeof value==='string' && value.length>0) &&
        typeof row.id==='string' && row.id.length>0, 'delivery_record');
      const fields = {...input.fields,...enforced,...config.fixed_fields,
        [config.marker.field]:config.marker.prefix+row.id+':'+row.payload_sha256+config.marker.suffix};
      const api = await supplied.openOrders(c,binding.deadline_ms);
      return deliverOnce({
        store,key:values,fields,
        external:externalOrder(api,config.marker.field,config.recipient_field,fields[config.recipient_field]),
        idField:config.id_field,attemptField:config.attempt_field,expectedFields:config.policy.update.expected,
      });
    });
  }, {openOrders,lock:records.withOrderLock,...deps});
}

export async function readFact(request) {
  return withFactPool(request,'dispatch.receipt',async pool=>{
    const {binding,activityKey,args}=request,c=binding.resource.context;
    const config=binding.record_stores?.[activityKey]?.delivery;
    requireBinding(isRecord(config) && isRecord(args) && Object.keys(args).length===0,'delivery_grant');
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
