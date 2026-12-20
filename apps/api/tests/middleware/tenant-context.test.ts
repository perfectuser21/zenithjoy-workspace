import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { tenantContext } from '../../src/middleware/tenant-context';
import pool from '../../src/db/connection';
import { auth } from '../../src/auth';

vi.mock('../../src/db/connection', () => ({
  default: { query: vi.fn(), end: vi.fn() },
}));

vi.mock('../../src/auth', () => ({
  auth: {
    api: {
      getSession: vi.fn(),
    },
  },
}));

const mockQuery = pool.query as ReturnType<typeof vi.fn>;
const mockGetSession = auth.api.getSession as unknown as ReturnType<typeof vi.fn>;

function makeReq(headers: Record<string, string> = {}): any {
  return { headers };
}

function makeRes(): any {
  const res: any = {};
  res.status = vi.fn(() => res);
  res.json = vi.fn(() => res);
  return res;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('middleware/tenant-context (PR-2)', () => {
  it('导出 tenantContext 函数', () => {
    expect(typeof tenantContext).toBe('function');
  });

  it('既无 better-auth session 也无 X-Feishu-User-Id 头 → 401', async () => {
    mockGetSession.mockResolvedValueOnce(null);
    const req = makeReq();
    const res = makeRes();
    const next = vi.fn();
    await tenantContext(req, res, next);
    expect(res.status).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
  });

  it('better-auth session 命中 → 用 user.id 反查 tenant_members → next', async () => {
    mockGetSession.mockResolvedValueOnce({
      user: { id: 'auth-user-uuid-1' },
      session: { id: 'sess-1' },
    });
    mockQuery.mockResolvedValueOnce({
      rows: [{ tenant_id: 'tenant-uuid-A', role: 'owner' }],
    });
    const req: any = makeReq({ cookie: 'better-auth.session_token=xxx' });
    const res = makeRes();
    const next = vi.fn();
    await tenantContext(req, res, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(req.tenantId).toBe('tenant-uuid-A');
    expect(req.feishuUserId).toBe('auth-user-uuid-1');
    expect(req.tenantRole).toBe('owner');
    expect(mockQuery).toHaveBeenCalled();
    const sqlArg = mockQuery.mock.calls[0][1];
    expect(sqlArg).toEqual(['auth-user-uuid-1']);
  });

  it('better-auth session 用户未关联 tenant → 403 NO_TENANT', async () => {
    mockGetSession.mockResolvedValueOnce({
      user: { id: 'auth-user-orphan' },
      session: { id: 'sess-2' },
    });
    mockQuery.mockResolvedValueOnce({ rows: [] });
    const req = makeReq({ cookie: 'better-auth.session_token=xxx' });
    const res = makeRes();
    const next = vi.fn();
    await tenantContext(req, res, next);
    expect(res.status).toHaveBeenCalledWith(403);
    const jsonCall = res.json.mock.calls[0]?.[0];
    expect(jsonCall?.error?.code).toBe('NO_TENANT');
  });

  it('better-auth session 优先于 X-Feishu-User-Id（同时存在）', async () => {
    mockGetSession.mockResolvedValueOnce({
      user: { id: 'auth-user-uuid-2' },
      session: { id: 'sess-3' },
    });
    mockQuery.mockResolvedValueOnce({
      rows: [{ tenant_id: 'tenant-from-session', role: 'owner' }],
    });
    const req: any = makeReq({
      cookie: 'better-auth.session_token=yyy',
      'x-feishu-user-id': 'ou_should_be_ignored',
    });
    const res = makeRes();
    const next = vi.fn();
    await tenantContext(req, res, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(req.feishuUserId).toBe('auth-user-uuid-2');
    expect(req.tenantId).toBe('tenant-from-session');
    const sqlArg = mockQuery.mock.calls[0][1];
    expect(sqlArg).toEqual(['auth-user-uuid-2']);
  });

  it.each(['ou_member', 'ou_admin'])('仅凭旧身份信息不能以 %s 操作租户', async id => {
    vi.stubEnv('ADMIN_FEISHU_OPENIDS','ou_admin');
    mockGetSession.mockResolvedValueOnce(null);
    const res = makeRes(), next = vi.fn();
    await tenantContext(makeReq({'x-feishu-user-id':id, 'x-bypass-tenant':'true'}),res,next);
    expect(res.status).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('角色必须来自当前会话选择的企业，不能继承其他企业管理员权限', async () => {
    mockGetSession.mockResolvedValueOnce({user:{id:'staff'},session:{activeOrg:'B'}});
    mockQuery.mockResolvedValueOnce({rows:[{tenant_id:'A',role:'owner'},{tenant_id:'B',role:'member'}]});
    const req = makeReq({'x-tenant-id':'A'}), next = vi.fn();
    await tenantContext(req,makeRes(),next);
    expect(next).toHaveBeenCalledOnce();
    expect(req).toMatchObject({tenantId:'B', tenantRole:'member', feishuUserId:'staff'});
  });

  it('已取消的会话选择不能自动使用另一企业', async () => {
    mockGetSession.mockResolvedValueOnce({user:{id:'staff'},session:{activeOrg:'A'}});
    mockQuery.mockResolvedValueOnce({rows:[{tenant_id:'B',role:'member'}]}).mockResolvedValueOnce({rows:[]});
    const res = makeRes(), next = vi.fn();
    await tenantContext(makeReq(),res,next);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();
  });
});
