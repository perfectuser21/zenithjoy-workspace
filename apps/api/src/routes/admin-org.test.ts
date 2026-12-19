import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import express from 'express';
import request from 'supertest';

const { mockQuery } = vi.hoisted(() => ({ mockQuery: vi.fn() }));
vi.mock('../db/connection', () => ({ default: { query: mockQuery } }));
import { adminOrgRouter } from './admin-org';

const authenticate = () => request(buildApp()).post('/api/admin/org/grant').set('X-Internal-Token', 'grant-test');
const ORG = 'aaaaaaaa-0000-4000-8000-000000000001';

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/admin/org', adminOrgRouter);
  return app;
}

beforeEach(() => { mockQuery.mockReset(); vi.stubEnv('ZENITHJOY_INTERNAL_TOKEN', 'grant-test'); });
afterEach(() => vi.unstubAllEnvs());

describe('POST /api/admin/org/grant', () => {
  it('缺 feishu_user_id → 400 VALIDATION_FAILED', async () => {
    const r = await authenticate().send({ org_id: ORG });
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('org_id 非法 uuid → 400 VALIDATION_FAILED', async () => {
    const r = await authenticate()
      .send({ feishu_user_id: 'ou_x', org_id: 'not-a-uuid' });
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('目标企业不存在 → 400 ORG_NOT_FOUND', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] } as any); // SELECT 1 FROM tenants → 无
    const r = await authenticate()
      .send({ feishu_user_id: 'ou_x', org_id: ORG });
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('ORG_NOT_FOUND');
  });

  it('企业存在 → 200 幂等补行（ON CONFLICT DO NOTHING）', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ '1': 1 }] } as any); // tenants 存在
    mockQuery.mockResolvedValueOnce({ rows: [] } as any); // INSERT
    const r = await authenticate()
      .send({ feishu_user_id: 'ou_x', org_id: ORG });
    expect(r.status).toBe(200);
    expect(r.body.data.org_id).toBe(ORG);
    expect(r.body.data.feishu_user_id).toBe('ou_x');
    // 第二条 SQL 必须是 INSERT tenant_members
    const insertSql = String(mockQuery.mock.calls[1][0]);
    expect(insertSql).toContain('INSERT INTO zenithjoy.tenant_members');
  });
});

it('普通请求不得授予组织成员身份', async () => {
  await request(buildApp()).post('/api/admin/org/grant').send({org_id: ORG, feishu_user_id:'ou_x'}).expect(401);
  expect(mockQuery).not.toHaveBeenCalled();
});
