import { Router, type Request, type Response } from 'express';
import pool from '../db/connection';
import { requiredInternalAuth } from '../middleware/internal-auth';
import { simpleRateLimit, ipKeyFn } from '../middleware/simple-rate-limit';

export const adminOrgRouter = Router();

const grantLimit = simpleRateLimit({ windowMs: 60_000, max: 30, keyFn: ipKeyFn });

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * POST /grant —— 幂等补一条成员行（ON CONFLICT DO NOTHING）。
 * org_id 必须是 zenithjoy.tenants 里真实存在的 uuid，否则 400（不给不存在的企业塞人）。
 */
adminOrgRouter.post('/grant', grantLimit, requiredInternalAuth, async (req: Request, res: Response): Promise<void> => {
  const memberId = typeof req.body?.feishu_user_id === 'string' ? req.body.feishu_user_id.trim() : '';
  const orgId = typeof req.body?.org_id === 'string' ? req.body.org_id.trim() : '';
  const role = typeof req.body?.role === 'string' && req.body.role.trim() ? req.body.role.trim() : 'member';

  if (!memberId || !orgId || !UUID_RE.test(orgId) || !['member', 'admin', 'owner'].includes(role)) {
    res.status(400).json({
      success: false,
      data: null,
      error: { code: 'VALIDATION_FAILED', message: '缺少 feishu_user_id 或 org_id 非法' },
      timestamp: new Date().toISOString(),
    });
    return;
  }

  try {
    const t = await pool.query('SELECT 1 FROM zenithjoy.tenants WHERE id = $1::uuid', [orgId]);
    if (t.rows.length === 0) {
      res.status(400).json({
        success: false,
        data: null,
        error: { code: 'ORG_NOT_FOUND', message: '目标企业不存在' },
        timestamp: new Date().toISOString(),
      });
      return;
    }
    await pool.query(
      `INSERT INTO zenithjoy.tenant_members (tenant_id, feishu_user_id, role)
       VALUES ($1::uuid, $2, $3) ON CONFLICT DO NOTHING`,
      [orgId, memberId, role]
    );
    res.json({
      success: true,
      data: { feishu_user_id: memberId, org_id: orgId, role },
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    console.error('[admin-org] 供给失败:', (err as Error).message);
    res.status(503).json({
      success: false,
      data: null,
      error: { code: 'LEDGER_UNREACHABLE', message: '账本暂时不可达' },
      timestamp: new Date().toISOString(),
    });
  }
});
