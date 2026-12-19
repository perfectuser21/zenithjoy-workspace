import {exact,need,privateFile} from './registered-activity/business-scope.mjs';
import {createOutboxDeliveryTool} from './registered-activity/outbox-delivery-tools.mjs';
import orderRecords from './order-record-client.js';

export const outboxOperations = ['outbox_fields','outbox_deliver','outbox_read'];
export const deliveryResourceName = /^[a-z][a-z0-9_]{0,63}$/;

export function resolveOutboxGrants(scope) {
  const catalog=scope.resource.native_outbox_deliveries;
  return catalog && Object.hasOwn(catalog,scope.workflow) ? catalog[scope.workflow] : {};
}

async function openRegisteredOrders(context, deadline, route) {
  return orderRecords.orderClient(route,{
    env:{LEADGEN_FEISHU_CREDENTIALS:privateFile(context.credentials.feishu)},deadlineAt:deadline,
  });
}

export function createNativeOutboxInvoker(deps={}) {
  const invoke=createOutboxDeliveryTool({openOrders:openRegisteredOrders,...deps},{managedCompany:true});
  return (scope,principal,request,{authorize})=>{
    const {input,operation}=request;
    exact(input,['delivery_resource','payload']);
    const {delivery_resource:name,payload}=input;
    need(typeof name==='string' && deliveryResourceName.test(name) && typeof authorize==='function','OUTBOX_RESOURCE');
    const grants=resolveOutboxGrants(scope);
    need(grants && Object.hasOwn(grants,name),'OUTBOX_GRANT');
    const grant=grants[name];
    exact(grant,['delivery','external_route']);
    const route=grant.external_route;
    exact(route,['account','base','lead']);
    need(typeof route.account==='string' && /^[A-Za-z0-9_-]{1,64}$/.test(route.account) &&
      typeof route.base==='string' && /^[A-Za-z0-9]{1,128}$/.test(route.base) &&
      typeof route.lead==='string' && /^tbl[A-Za-z0-9]{1,125}$/.test(route.lead),'OUTBOX_ROUTE');
    const {task_id,run_id}=principal;
    return invoke({
      kind:operation,identity:{task_id,run_id},authorizeDelivery:authorize,externalRoute:route,
      binding:{task_id,run_id,deadline_ms:scope.deadline,business:scope.business,resource:scope.resource,
        record_stores:{[name]:{delivery:grant.delivery}}},
      args:[JSON.stringify(payload)],
    });
  };
}

export const invokeNativeOutbox=createNativeOutboxInvoker();
