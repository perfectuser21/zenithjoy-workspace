// 仅供历史协议回归。正式包不分发客户端，也不从本地包缓存补装。
export {GatewayProtocolClient, rawDataToString} from './vendor/official-gateway-client.mjs';
export function createClient(options){return new this.GatewayProtocolClient(options);}
export function openWire(options){return new this.WebSocket('ws://127.0.0.1:18789',options);}
