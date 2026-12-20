/**
 * 机器管理路由测试 — Path 2 机器管理
 *
 * 契约：sprints/06260400-machine-management/contract.md
 *   GET    /api/agent/machines           列机器（tenant 隔离 + session_count）
 *   GET    /api/agent/machines/:id        机器详情 + 抖音号列表
 *   PUT    /api/agent/machines/:id        改 nickname / machine_role
 *
 * 租户解析走 tenantContextOptional：dashboard 用 session（cookie），服务端解析成员归属。
 * ⚠️ 回归守卫：之前后端读 req.query.tenant_id、前端 machines.api.ts 用 Bearer 头不传 tenant_id →
 *    dashboard 机器列表永远空（真机暴露，stub e2e 测不出）。本测试用 会话驱动已认证租户，
 *    断言「不传 query.tenant_id 也能按租户返回」+「无任何认证上下文 → 401」。
 * 覆盖：三端点 happy + tenant 隔离(跨租户 404) + 非法 role 400 + 无号 sessions:[] + 无认证 401
 */

import request from 'supertest';
import { vi, describe, it, expect, beforeEach } from 'vitest';
import app from '../../src/app';

vi.mock('../../src/auth', () => import('../helpers/works-session'));
const mockQuery = vi.hoisted(() => vi.fn());
vi.mock('../../src/db/connection', () => ({
  default: {
    query: (sql: string, params: unknown[]) => {
      if (sql.includes('FROM zenithjoy.tenant_members') && params[0] === 'member-a') {
        return Promise.resolve({ rows: [{ tenant_id: TENANT, role: 'member' }] });
      }
      return mockQuery(sql, params);
    },
    end: vi.fn(), connect: vi.fn(),
  },
}));

const TENANT = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const AGENT_UUID = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
// 会话 = 已认证上下文（tenantContextOptional 显式分支），模拟 dashboard 登录后解析出的租户
const AUTH = { Cookie: 'fixture-user=member-a' };

function machineRow(overrides = {}) {
  return {
    id: AGENT_UUID,
    agent_id: 'agent-text-1',
    hostname: 'DESKTOP-XXX',
    nickname: '主力机',
    machine_role: 'main',
    status: 'online',
    version: '1.0.70',
    last_seen: '2026-06-26T06:00:00.000Z',
    session_count: '2',
    ...overrides,
  };
}

function sessionRow(overrides = {}) {
  return {
    account_label: 'perfect-01',
    role: 'main',
    status: 'active',
    platform: 'douyin',
    account_nickname: '默易',
    bound_at: '2026-06-20T00:00:00.000Z',
    ...overrides,
  };
}

describe('GET /api/agent/machines', () => {
  beforeEach(() => vi.clearAllMocks());

  it('happy path：按已认证租户列机器（不传 query.tenant_id，走 X-Tenant-Id）', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [machineRow()] });

    const res = await request(app).get('/api/agent/machines').set(AUTH);
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(Array.isArray(res.body.data)).toBe(true);
    expect(res.body.data[0].id).toBe(AGENT_UUID);
    expect(res.body.data[0].hostname).toBe('DESKTOP-XXX');
    expect(res.body.data[0].nickname).toBe('主力机');
    expect(res.body.data[0].machine_role).toBe('main');
    expect(res.body.data[0].session_count).toBe(2);

    // SQL 必须按解析出的租户过滤
    const call = mockQuery.mock.calls[0];
    expect(call[1]).toContain(TENANT);
  });

  it('回归守卫：无 session 也无 X-Tenant-Id → 401，绝不全表扫', async () => {
    const res = await request(app).get('/api/agent/machines');
    expect(res.status).toBe(401);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('返回体含 os_type（区分安卓/Windows设备 — decision 8dbe91ee）', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [machineRow({ os_type: 'android' })] });

    const res = await request(app).get('/api/agent/machines').set(AUTH);
    expect(res.status).toBe(200);
    expect(res.body.data[0].os_type).toBe('android');

    const sql = mockQuery.mock.calls[0][0] as string;
    expect(sql).toMatch(/a\.os_type/);
  });
});

describe('GET /api/agent/machines/:id', () => {
  beforeEach(() => vi.clearAllMocks());

  it('happy path：机器详情 + 抖音号列表', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [machineRow()] })
      .mockResolvedValueOnce({ rows: [sessionRow()] });

    const res = await request(app).get(`/api/agent/machines/${AGENT_UUID}`).set(AUTH);
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.machine.id).toBe(AGENT_UUID);
    expect(res.body.data.machine.session_count).toBe(2);
    expect(res.body.data.sessions).toHaveLength(1);
    expect(res.body.data.sessions[0].account_label).toBe('perfect-01');
    expect(res.body.data.sessions[0].platform).toBe('douyin');
    expect(res.body.data.sessions[0].account_nickname).toBe('默易');
    // 详情查询必须带租户隔离
    expect(mockQuery.mock.calls[0][1]).toContain(TENANT);
  });

  it('机器存在但无号 → sessions: []', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [machineRow({ session_count: '0' })] })
      .mockResolvedValueOnce({ rows: [] });

    const res = await request(app).get(`/api/agent/machines/${AGENT_UUID}`).set(AUTH);
    expect(res.status).toBe(200);
    expect(res.body.data.sessions).toEqual([]);
    expect(res.body.data.machine.session_count).toBe(0);
  });

  it('tenant 隔离：跨租户机器 → 404', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] });

    const res = await request(app).get(`/api/agent/machines/${AGENT_UUID}`).set(AUTH);
    expect(res.status).toBe(404);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('MACHINE_NOT_FOUND');
  });

  it('详情返回体含 os_type（回归守卫 — 之前详情端点漏选此列，被列表合并覆盖成 null，导致设备类型徽标消失）', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [machineRow({ os_type: 'android' })] })
      .mockResolvedValueOnce({ rows: [sessionRow()] });

    const res = await request(app).get(`/api/agent/machines/${AGENT_UUID}`).set(AUTH);
    expect(res.status).toBe(200);
    expect(res.body.data.machine.os_type).toBe('android');

    const sql = mockQuery.mock.calls[0][0] as string;
    expect(sql).toMatch(/a\.os_type/);
  });
});

