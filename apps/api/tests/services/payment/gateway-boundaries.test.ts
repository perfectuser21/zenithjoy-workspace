import { createSign, generateKeyPairSync } from 'node:crypto';
import { MockAgent, fetch as request } from 'undici';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AlipayF2FProvider } from '../../../src/services/payment/alipay-f2f.provider';
import { WechatNativeProvider } from '../../../src/services/payment/wechat-native.provider';

const readPem = vi.hoisted(() => vi.fn());
vi.mock('fs', () => ({ readFileSync: readPem }));

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});
const notifyUrl = 'https://notify.invalid/callback';
const gateway = 'https://alipay.invalid';
const alipay = new AlipayF2FProvider({
  appId: 'app', appPrivateKey: privateKey, alipayPublicKey: publicKey,
  sellerId: 'seller', notifyUrl, gateway,
});
const wechat = new WechatNativeProvider({
  mchId: 'sample', appId: 'app', notifyUrl, serialNo: 'serial',
  merchantPrivateKey: privateKey, platformPublicKeys: { serial: publicKey }, apiV3Key: '',
});
const order = {
  outTradeNo: 'test1', amountFen: 101, description: '测试订单', expireAt: new Date(Date.now() + 60000),
};

describe('支付网关响应边界', () => {
  let agent: MockAgent;
  beforeEach(() => {
    agent = new MockAgent();
    agent.disableNetConnect();
    vi.stubGlobal('fetch', (url: string, init: Parameters<typeof request>[1]) =>
      request(url, { ...init, dispatcher: agent }));
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    readPem.mockReset();
    await agent.close();
  });

  it('微信创建失败和缺少二维码分别报错', async () => {
    const gateway = agent.get('https://api.mch.weixin.qq.com');
    const route = { path: '/v3/pay/transactions/native', method: 'POST' };
    gateway.intercept(route).reply(503, {});
    gateway.intercept(route).reply(200, {});
    await expect(wechat.createOrder(order)).rejects.toThrow('WECHAT_CREATE_ORDER_FAILED: HTTP 503');
    await expect(wechat.createOrder(order)).rejects.toThrow('响应缺少 code_url');
  });

  it('微信查单仅将明确不存在或终止的订单视为关闭，网关错误必须抛出', async () => {
    const gateway = agent.get('https://api.mch.weixin.qq.com');
    const route = { path: '/v3/pay/transactions/out-trade-no/test1?mchid=sample' };
    gateway.intercept(route).reply(404, {});
    gateway.intercept(route).reply(502, {});
    gateway.intercept(route).reply(200, { trade_state: 'REVOKED' });
    gateway.intercept(route).reply(200, {
      trade_state: 'SUCCESS', transaction_id: 'wx1', amount: { total: 101 },
    });
    await expect(wechat.queryOrder('test1')).resolves.toEqual({ status: 'closed' });
    await expect(wechat.queryOrder('test1')).rejects.toThrow('WECHAT_QUERY_FAILED: HTTP 502');
    await expect(wechat.queryOrder('test1')).resolves.toEqual({ status: 'closed' });
    await expect(wechat.queryOrder('test1')).resolves.toEqual({
      status: 'success', transactionId: 'wx1', amountFen: 101,
    });
  });

  it('支付宝不把空返回当成功，并区分网关故障和平台关单', async () => {
    const api = agent.get(gateway);
    const route = { path: '/', method: 'POST' };
    api.intercept(route).reply(502, {});
    api.intercept(route).reply(200, {});
    api.intercept(route).reply(200, { alipay_trade_query_response: { trade_status: 'TRADE_CLOSED' } });
    api.intercept(route).reply(200, {
      alipay_trade_query_response: { trade_status: 'TRADE_FINISHED', trade_no: 'a1' },
    });
    await expect(alipay.queryOrder('test1')).rejects.toThrow('ALIPAY_HTTP_502');
    await expect(alipay.createOrder(order)).rejects.toThrow('ALIPAY_CREATE_ORDER_FAILED: {}');
    await expect(alipay.queryOrder('test1')).resolves.toEqual({ status: 'closed' });
    await expect(alipay.queryOrder('test1')).resolves.toStrictEqual({
      status: 'success', amountFen: undefined, transactionId: 'a1',
    });
  });

  it('原样传播非超时网络错误，防止查单异常被视为已关闭', async () => {
    const failure = new TypeError('连接中断');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(failure));
    await expect(wechat.createOrder(order)).rejects.toBe(failure);
    await expect(wechat.queryOrder('test1')).rejects.toBe(failure);
    await expect(alipay.queryOrder('test1')).rejects.toBe(failure);
  });

  it('支付宝拒绝无签名通知', () => {
    expect(() => alipay.verifyCallback(Buffer.from('app_id=app'))).toThrow('缺少 sign');
  });

  it('签名合法但缺少订单字段的微信关闭通知不生成订单或交易号', () => {
    const raw = JSON.stringify({ event_type: 'TRANSACTION.CLOSED' });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = createSign('RSA-SHA256').update(timestamp + '\ntest\n' + raw + '\n')
      .sign(privateKey, 'base64');
    expect(wechat.verifyCallback(Buffer.from(raw), {
      'wechatpay-timestamp': timestamp, 'wechatpay-nonce': 'test',
      'wechatpay-serial': 'serial', 'wechatpay-signature': signature,
    })).toEqual({ outTradeNo: '', providerTransactionId: '', eventType: 'closed' });
  });

  describe('支付宝网关注册', () => {
    beforeEach(() => {
      vi.resetModules();
      vi.stubEnv('WX_PAY_MCHID', undefined);
      vi.stubEnv('ALIPAY_APP_ID', 'app');
      vi.stubEnv('ALIPAY_SELLER_ID', 'seller');
      vi.stubEnv('PAYMENT_NOTIFY_BASE_URL', notifyUrl);
      vi.stubEnv('ALIPAY_PRIVATE_KEY_PATH', 'fixture-private');
      vi.stubEnv('ALIPAY_PUBLIC_KEY_PATH', 'fixture-public');
      vi.spyOn(console, 'info').mockImplementation(() => {});
    });

    it.each([
      [undefined, 'https://openapi.alipay.com/gateway.do'],
      ['https://gateway.invalid/custom', 'https://gateway.invalid/custom'],
    ] as const)('按配置 %s 查单，精确把元还原为分', async (configured, expected) => {
      vi.stubEnv('ALIPAY_GATEWAY', configured);
      readPem.mockReturnValueOnce(privateKey).mockReturnValueOnce(publicKey);
      const registry = await import('../../../src/services/payment/provider-registry');
      registry.registerRealProvidersFromEnv();
      const url = new URL(expected);
      agent.get(url.origin).intercept({ path: url.pathname, method: 'POST' }).reply(200, {
        alipay_trade_query_response: {
          trade_status: 'TRADE_SUCCESS', trade_no: 'a2', total_amount: '2.05',
        },
      });
      await expect(registry.getProvider('alipay').queryOrder('test1')).resolves.toEqual({
        status: 'success', transactionId: 'a2', amountFen: 205,
      });
      agent.assertNoPendingInterceptors();
    });

    it('凭据加载抛非 Error 时不暴露原文且不注册失败的网关', async () => {
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      readPem.mockImplementationOnce(() => { throw 'synthetic-private-content'; });
      const registry = await import('../../../src/services/payment/provider-registry');
      registry.registerRealProvidersFromEnv();
      expect(registry.getProviderInitErrorsForHealth()).toEqual([
        { provider: 'alipay', errorType: 'string' },
      ]);
      expect(JSON.stringify(log.mock.calls)).not.toContain('synthetic-private-content');
      expect(() => registry.getProvider('alipay')).toThrow('UNKNOWN_PROVIDER: alipay');
    });
  });
});
