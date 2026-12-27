import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import app from '../../app';
const query = vi.hoisted(() => vi.fn());

vi.mock('../../db/connection', () => ({ default: { query } }));
vi.mock('../../auth', () => ({ auth: { api: { getSession: vi.fn() } } }));

const email = 'staff@example.test';
beforeEach(() => {
  vi.stubEnv('STAFF_EMAILS', email);
  query.mockReset();
});
afterEach(() => { vi.unstubAllEnvs(); });

function existingDraft(status = 'running', elapsed = 0) {
  const id = randomUUID();
  const token = randomUUID();
  query.mockResolvedValueOnce({ rows: [{
    id, status, callback_token: token, updated_at: new Date(Date.now() - elapsed),
  }] });
  return {
    token,
    read: () => request(app).get('/api/staff/skill-drafts/' + id).set('X-User-Email', email),
    callback: (body: object) => request(app).post('/internal/skill-drafts/' + id + '/callback').send(body),
  };
}

describe('退役前已启动的 Skill 草稿', () => {
  it.each([
    ['done', { zip_path: '/tmp/archive.zip' }, { result_json: { zip_path: '/tmp/archive.zip' } }],
    ['needs_input', { question: '确认范围' }, { pending_question: '确认范围' }],
    ['error', { error_message: '出错' }, { result_json: { error_message: '出错' } }],
  ] as const)('保留 %s 回执且只接受一次', async (event, body, expected) => {
    const { token, callback, read } = existingDraft();
    await callback({ token, event, ...body }).expect(200);
    await callback({ token, event, ...body }).expect(400);
    const result = await read().expect(200);
    expect(result.body.data).toMatchObject({ status: event, ...expected });
  });

  it('无效事件和错误凭据不影响后续有效回执', async () => {
    const { token, callback, read } = existingDraft();
    await callback({ token, event: 'invalid' }).expect(400);
    await callback({ token: randomUUID(), event: 'done' }).expect(400);
    expect((await read()).body.data.status).toBe('running');
    await callback({ token, event: 'done' }).expect(200);
  });

  it('已完成的记录保持终态', async () => {
    const { token, callback, read } = existingDraft('done');
    await callback({ token, event: 'error' }).expect(400);
    expect((await read()).body.data.status).toBe('done');
  });

  it('超时的在途记录读取时标为失败', async () => {
    const { read } = existingDraft('running', 3 * 60 * 60 * 1000);
    const response = await read().expect(200);
    expect(response.body.data).toMatchObject({
      status: 'error', result_json: { error_message: expect.stringContaining('超时') },
    });
  });

  it('历史迁移包含回执所需字段', () => {
    const sql = readFileSync(new URL('../../../db/migrations/20260710_194200_skill_drafts_longrun.sql', import.meta.url), 'utf8');
    expect(sql).toMatch(/pending_question/);
    expect(sql).toMatch(/result_json/);
    expect(sql).toMatch(/callback_token/);
  });
});
