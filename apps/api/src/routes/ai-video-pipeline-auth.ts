import type { Request, Response, NextFunction } from 'express';
import pool from '../db/connection';
import { tenantContext } from '../middleware/tenant-context';
import { queryMemberOrgIds, resolveActiveOrg, resolveSessionContext } from '../middleware/active-org';

declare module 'express-serve-static-core' {
  interface Request {
    pipelineLicenseId: string;
  }
}

// A bearer selects exactly one license. If a browser session is also present,
// it must independently resolve to the same tenant. Never use a request hint.
async function lookup(key: string | null, tenant: string | null) {
  if (!key && !tenant) return null;
  const { rows } = await pool.query<{ id: string; tenant_id: string }>(
    `SELECT id, tenant_id FROM zenithjoy.licenses
       WHERE status='active' AND expires_at > now() AND tenant_id IS NOT NULL
         AND ($1::text IS NULL OR license_key = $1)
         AND ($2::uuid IS NULL OR tenant_id = $2)
       LIMIT 2`, [key, tenant]
  );
  return rows.length === 1 ? rows[0] : null;
}

export function pipelineAuth(req: Request, res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  const key = header?.match(/^Bearer (\S+)$/i)?.[1] ?? null;
  if (header !== undefined && !key) return res.status(401).json({ error: 'invalid license' });
  const bind = async (tenant: string | null) => {
    try {
      const license = await lookup(key, tenant);
      if (!license) return res.status(tenant ? 403 : 401).json({ error: 'invalid license' });
      req.pipelineLicenseId = license.id;
      req.tenantId = license.tenant_id;
      next();
    } catch (err) { next(err); }
  };
  if (key && !req.headers.cookie) return void bind(null);
  return tenantContext(req, res, () => {
    if (!req.tenantId) return res.status(403).json({ error: 'tenant required' });
    void bind(req.tenantId);
  });
}

// Long-lived subscriptions outlast the initial HTTP guard. Check each event
// against the original session, current membership and current license.
export async function pipelineStreamActive(req: Request): Promise<boolean> {
  if (!req.tenantId) return false;
  if (req.headers.cookie) {
    const ctx = await resolveSessionContext(req);
    if (!ctx || ctx.memberId !== req.feishuUserId) return false;
    const org = resolveActiveOrg(await queryMemberOrgIds(ctx.memberId), ctx.activeOrg);
    if (!org.ok || org.orgId !== req.tenantId) return false;
  }
  const key = req.headers.authorization?.slice(7) ?? null;
  const license = await lookup(key, req.tenantId);
  return license?.id === req.pipelineLicenseId;
}
