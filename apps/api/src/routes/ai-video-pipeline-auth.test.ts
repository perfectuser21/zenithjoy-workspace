import type { Request } from 'express';
import { expect, it, vi } from 'vitest';
import pool from '../db/connection';
import { pipelineStreamActive } from './ai-video-pipeline-auth';

vi.mock('../db/connection', () => ({ default: { query: vi.fn() } }));
vi.mock('../middleware/tenant-context', () => ({ tenantContext: vi.fn() }));
vi.mock('../middleware/active-org', () => ({
  resolveSessionContext: async () => ({ memberId: 'staff', activeOrg: 'B' }),
  queryMemberOrgIds: async () => ['A', 'B'],
  resolveActiveOrg: (_ids: string[], orgId: string) => ({ ok: true, orgId }),
}));

it('会话切到另一企业即停用旧订阅，原许可或伪造请求头都不能复活旧订阅', async () => {
  const query = vi.mocked(pool.query);
  const req = {
    headers: { cookie: 'session=fixture', authorization: 'Bearer example', 'x-tenant-id': 'A' },
    feishuUserId: 'staff', tenantId: 'A', pipelineLicenseId: 'own',
  } as unknown as Request;
  await expect(pipelineStreamActive(req)).resolves.toBe(false);
  expect(query).not.toHaveBeenCalled();
  req.tenantId = 'B';
  query.mockResolvedValueOnce({ rows: [{ id: 'different' }] } as never);
  await expect(pipelineStreamActive(req)).resolves.toBe(false);
  query.mockResolvedValueOnce({ rows: [{ id: 'own' }] } as never);
  await expect(pipelineStreamActive(req)).resolves.toBe(true);
  expect(query).toHaveBeenLastCalledWith(expect.stringContaining('tenant_id'), ['example', 'B']);
});
