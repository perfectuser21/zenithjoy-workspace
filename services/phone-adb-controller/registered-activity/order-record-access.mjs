import routes from '../line-routes.js';
import orders from '../order-record-client.js';
import {privateFile} from './business-scope.mjs';
export async function openOrders(c,deadline) {
  return orders.orderClient(routes.routeOf(c.line),{env:{LEADGEN_FEISHU_CREDENTIALS:privateFile(c.credentials.feishu)},deadlineAt:deadline});
}
