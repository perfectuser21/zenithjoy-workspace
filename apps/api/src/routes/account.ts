/**
 * /api/account — 已登录客户自查端点
 *
 * Walking Skeleton #1 license loop 修复：客户注册后 Dashboard 看不到自己的
 * free license_key（注册响应不返；admin/license/me 只走 X-Feishu-User-Id 通道）。
 * 本路由用 better-auth session 鉴权，返回 user + 当前 license（裁剪到 4 字段）。
 *
 * 端点：
 *   GET /api/account/me
 *     200 → { user: {id,email,name}, license: {license_key,tier,max_machines,expires_at} | null }
 *     401 → { error: { message: '未登录' } }
 *
 * 设计：
 *   - 鉴权用 better-auth getSession（cookie），与 dashboard 现有登录态一致
 *   - SQL 用 customer_id = user.id 反查 zenithjoy.licenses（auth-bridge 注册时把
 *     user.id 写到 customer_id 列）
 *   - 没找到 license → 返 license: null（注册流程未跑完时不报 404，避免 UI 误导）
 *   - 暴露字段裁剪：customer_id / status / id 等内部字段不外露
 */

import { Router, Request, Response } from 'express';
import { fromNodeHeaders } from 'better-auth/node';
import pool from '../db/connection';
import { auth } from '../auth';

export const accountRouter = Router();

interface LicenseRowSlice {
  license_key: string;
  tier: string;
  max_machines: number;
  expires_at: string;
}

accountRouter.get('/me', async (req: Request, res: Response) => {
  // 1. 解析 better-auth session
  let userId = '';
  let activeOrg: string | null = null;
  let email: string | null = null;
  let name: string | null = null;
  try {
    const session = await auth.api.getSession({
      headers: fromNodeHeaders(req.headers),
    });
    const user = session?.user;
    if (user && typeof user.id === 'string' && user.id.length > 0) {
      userId = user.id;
      if (typeof session?.session?.activeOrg === 'string') activeOrg = session.session.activeOrg;
      email = typeof user.email === 'string' ? user.email : null;
      name = typeof user.name === 'string' ? user.name : null;
    }
  } catch (err) {
    // session 解析失败按未登录处理（与 tenant-context 一致）
    const msg = err instanceof Error ? err.message : 'unknown';
    console.warn('[account/me] better-auth session 解析失败:', msg);
  }

  if (!userId) {
    return res.status(401).json({
      error: { message: '未登录' },
    });
  }

  // 许可证是机器凭证。仅交付本人持有且仍是所选企业成员的许可。
  // 单企业未显式选择时以唯一实时归属为准，多企业未选择则不交付。
  try {
    const { rows } = await pool.query<LicenseRowSlice>(
      `SELECT license_key, tier, max_machines, expires_at
         FROM zenithjoy.licenses
        WHERE customer_id = $1 AND tenant_id IN (
          SELECT min(tenant_id::text)::uuid
            FROM zenithjoy.tenant_members
           WHERE feishu_user_id = $1 AND ($2::text IS NULL OR tenant_id::text = $2)
           HAVING count(DISTINCT tenant_id) = 1
        )
        ORDER BY created_at DESC
        LIMIT 1`,
      [userId,activeOrg]
    );
    const license = rows[0] ?? null;

    return res.status(200).json({
      user: { id: userId, email, name },
      license: license
        ? {
            license_key: license.license_key,
            tier: license.tier,
            max_machines: license.max_machines,
            expires_at: license.expires_at,
          }
        : null,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'unknown';
    return res.status(500).json({
      error: { code: 'FETCH_FAILED', message: msg },
    });
  }
});

export default accountRouter;
