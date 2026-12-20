/**
 * regression(2026-06-30): POST /api/agent/burner/sessions/invalidate
 * Agent 检测到 Douyin session 过期时调此端点，把 burner session 标记为 needs_rebind
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';

// mock DB pool
const mockQuery = vi.fn();
vi.mock('../db/connection', () => ({ default: { query: mockQuery } }));

vi.mock('../middleware/license-auth', () => ({
  licenseAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.license = { tenant_id: 'tenant-A', id: 'bound' } as express.Request['license'];
    next();
  },
}));

const { default: burnerRouter } = await import('./agent-burner');
const app = express();
app.use(express.json());
app.use('/api/agent/burner', burnerRouter);

describe('POST /api/agent/burner/sessions/invalidate', () => {
  beforeEach(() => {
    mockQuery.mockReset();
  });

  it('成功标记 active burner session 为 needs_rebind', async () => {
    mockQuery.mockResolvedValueOnce({rows:[{id:'agent-123'}]});
    mockQuery.mockResolvedValueOnce({ rows: [{ account_label: 'medical-burner' }] });

    const res = await request(app)
      .post('/api/agent/burner/sessions/invalidate')
      .set('X-License-Key','fixture').set('x-agent-id', 'agent-123')
      .send({ reason: 'DOUYIN_SESSION_EXPIRED' });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.invalidated).toBe(1);
    expect(res.body.data.reason).toBe('DOUYIN_SESSION_EXPIRED');

    // 验证 SQL 正确 UPDATE 了 status
    expect(mockQuery).toHaveBeenCalledWith(
      expect.stringContaining("status = 'needs_rebind'"),
      ['agent-123','tenant-A'],
    );
  });

  it('缺 agent 上下文时返回 401', async () => {
    const res = await request(app)
      .post('/api/agent/burner/sessions/invalidate')
      .set('X-License-Key','fixture').send({ reason: 'DOUYIN_SESSION_EXPIRED' });

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('NO_AGENT');
  });
});
it('其他企业机器不更新任何会话', async () => {
  mockQuery.mockReset().mockResolvedValueOnce({rows:[]});
  await request(app).post('/api/agent/burner/sessions/invalidate').set('X-License-Key','fixture')
    .set('x-agent-id','other').send({}).expect(403);
  expect(mockQuery).toHaveBeenCalledOnce();
  expect(mockQuery.mock.calls[0][1]).toEqual(['other','tenant-A','bound']);
});
