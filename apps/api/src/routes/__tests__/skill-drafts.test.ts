import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import app from '../../app';
const query = vi.hoisted(() => vi.fn());

const spawn = vi.hoisted(() => vi.fn());
vi.mock('child_process', () => ({ spawn }));
vi.mock('../../db/connection', () => ({ default: { query } }));
vi.mock('../../auth', () => ({ auth: { api: { getSession: vi.fn() } } }));

const root = '/api/staff/skill-drafts';
const email = 'staff@example.test';

beforeEach(() => {
  vi.stubEnv('STAFF_EMAILS', email);
  vi.clearAllMocks();
});
afterEach(() => { vi.unstubAllEnvs(); });

describe('员工 Skill 草稿入口退役', () => {
  it.each(['', '/old/chat', '/old/generate', '/old/answer'])('POST %s 受员工验证保护并停止生成', async suffix => {
    const path = root + suffix;
    await request(app).post(path).send({}).expect(403);
    const response = await request(app).post(path).set('X-User-Email', email)
      .send({ message: '生成吧', answer: '继续' }).expect(410);
    expect(response.body).toMatchObject({
      success: false,
      error: { code: 'SKILL_DRAFT_RETIRED', message: expect.stringMatching(/P-Stack.*\/dev/) },
    });
    expect(query).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
  });

  it('只有员工能读取已有对话和归档结果', async () => {
    const path = root + '/archived';
    await request(app).get(path).expect(403);
    expect(query).not.toHaveBeenCalled();
    const row = {
      id: 'archived', status: 'done', messages_json: [{ role: 'user', content: '历史记录' }],
      result_json: { zip_path: '/tmp/example.zip' }, pending_question: null,
    };
    query.mockResolvedValueOnce({ rows: [row] });
    const response = await request(app).get(path).set('X-User-Email', email).expect(200);
    expect(response.body.data).toMatchObject(row);
  });
});
