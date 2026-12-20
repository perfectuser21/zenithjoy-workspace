import type { Response } from 'express';
import { expect, it, vi } from 'vitest';
import { auth } from './auth';
import { issueStaffSession } from './staff-session';

vi.mock('./auth', async () => {
  const { betterAuth } = await import('better-auth');
  return {
    auth: betterAuth({
      baseURL: 'http://localhost:5200',
      secret: crypto.randomUUID() + crypto.randomUUID(),
    }),
  };
});

it('飞书新用户使用 OAuth 来源，已有用户复用身份并签发独立可读会话', async () => {
  const { internalAdapter } = await auth.$context;
  const create = vi.spyOn(internalAdapter, 'createUser');
  const subject = { openId: 'ou_synthetic', name: '示例员工', email: 'staff@example.invalid' };
  const cookies: string[] = [];
  const sink = { append(key: string, value: string) {
    expect(key).toBe('Set-Cookie');
    cookies.push(value);
  }} as unknown as Response;
  try {
    await issueStaffSession(sink, subject);
    expect(create).toHaveBeenCalledWith({
      id: subject.openId, name: subject.name, email: 'ou_synthetic@feishu-staff.local', emailVerified: true,
    }, { method: 'oauth', oauth: { providerId: 'feishu' } });
    await issueStaffSession(sink, { ...subject, name: '改名' });
    expect(create).toHaveBeenCalledTimes(1);
    expect(new Set(cookies).size).toBe(2);
    for (const cookie of cookies) {
      expect(cookie).toMatch(/; Path=\/; Max-Age=604800; HttpOnly; Secure; SameSite=Lax$/);
      const res = await auth.api.getSession({ headers: new Headers({ cookie: cookie.split(';')[0] }) });
      expect(res?.user).toMatchObject({ id: subject.openId, name: subject.name, email: 'ou_synthetic@feishu-staff.local' });
      expect(res?.session.userId).toBe(subject.openId);
    }
  } finally {
    create.mockRestore();
  }
});
