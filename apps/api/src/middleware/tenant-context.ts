import type { Request, Response, NextFunction } from 'express';
import pool from '../db/connection';
import {
  auditOrgEvent, organizationChanged, resolveActiveOrg, resolveSessionContext, setSessionActiveOrg,
} from './active-org';

declare module 'express-serve-static-core' {
  interface Request {
    feishuUserId?: string;
    tenantId?: string;
    tenantRole?: string;
  }
}

interface MemberRow {
  tenant_id: string;
  role: string;
}

/** 业务操作只使用会话和本次请求读到的成员关系。身份、租户及角色均不可由客户端指定。 */
export async function tenantContext(req: Request, res: Response, next: NextFunction): Promise<void> {
  const deny = (status: number, code: string, message: string) => {
    res.status(status).json({ success: false, data: null, error: { code, message }, timestamp: new Date().toISOString() });
  };
  const ctx = await resolveSessionContext(req);
  if (!ctx) return deny(401, 'UNAUTHORIZED', '请先登录');
  try {
    const { rows } = await pool.query<MemberRow>(
      'SELECT tenant_id, role FROM zenithjoy.tenant_members WHERE feishu_user_id = $1',
      [ctx.memberId]
    );
    const org = resolveActiveOrg(rows.map(row => row.tenant_id), ctx.activeOrg);
    if (!org.ok) {
      if (ctx.activeOrg !== null) {
        if (ctx.sessionToken) await setSessionActiveOrg(ctx.sessionToken, null, pool, ctx.activeOrg);
        await auditOrgEvent('resolve_deny', ctx.memberId, ctx.activeOrg, '成员归属已失效');
      }
      return deny(org.status, org.code, org.message);
    }
    if (organizationChanged(req, org.orgId)) return deny(409, 'ORG_CONTEXT_CHANGED', '当前企业已切换，请刷新');
    const membership = rows.find(row => row.tenant_id === org.orgId);
    if (!membership) return deny(403, 'NO_TENANT', '没有权限');
    req.feishuUserId = ctx.memberId;
    req.tenantId = membership.tenant_id;
    req.tenantRole = membership.role;
  } catch {
    return deny(503, 'TENANT_LOOKUP_FAILED', '成员信息暂不可用');
  }
  next();
}

// 旧入口与普通业务路由使用相同的组织认证。
export const tenantContextOptional = tenantContext;
