/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import pool from '../db/connection';
import { sseService } from '../services/sse.service';
import { legacyAcquisitionRetired } from './legacy-acquisition-retired';
import { acquisitionRouter } from './acquisition';
import { acquisitionDispatchRouter } from './acquisition-dispatch';
import { buildAssignments, dispatchDue, scoreLeads } from '../services/acquisition-dispatch';

vi.mock('../db/connection', () => ({ default: { query: vi.fn(), connect: vi.fn() } }));
vi.mock('../middleware/tenant-context', () => ({
  tenantContext: (req: any, _res: any, next: any) => { req.tenantId = req.headers['x-test-tenant']; next(); },
  tenantContextOptional: (req: any, _res: any, next: any) => { req.tenantId = req.headers['x-test-tenant']; next(); },
}));
vi.mock('../services/acquisition-dispatch', () => ({
  buildAssignments: vi.fn(), dispatchDue: vi.fn(), scoreLeads: vi.fn(),
  getConfig: vi.fn(), mergeConfigPatch: vi.fn(), upsertConfig: vi.fn(), validateConfigPatch: vi.fn(),
  cookieHealth: vi.fn(), rescoreLead: vi.fn(),
}));

const app = express();
app.use(express.json());
app.use('/api/acquisition', acquisitionDispatchRouter, acquisitionRouter);
const retired = ['/collect/start', '/account-scan/trigger', '/build-assignments', '/dispatch/build', '/dispatch/run', '/warmup/run'];

describe('retired Kotlin acquisition entry points', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(pool.query).mockResolvedValue({ rows: [{ id: 'fixture-task' }] } as any);
    vi.mocked(scoreLeads).mockResolvedValue({ scored: 0 } as any);
    vi.mocked(buildAssignments).mockResolvedValue({ assigned: 0 } as any);
    vi.mocked(dispatchDue).mockResolvedValue({ dispatched: 0 } as any);
  });
  for (const path of retired.filter(path => path !== '/collect/start')) {
    it(`${path} ends at the retirement guard`, () => {
      const layers = [...acquisitionRouter.stack, ...acquisitionDispatchRouter.stack];
      const handlers = layers.find(layer => layer.route?.path === path)?.route?.stack;
      expect(handlers?.[handlers.length - 1].handle).toBe(legacyAcquisitionRetired);
    });
  }

  for (const { account_label, agent_id, remaining, status } of [
    { account_label: 'fixture', agent_id: undefined, remaining: null, status: 410 },
    { account_label: undefined, agent_id: 'agent-a', remaining: null, status: 410 },
    { account_label: 'fixture', agent_id: 'agent-a', remaining: 42, status: 409 },
  ]) {
    it(`the isolated start callback only checks cooldown and denies dispatch (${status}, ${account_label})`, async () => {
      // The public route always terminates earlier. Exercise the residual handler in isolation.
      const stack = acquisitionRouter.stack.find(layer => layer.route?.path === '/collect/start')?.route?.stack;
      if (!stack || stack.length < 2) throw new Error('Missing collect/start handlers');
      expect(stack[stack.length - 2].handle).toBe(legacyAcquisitionRetired);
      const isolated = express();
      isolated.use(express.json());
      isolated.post('/', (req, _res, next) => { req.tenantId = 'tenant-a'; next(); }, stack[stack.length - 1].handle);
      const emit = vi.spyOn(sseService, 'emit').mockImplementation(() => {});
      vi.stubEnv('DATABASE_URL', 'postgres://mock.invalid/test');
      try {
        if (agent_id) {
          vi.mocked(pool.query).mockResolvedValueOnce({ rows: [{ machine_id: 'machine-a' }] } as any)
            .mockResolvedValueOnce({ rows: remaining ? [{ remaining_seconds: remaining }] : [] } as any);
        }
        const result = await request(isolated).post('/').send({ account_label, agent_id, keywords: ['fixture'] });
        expect(result.status).toBe(status);
        expect(result.body.error.code).toBe(remaining ? 'DEVICE_CANCEL_COOLDOWN' : 'LEGACY_ACQUISITION_RETIRED');
        if (remaining) expect(result.body.error.remaining_seconds).toBe(remaining);
        expect(pool.query).toHaveBeenCalledTimes(agent_id ? 2 : 0);
        if (agent_id) {
          expect(pool.query).toHaveBeenNthCalledWith(1, expect.stringContaining('license_machines'), [agent_id, 'tenant-a']);
          expect(pool.query).toHaveBeenNthCalledWith(2, expect.stringContaining('cancelled_at'), ['tenant-a', 'machine-a']);
        }
        expect(pool.connect).not.toHaveBeenCalled();
        expect(emit).not.toHaveBeenCalled();
      } finally {
        emit.mockRestore();
        vi.unstubAllEnvs();
      }
    });
  }

  for (const path of retired) {
    it(`${path} retains tenant authentication and rejects new work without business side effects`, async () => {
      const unauth = await request(app).post(`/api/acquisition${path}`).send({ keywords: ['test'] });
      expect(unauth.status).toBe(401);
      const result = await request(app).post(`/api/acquisition${path}`).set('x-test-tenant', 'tenant-a').send({ keywords: ['test'] });
      expect(result.status).toBe(410);
      expect(result.body.success).toBe(false);
      expect(result.body.error.code).toBe('LEGACY_ACQUISITION_RETIRED');
      expect(vi.mocked(pool.query)).not.toHaveBeenCalled();
      expect(vi.mocked(pool.connect)).not.toHaveBeenCalled();
      expect(buildAssignments).not.toHaveBeenCalled();
      expect(dispatchDue).not.toHaveBeenCalled();
      expect(scoreLeads).not.toHaveBeenCalled();
    });
  }
  it('history reads remain available and tenant scoped', async () => {
    vi.mocked(pool.query).mockResolvedValueOnce({ rows: [] } as any);
    const response = await request(app).get('/api/acquisition/dispatch/plan').set('x-test-tenant', 'tenant-a');
    expect(response.status).toBe(200);
    expect(vi.mocked(pool.query)).toHaveBeenCalled();
    expect(vi.mocked(pool.query).mock.calls[0][1]).toContain('tenant-a');
  });
  it('in-flight cancellation and agent report are not intercepted by retirement guard', async () => {
    const cancel = await request(app).post('/api/acquisition/collect/cancel').set('x-test-tenant', 'tenant-a').send({});
    const report = await request(app).post('/api/acquisition/collect/report').send({});
    expect(cancel.status).not.toBe(410);
    expect(report.status).not.toBe(410);
  });
});
