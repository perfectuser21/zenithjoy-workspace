import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { wechatRouter } from '../wechat';

const api = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('../../db/connection', () => ({ default: { query: api.query } }));
vi.mock('../../services/wechat/cs-outbound', () => ({}));
vi.mock('../../services/wechat/cs-work-stats', () => ({}));
vi.mock('../../services/wechat/cs-daily-report', () => ({}));
vi.mock('../../services/wechat-draft', () => ({}));
vi.mock('../../services/wechat-heartbeat', () => ({}));
vi.mock('../../services/agent-tenant-resolver', () => ({}));
vi.mock('../../services/wechat/crm-analysis', () => ({}));
vi.mock('../../services/wechat/contact-memory', () => ({}));
vi.mock('../../services/wechat/cs-identity-resolve', () => ({}));
vi.mock('../../services/wechat/cs-account-config-store', () => ({}));
vi.mock('../../middleware/cs-config-guard', () => ({}));

const app = express().use(express.json()).use(wechatRouter);
const tenant = 'tenant-a';
const dispatch = '/moment-drafts/next-dispatch';
const complete = '/moment-drafts/task-7/complete';
type Route = [method: 'get' | 'post', path: string, error: string, body?: Record<string, unknown>];
const routes: Route[] = [
  ['get', '/marketing-profile', 'MARKETING_PROFILE_QUERY_FAILED'],
  ['post', '/marketing-profile', 'MARKETING_PROFILE_UPSERT_FAILED', { customer: 'c' }],
  ['get', '/moment-drafts', 'MOMENT_DRAFTS_QUERY_FAILED'],
  ['post', '/moment-drafts/task-7/approve', 'APPROVE_FAILED'],
  ['post', '/moment-drafts/task-7/reject', 'REJECT_FAILED'],
  ['post', dispatch, 'NEXT_DISPATCH_FAILED', { claimed_by: 'worker' }],
  ['post', complete, 'COMPLETE_FAILED', { result: 'sent' }],
];

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

describe('微信画像和朋友圈的租户边界', () => {
  it.each(routes)('%s %s 无租户时不得碰数据库', async (method, path, _error, body) => {
    const r = await request(app)[method](path).send(body);
    expect(r.status).toBe(400);
    expect(r.body.error).toBe('NO_TENANT_CONTEXT');
    expect(api.query).not.toHaveBeenCalled();
  });

  it.each(routes)('%s %s 数据库异常不冒充成功或空数据', async (method, path, error, body) => {
    for (const failure of [new Error('timeout'), 'disconnected']) {
      api.query.mockRejectedValueOnce(failure);
      const r = await request(app)[method](path).set('X-Tenant-Id', tenant).send(body);
      expect(r.status).toBe(500);
      expect(r.body).toMatchObject({ error });
      expect(api.query.mock.lastCall?.[1]).toContain(tenant);
    }
  });

  it.each(['approve', 'reject', 'complete'])('%s 不泄漏其他租户的任务是否存在', async action => {
    api.query.mockResolvedValueOnce({ rows: [] });
    const r = await request(app).post('/moment-drafts/task-7/' + action)
      .set('X-Tenant-Id', tenant).send({ tenant_id: 'tenant-b', result: 'sent' });
    expect(r.status).toBe(404);
    expect(r.body.error).toBe('TASK_NOT_FOUND');
    const [sql, values] = api.query.mock.calls[0];
    expect(sql).toMatch(/WHERE task_id = \$1 AND tenant_id = \$2/);
    expect(values.slice(0, 2)).toEqual(['task-7', tenant]);
  });

  it.each([
    ['/marketing-profile', {}, 'MISSING_CUSTOMER'],
    [dispatch, {}, 'MISSING_CLAIMED_BY'],
    [dispatch, { claimed_by: ' ' }, 'MISSING_CLAIMED_BY'],
    [complete, {}, 'INVALID_RESULT'],
    [complete, { result: 'pending' }, 'INVALID_RESULT'],
  ] as const)('拒绝 %s 无效参数 %j', async (path, body, error) => {
    const r = await request(app).post(path).set('X-Tenant-Id', tenant).send(body);
    expect(r.status).toBe(400);
    expect(r.body.error).toBe(error);
    expect(api.query).not.toHaveBeenCalled();
  });

  it('仅在本租户获批的朋友圈中抢占一条，空队列不派单', async () => {
    api.query.mockResolvedValueOnce({ rows: [] });
    const r = await request(app).post(dispatch).send({ tenant_id: tenant, claimed_by: ' runner ' });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ task: null, message: 'NO_PENDING' });
    const [sql, values] = api.query.mock.calls[0];
    expect(values).toEqual([tenant, 'runner']);
    expect(sql).toContain("tenant_id = $1 AND type = 'moment' AND approval_status = 'approved'");
    expect(sql).toContain('FOR UPDATE SKIP LOCKED');
  });

  it('失败回执保留元数据和原任务归属', async () => {
    const task = { task_id: 'task-7', status: 'failed' };
    api.query.mockResolvedValueOnce({ rows: [task] });
    const meta = { reason: 'unavailable' };
    const r = await request(app).post(complete).send({ tenant_id: tenant, result: 'failed', dispatch_meta: meta });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ task });
    expect(api.query.mock.calls[0][1]).toEqual(['task-7', tenant, 'failed', JSON.stringify(meta)]);
  });
});
