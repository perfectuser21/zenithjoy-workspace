import express, { type NextFunction, type Request, type Response } from 'express';
import request from 'supertest';
import { beforeEach, expect, it, vi } from 'vitest';
import { wechatConfigRouter } from '../wechat-config';

const store = vi.hoisted(() => ({
  getCSConfig: vi.fn(), getCSConfigByMachine: vi.fn(), saveCSConfig: vi.fn(),
  setupCSByMachine: vi.fn(), recordIdentityAlert: vi.fn(),
}));
const { query, notice, suggest, saveKB } = vi.hoisted(() => ({
  query: vi.fn(), notice: vi.fn(), suggest: vi.fn(), saveKB: vi.fn(),
}));
vi.mock('../../db/connection', () => ({ default: { query } }));
vi.mock('../../services/wechat/cs-account-config-store', () => store);
vi.mock('../../services/wechat/cs-outbound', () => ({ enqueueSetupSuccess: notice }));
vi.mock('../../services/wechat/cs-config-store', () => ({ saveBusinessKB: saveKB }));
vi.mock('../../llm/openrouter', () => ({ callOpenRouter: suggest }));
vi.mock('../../services/walking-skeleton.service', () => ({ validateLicense: vi.fn() }));
vi.mock('../../middleware/super-admin', () => ({ superAdminGuard: vi.fn() }));
vi.mock('../../middleware/tenant-context', () => ({
  tenantContext(req: Request, _res: Response, next: NextFunction) {
    Object.assign(req, { tenantRole: 'admin', tenantId: 'tenant-a' });
    next();
  },
}));

const app = express().use(express.json()).use(wechatConfigRouter);
const config = { persona: { self_name: '客服' }, whitelist: ['好友甲'] };
beforeEach(() => {
  vi.resetAllMocks();
  query.mockResolvedValue({ rows: [{ tenant_id: 'tenant-a' }] });
});

it('指定机器时不回退到另一个微信号的白名单', async () => {
  const get = () => request(app).get('/cs/agent-config?machine_id=m1&wechat_id=other');
  store.getCSConfig.mockResolvedValue(config);
  store.getCSConfigByMachine.mockResolvedValueOnce(null).mockResolvedValueOnce(config);
  expect((await get().expect(403)).body.error).toBe('UNBOUND_MACHINE');
  expect(store.recordIdentityAlert).toHaveBeenCalledWith('m1', 'unregistered_machine');
  await get().expect(200, config);
  expect(store.getCSConfigByMachine).toHaveBeenCalledWith('m1');
  expect(store.getCSConfig).not.toHaveBeenCalled();
  expect(store.recordIdentityAlert).toHaveBeenCalledTimes(1);
});

it('旧账号仅在存在配置时读取白名单，缺失身份不能触发默认配置', async () => {
  store.getCSConfig.mockResolvedValueOnce(null).mockResolvedValueOnce(config);
  await request(app).get('/cs/config/unknown').expect(404);
  await request(app).get('/cs/agent-config?wechat_id=old').expect(200, config);
  for (const [suffix, key] of [['?wechat_id=missing', 'missing'], ['', '(empty)']]) {
    const res = await request(app).get('/cs/agent-config' + suffix).expect(403);
    expect(res.body.error).toBe('UNREGISTERED_WECHAT');
    expect(store.recordIdentityAlert).toHaveBeenCalledWith(key, 'unregistered_wechat');
  }
  expect(store.getCSConfig.mock.calls).toEqual([['unknown'], ['old'], ['missing']]);
});

it('跨租户、机器未绑定和查询异常均拒绝写入或通知', async () => {
  query.mockResolvedValueOnce({ rows: [{ tenant_id: 'tenant-b' }] })
    .mockResolvedValueOnce({ rows: [] }).mockRejectedValueOnce('offline');
  for (const [path, status, code] of [
    ['/cs/config/other', 403, 'CROSS_TENANT'],
    ['/cs/setup/m1', 404, 'TARGET_NOT_FOUND'],
    ['/cs/setup/m2', 500, 'TARGET_LOOKUP_FAILED'],
  ] as const) {
    const res = await request(app).put(path).send(config).expect(status);
    expect(res.body.error.code).toBe(code);
  }
  expect(store.saveCSConfig).not.toHaveBeenCalled();
  expect(store.setupCSByMachine).not.toHaveBeenCalled();
  expect(notice).not.toHaveBeenCalled();
});

it('清空白名单与未设置白名单有别，非法值不得写入', async () => {
  await request(app).put('/cs/setup/m1').send({ whitelist: [42] }).expect(400);
  expect(store.setupCSByMachine).not.toHaveBeenCalled();
  store.setupCSByMachine.mockResolvedValue({ wechat_id: 'old', agent_id: 'a1' });
  store.getCSConfig.mockResolvedValueOnce(null).mockResolvedValueOnce({ key_contact_wechat: '甲' });
  const first = await request(app).put('/cs/setup/m1').send({ whitelist: [] }).expect(200);
  expect(first.body.setup_notice).toBeNull();
  expect(notice).not.toHaveBeenCalled();
  await request(app).put('/cs/setup/m1').send({ daily_limit: 0 }).expect(200);
  expect(store.setupCSByMachine.mock.calls).toEqual([['m1', { whitelist: [] }], ['m1', { daily_limit: 0 }]]);
  expect(notice).toHaveBeenCalledExactlyOnceWith({ agentId: 'a1', keyContact: '甲' });
});

it('知识库建议拒绝空白、非数组及无有效画像的模型输出，不写库', async () => {
  const path = '/business-kb/suggest-audience';
  for (const content of [undefined, '没有画像', '{}', '{"audience_segments":[null,{"code":1}]}']) {
    suggest.mockResolvedValueOnce({ content });
    const res = await request(app).post(path).send({ industry: '零售' }).expect(400);
    expect(res.body.error).toBe('PARSE_FAILED');
  }
  expect(saveKB).not.toHaveBeenCalled();
});