describe('PUT /api/agent/machines/:id', () => {
  beforeEach(() => vi.clearAllMocks());

  it('happy path：改 nickname + machine_role 成功', async () => {
    mockQuery.mockResolvedValueOnce({
      rows: [machineRow({ nickname: '备用机', machine_role: 'sub' })],
    });

    const res = await request(app)
      .put(`/api/agent/machines/${AGENT_UUID}`)
      .set(AUTH)
      .send({ nickname: '备用机', machine_role: 'sub' });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.nickname).toBe('备用机');
    expect(res.body.data.machine_role).toBe('sub');
    // UPDATE 必须带租户隔离参数
    expect(mockQuery.mock.calls[0][1]).toContain(TENANT);
  });

  it('PUT 返回体含 os_type（回归守卫 — RETURNING 漏选此列导致前端 list 合并时把徽标覆盖成 null）', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [machineRow({ os_type: 'android', nickname: '新名字' })] });

    const res = await request(app)
      .put(`/api/agent/machines/${AGENT_UUID}`)
      .set(AUTH)
      .send({ nickname: '新名字' });
    expect(res.status).toBe(200);
    expect(res.body.data.os_type).toBe('android');

    const sql = mockQuery.mock.calls[0][0] as string;
    expect(sql).toMatch(/os_type/);
  });

  it('非法 machine_role → 400', async () => {
    const res = await request(app)
      .put(`/api/agent/machines/${AGENT_UUID}`)
      .set(AUTH)
      .send({ machine_role: 'backup' });
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('INVALID_MACHINE_ROLE');
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('两字段都缺 → 400', async () => {
    const res = await request(app)
      .put(`/api/agent/machines/${AGENT_UUID}`)
      .set(AUTH)
      .send({});
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('NO_UPDATE_FIELDS');
  });

  it('tenant 隔离：跨租户机器 → 404', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] });

    const res = await request(app)
      .put(`/api/agent/machines/${AGENT_UUID}`)
      .set(AUTH)
      .send({ nickname: '改个名' });
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('MACHINE_NOT_FOUND');
  });
});

// ── [回归守卫] status 按 last_seen 实时计算（防幽灵行永远 online）──────────────────
//
// Bug 背景：幽灵行（id f388b5aa，hostname=null，ws1- 前缀）3 小时无心跳但 status 列仍为 'online'；
// /machines 直读 a.status 列 → 返回 online → 前端显示重复机器均在线。
// 修复：SELECT 里用 CASE WHEN a.last_seen > NOW() - INTERVAL '3 minutes' 实时计算 status，
//       不依赖 DB 中存储的 status 列（该列只反映最后一次心跳写入时的状态）。
//
// 测试设计：断言 SQL 字符串含 CASE WHEN / last_seen / INTERVAL（结构守卫，修复前必 FAIL）

describe('GET /api/agent/machines — status 按 last_seen 实时计算（防幽灵行永 online）', () => {
  beforeEach(() => vi.clearAllMocks());

  it(
    '回归守卫：SELECT SQL 必须包含 CASE WHEN last_seen INTERVAL，禁止直读 a.status 列',
    async () => {
      mockQuery.mockResolvedValueOnce({ rows: [machineRow()] });
      await request(app).get('/api/agent/machines').set(AUTH);

      const sql = mockQuery.mock.calls[0][0] as string;
      // 修复前：SELECT a.status ... → sql 不含 CASE WHEN → 断言 FAIL
      // 修复后：CASE WHEN a.last_seen > NOW() - INTERVAL '3 minutes' ... → 断言 PASS
      expect(sql.toUpperCase()).toContain('CASE WHEN');
      expect(sql.toLowerCase()).toContain('last_seen');
      expect(sql.toUpperCase()).toContain('INTERVAL');
      expect(sql.toUpperCase()).toContain("'ONLINE'");
      expect(sql.toUpperCase()).toContain("'OFFLINE'");
    },
  );

  it('last_seen 超 3 分钟 → 机器列表返回 status=offline', async () => {
    const fourMinsAgo = new Date(Date.now() - 4 * 60 * 1000).toISOString();
    // mock 模拟 DB CASE WHEN 计算结果（last_seen > 3min → offline）
    mockQuery.mockResolvedValueOnce({
      rows: [machineRow({ status: 'offline', last_seen: fourMinsAgo })],
    });

    const res = await request(app).get('/api/agent/machines').set(AUTH);
    expect(res.status).toBe(200);
    expect(res.body.data[0].status).toBe('offline');
  });

  it('last_seen 1 分钟前 → 机器列表返回 status=online', async () => {
    const oneMinsAgo = new Date(Date.now() - 1 * 60 * 1000).toISOString();
    mockQuery.mockResolvedValueOnce({
      rows: [machineRow({ status: 'online', last_seen: oneMinsAgo })],
    });

    const res = await request(app).get('/api/agent/machines').set(AUTH);
    expect(res.status).toBe(200);
    expect(res.body.data[0].status).toBe('online');
  });
});
