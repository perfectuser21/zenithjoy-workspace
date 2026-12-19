/**
 * WS3a — 中台 burner 路由: agent-burner.ts (6 endpoints + 6 错码) (CI 实跑落点)
 *
 * Path: apps/api/tests/integration/p2-sprint-b1-ws3/ (4 deep) → ../../../src/app
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { Pool } from 'pg';
import express from 'express';
import agentBurnerRouter from '../../../src/routes/agent-burner';
import runtimePool from '../../../src/db/connection';
import { requireDisposableDatabases } from '../../pg-contracts/disposable-db';
const app = express();
app.use(express.json());
app.use('/api/agent/burner', agentBurnerRouter);

let pool: Pool;
let tenantId: string;
let agentId: string;
let staffCookie = '';

beforeAll(async () => {
  requireDisposableDatabases();
  pool = new Pool({
    host: process.env.DATABASE_HOST || 'localhost',
    port: parseInt(process.env.DATABASE_PORT || '5432'),
    database: process.env.DATABASE_NAME || 'cecelia',
    user: process.env.DATABASE_USER || 'postgres',
    password: process.env.DATABASE_PASSWORD,
  });

  const t = await pool.query(
    `INSERT INTO zenithjoy.tenants (name, license_key, plan) VALUES ($1, $2, 'free') RETURNING id`,
    [`smoke-b1-test-${Date.now()}`, `smoke-b1-key-${Date.now()}`]
  );
  tenantId = t.rows[0].id;

  await pool.query(
    `INSERT INTO zenithjoy.tenant_feishu_bindings (tenant_id, tenant_access_token, expires_at, app_token, table_id_lead_profile, table_id_target_videos, table_id_leads, bound_at)
     VALUES ($1, 'fake_t', NOW()+interval'1 hour', 'bascn_b1', 'tbl_p', 'tbl_v', 'tbl_l', NOW())`,
    [tenantId]
  );

  const a = await pool.query(
    `INSERT INTO zenithjoy.agents (tenant_id, agent_id, hostname, status) VALUES ($1, $2, 'rog-test', 'online') RETURNING id`,
    [tenantId, `mac-b1-${Date.now()}`]
  );
  agentId = a.rows[0].id;
  await pool.query(`INSERT INTO zenithjoy.tenant_members (tenant_id, feishu_user_id, role) VALUES ($1, $2, 'owner')`, [tenantId, `pg-burner-${tenantId}`]);
  const { issueStaffSession } = await import('../../../src/staff-session');
  const openId = `pg-burner-${tenantId}`;
  const sink = { append(name: string, value: string) {
    if (name === 'Set-Cookie') staffCookie = value.split(';', 1)[0];
  } };
  await issueStaffSession(sink as unknown as express.Response, { openId, name: openId, email: '' });
  expect(staffCookie).not.toBe('');
});

afterAll(async () => {
  await pool?.end();
  await runtimePool.end();
});

describe('Workstream 3a — agent-burner routes [BEHAVIOR]', () => {
  it('面板缺企业保持 400，仅提供企业头不得代替员工会话', async () => {
    const url = '/api/agent/burner/panel-active-tasks?line=line02';
    const missing = await request(app).get(url).expect(400);
    expect(missing.body.error).toBe('MISSING_TENANT');
    await request(app).get(url).set('X-Tenant-Id', tenantId).expect(401);
  });

  it('失效上报缺少认证时拒绝，保留机器端原错误码', async () => {
    const url = '/api/agent/burner/sessions/invalidate';
    const denied = await request(app).post(url).send({ agent_id: agentId }).expect(401);
    expect(denied.body.error.code).toBe('NO_TENANT_FOR_AGENT_CONTEXT');
  });

  it('retired qr-bind never creates a new task, even for previously valid or invalid inputs', async () => {
    const before = await pool.query(`SELECT count(*)::int AS n FROM zenithjoy.publish_tasks WHERE tenant_id=$1`, [tenantId]);
    for (const body of [
      { tenant_id: tenantId, agent_id: agentId, account_label: '装修小号1' },
      { tenant_id: tenantId, agent_id: agentId },
      { tenant_id: tenantId, agent_id: agentId, account_label: 'default' },
    ]) {
      const r = await request(app).post('/api/agent/burner/qr-bind').set('Cookie', staffCookie).send(body);
      expect(r.status).toBe(410);
      expect(r.body.error.code).toBe('LEGACY_ACQUISITION_RETIRED');
    }
    const after = await pool.query(`SELECT count(*)::int AS n FROM zenithjoy.publish_tasks WHERE tenant_id=$1`, [tenantId]);
    expect(after.rows[0].n).toBe(before.rows[0].n);
  });

  it('POST /api/agent/burner/qr-bind-result 写 agent_platform_sessions role=burner', async () => {
    // Seed an already-created legacy task: retirement must not discard in-flight receipts.
    const { rows: [task] } = await pool.query(
      `INSERT INTO zenithjoy.publish_tasks (agent_id, platform, status, task_type, payload, tenant_id, created_at, updated_at)
       VALUES ($1, 'qr_bind/douyin_burner', 'queued', 'qr_bind/douyin_burner', $2, $3, NOW(), NOW()) RETURNING id`,
      [agentId, JSON.stringify({ agent_id: agentId, account_label: '装修小号A', tenant_id: tenantId }), tenantId],
    );
    const taskId = task.id;

    const r = await request(app)
      .post('/api/agent/burner/qr-bind-result')
      .set('X-Smoke-Token', process.env.SMOKE_TOKEN || 'test-token')
      .send({
        task_id: taskId,
        agent_id: agentId,
        qr_login: 'success',
        cookie_local_path: '/tmp/burner/装修小号A.json',
        account_nickname: '小号A',
      });
    expect(r.status).toBe(200);

    const { rows } = await pool.query(
      `SELECT role, status FROM zenithjoy.agent_platform_sessions WHERE agent_id=$1 AND account_label=$2`,
      [agentId, `pending:${taskId}`]
    );
    expect(rows.length).toBe(1);
    expect(rows[0].role).toBe('burner');
    expect(rows[0].status).toBe('active');
    const scan = await request(app).post('/api/agent/burner/account-scan-result').send({ agent_id: agentId, request_id: `scan-${Date.now()}`, ok: true, account_ids: ['小号A'] });
    expect(scan.status, JSON.stringify(scan.body)).toBe(200);
    expect((await pool.query(`SELECT account_label FROM zenithjoy.agent_platform_sessions WHERE agent_id=$1`, [agentId])).rows).toEqual([{account_label:'小号A'}]);
  });

  it('GET /api/agent/burner/sessions 返 burner 列表', async () => {
    await request(app).get('/api/agent/burner/sessions').set('X-Feishu-User-Id', `pg-burner-${tenantId}`).expect(401);
    const r = await request(app).get('/api/agent/burner/sessions').set('Cookie', staffCookie);
    expect(r.status).toBe(200);
    expect(r.body.data.sessions).toHaveLength(1);
    expect(r.body.data.sessions[0].account_label).toBe('小号A');
    expect(r.body.data.sessions.every((s: any) => s.role === 'burner')).toBe(true);
  });

  it('retired crawl-comments never creates a new task, even for previously valid or invalid inputs', async () => {
    const before = await pool.query(`SELECT count(*)::int AS n FROM zenithjoy.publish_tasks WHERE tenant_id=$1`, [tenantId]);
    for (const body of [
      { tenant_id: tenantId, agent_id: agentId, account_label: '小号A', video_url: 'https://www.douyin.com/video/123' },
      { tenant_id: tenantId, agent_id: agentId, account_label: '小号A' },
      { tenant_id: tenantId, agent_id: agentId, account_label: '不存在小号_xyz', video_url: 'https://www.douyin.com/video/123' },
    ]) {
      const r = await request(app).post('/api/agent/burner/crawl-comments').set('Cookie', staffCookie).send(body);
      expect(r.status).toBe(410);
      expect(r.body.error.code).toBe('LEGACY_ACQUISITION_RETIRED');
    }
    const after = await pool.query(`SELECT count(*)::int AS n FROM zenithjoy.publish_tasks WHERE tenant_id=$1`, [tenantId]);
    expect(after.rows[0].n).toBe(before.rows[0].n);
  });

  it('POST /api/agent/burner/crawl-comments-result 触发 lead-writer + 更新 task', async () => {
    const { rows: [task] } = await pool.query(
      `INSERT INTO zenithjoy.publish_tasks (agent_id, platform, status, task_type, payload, tenant_id, created_at, updated_at)
       VALUES ($1, 'crawl_comments/douyin', 'queued', 'crawl_comments/douyin', $2, $3, NOW(), NOW()) RETURNING id`,
      [agentId, JSON.stringify({ agent_id: agentId, account_label: '小号A', video_url: 'https://www.douyin.com/video/7000000000000000001', tenant_id: tenantId }), tenantId],
    );
    const crawlTaskId = task.id;

    const r = await request(app)
      .post('/api/agent/burner/crawl-comments-result')
      .set('X-Smoke-Token', process.env.SMOKE_TOKEN || 'test-token')
      .send({
        task_id: crawlTaskId,
        agent_id: agentId,
        video_url: 'https://www.douyin.com/video/7000000000000000001',
        comments: Array.from({ length: 5 }, (_, i) => ({
          commenter_id: `@u_${i}`,
          text: `求联系 ${i}`,
          publish_time: '2026-05-10T10:00:00Z',
        })),
      });
    expect(r.status).toBe(200);

    const { rows } = await pool.query(
      `SELECT status, response FROM zenithjoy.publish_tasks WHERE id=$1`,
      [crawlTaskId]
    );
    expect(rows[0].status).toBe('done');
    expect(rows[0].response.comment_count).toBe(5);
    const leads = await pool.query(`SELECT nickname, comment_text, feishu_write_status FROM zenithjoy.acquisition_leads WHERE tenant_id=$1 ORDER BY nickname`, [tenantId]);
    expect(leads.rows).toEqual(Array.from({length:5}, (_, i) => ({nickname:`@u_${i}`, comment_text:`求联系 ${i}`, feishu_write_status:'local_only'})));
  });

  // ── sprint 08031620-android-scan-preconditions：failure detail 全链路透传（真 Postgres，禁 mock 边）──
  it('POST /api/agent/burner/account-scan-result ok=false 带 version_name/stage/foreground_package → agent_scan_failures.detail 真实持久化三新字段', async () => {
    const requestId = `req-diag-${Date.now()}`;
    const r = await request(app)
      .post('/api/agent/burner/account-scan-result')
      .send({
        agent_id: agentId,
        request_id: requestId,
        ok: false,
        account_ids: [],
        error_code: 'SCREEN_LOCKED',
        version_name: '2.1.20',
        stage: 'lock_check',
        foreground_package: 'com.android.systemui',
      });
    expect(r.status).toBe(200);

    const { rows } = await pool.query(
      `SELECT error_code, detail FROM zenithjoy.agent_scan_failures
        WHERE agent_id=$1 AND request_id=$2 AND created_at > NOW() - interval '5 minutes'`,
      [agentId, requestId]
    );
    expect(rows.length).toBe(1);
    expect(rows[0].error_code).toBe('SCREEN_LOCKED');
    expect(rows[0].detail.version_name).toBe('2.1.20');
    expect(rows[0].detail.stage).toBe('lock_check');
    expect(rows[0].detail.foreground_package).toBe('com.android.systemui');
  });

  it('POST /api/agent/burner/account-scan-result ok=false 不带三新字段时 detail 对应键为 null（向后兼容既有手机端）', async () => {
    const requestId = `req-diag-nil-${Date.now()}`;
    const r = await request(app)
      .post('/api/agent/burner/account-scan-result')
      .send({
        agent_id: agentId,
        request_id: requestId,
        ok: false,
        account_ids: [],
        error_code: 'OPEN_PANEL_FAILED',
      });
    expect(r.status).toBe(200);

    const { rows } = await pool.query(
      `SELECT detail FROM zenithjoy.agent_scan_failures
        WHERE agent_id=$1 AND request_id=$2 AND created_at > NOW() - interval '5 minutes'`,
      [agentId, requestId]
    );
    expect(rows.length).toBe(1);
    expect(rows[0].detail.version_name ?? null).toBeNull();
    expect(rows[0].detail.stage ?? null).toBeNull();
    expect(rows[0].detail.foreground_package ?? null).toBeNull();
  });
});
