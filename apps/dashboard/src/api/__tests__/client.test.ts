/**
 * Sprint B · WS3 — apiClient 自动注入 X-Feishu-User-Id
 *
 * 验证从 cookie 取 user 然后通过 getFeishuUserIdFromStorage 返回。
 * 用 cookie（vitest jsdom localStorage 在 setup 阶段不稳定）。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { apiClient, getFeishuUserIdFromStorage } from '../client';

function setUserCookie(user: object | string) {
  const value = typeof user === 'string' ? user : JSON.stringify(user);
  document.cookie = `user=${encodeURIComponent(value)}; path=/`;
}

function clearCookie() {
  document.cookie = 'user=; path=/; max-age=0';
}

beforeEach(() => {
  clearCookie();
});

describe('client.getFeishuUserIdFromStorage', () => {
  it('cookie user.feishu_user_id 优先返回', () => {
    setUserCookie({ id: 'ou_alice', feishu_user_id: 'ou_alice_feishu' });
    expect(getFeishuUserIdFromStorage()).toBe('ou_alice_feishu');
  });

  it('cookie user.id fallback', () => {
    setUserCookie({ id: 'ou_alice' });
    expect(getFeishuUserIdFromStorage()).toBe('ou_alice');
  });

  it('cookie 无 user 返回空串', () => {
    expect(getFeishuUserIdFromStorage()).toBe('');
  });

  it('cookie user 无效 JSON 返回空串', () => {
    setUserCookie('{invalid json');
    expect(getFeishuUserIdFromStorage()).toBe('');
  });
});

it('创作和发布请求固定页面初次加载时的企业，不接受伪造身份和切换后的新企业', async () => {
  setUserCookie({id:'legacy-admin'});
  const fetchOrg = vi.fn().mockResolvedValue({
    ok:true, json:async ()=>({data:{active_org_id:'org-A'}})
  });
  vi.stubGlobal('fetch',fetchOrg);
  try {
    const config = { adapter: async (input: any) => ({
      data:input, status:200, statusText:'OK', headers:{}, config:input,
    }) };
    const first = await apiClient.get('/works',config);
    const second = await apiClient.post('/works/one/publish',{},config);
    expect(fetchOrg).toHaveBeenCalledTimes(1);
    for (const request of [first.data,second.data]) {
      expect(request.withCredentials).toBe(true);
      expect(request.headers['If-Org-Match']).toBe('org-A');
      expect(request.headers['X-Feishu-User-Id']).toBeUndefined();
      expect(request.headers.Authorization).toBeUndefined();
    }
  } finally {
    vi.unstubAllGlobals();
  }
});

it('跨端口读取本人凭据和字段管理使用会话，不发送旧身份', async () => {
  setUserCookie({ id: 'legacy-admin' });
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
    ok: true, json: async () => ({ data: { active_org_id: 'org-A' } }),
  }));
  try {
    for (const path of ['/account/me', '/fields', '/fields/1']) {
      const { data } = await apiClient.get(path, {
        adapter: async input => ({ data: input, status: 200, statusText: 'OK', headers: {}, config: input }),
      });
      expect(data.withCredentials).toBe(true);
      expect(data.headers['X-Feishu-User-Id']).toBeUndefined();
      expect(data.headers.Authorization).toBeUndefined();
      if (path.startsWith('/fields')) expect(data.headers['If-Org-Match']).toBe('org-A');
    }
  } finally {
    vi.unstubAllGlobals();
  }
});
