/** 机器必须属于会话已选企业。指定机器时只准查该机器，找不到不能落到其他机器。 */
import type { Request, Response, NextFunction } from 'express';
import pool from '../db/connection';

declare module 'express-serve-static-core' {
  interface Request {
    agentId?: string;
  }
}

interface AgentRow {
  id: string;
}

export async function agentContext(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  const bodyAgentId =
    req.body && typeof req.body.agent_id === 'string' && req.body.agent_id.length > 0
      ? req.body.agent_id
      : '';
  const tenantId = req.tenantId;
  if (!tenantId) {
    res.status(401).json({
      success: false,
      data: null,
      error: {
        code: 'NO_TENANT_FOR_AGENT_CONTEXT',
        message:
          'agentContext middleware 必须在 tenantContext 之后挂载（缺 req.tenantId）',
      },
      timestamp: new Date().toISOString(),
    });
    return;
  }

  // 3. 查 agents 表 — 优先取该 tenant 的 license.pinned_agent_id，
  //    但 pinned agent 须在最近 5 分钟内有心跳（防换机器后仍投旧机器 → 任务永远卡 queued）。
  //    超时或 pinned 为空时，退化为最近心跳的 online agent。
  try {
    const { rows } = await pool.query<AgentRow>(
      `SELECT a.id
         FROM zenithjoy.agents a
        WHERE a.tenant_id = $1 AND a.status = 'online' AND ($2::text IS NULL OR a.id::text = $2)
        ORDER BY
          CASE WHEN a.id = (
            SELECT l.pinned_agent_id FROM zenithjoy.licenses l
             WHERE l.tenant_id = $1 AND l.pinned_agent_id IS NOT NULL
             ORDER BY l.updated_at DESC NULLS LAST
             LIMIT 1
          ) AND a.last_heartbeat_at > NOW() - INTERVAL '5 minutes'
          THEN 0 ELSE 1 END ASC,
          a.last_heartbeat_at DESC NULLS LAST
        LIMIT 1`,
      [tenantId, bodyAgentId || null]
    );

    if (rows.length === 0) {
      res.status(401).json({
        success: false,
        data: null,
        error: {
          code: 'NO_AGENT_CONTEXT',
          message:
            '当前 tenant 无 active agent — 请先在客户机装 ZenithJoy Agent 并完成 register/heartbeat',
        },
        timestamp: new Date().toISOString(),
      });
      return;
    }

    req.agentId = rows[0].id;
    next();
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'unknown';
    res.status(500).json({
      success: false,
      data: null,
      error: { code: 'AGENT_LOOKUP_FAILED', message: msg },
      timestamp: new Date().toISOString(),
    });
  }
}
