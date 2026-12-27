import { Router, type RequestHandler } from 'express';
import { staffGuard } from '../middleware/staff';
import { transition, type SkillDraftStatus } from '../services/skillDraftStateMachine';
import pool from '../db/connection';

interface SkillDraft {
  id: string;
  status: SkillDraftStatus;
  session_id: string | null;
  messages_json: Array<{ role: 'user' | 'assistant'; content: string }>;
  job_id: string | null;
  callback_token: string | null;
  pending_question: string | null;
  result_json: Record<string, unknown> | null;
  created_at: string;
  updated_at: string;
}

const drafts = new Map<string, SkillDraft>();

async function updateDraftRow(draft: SkillDraft): Promise<void> {
  try {
    await pool.query(
      `UPDATE zenithjoy.skill_drafts
       SET session_id = $2, messages_json = $3::jsonb, status = $4, job_id = $5,
           callback_token = $6, pending_question = $7, result_json = $8::jsonb, updated_at = $9
       WHERE id = $1`,
      [
        draft.id,
        draft.session_id,
        JSON.stringify(draft.messages_json),
        draft.status,
        draft.job_id,
        draft.callback_token,
        draft.pending_question,
        draft.result_json ? JSON.stringify(draft.result_json) : null,
        draft.updated_at,
      ]
    );
  } catch (err) {
    console.error('[skill-drafts] DB update 失败（进程内缓存仍可用）:', err);
  }
}

interface SkillDraftRow {
  id: string;
  session_id: string | null;
  messages_json: SkillDraft['messages_json'];
  status: SkillDraftStatus;
  job_id: string | null;
  callback_token: string | null;
  pending_question: string | null;
  result_json: Record<string, unknown> | null;
  created_at: string | Date;
  updated_at: string | Date;
}

async function fetchDraftRow(id: string): Promise<SkillDraft | null> {
  try {
    const result = await pool.query<SkillDraftRow>(
      `SELECT id, session_id, messages_json, status, job_id,
              callback_token, pending_question, result_json,
              created_at, updated_at
       FROM zenithjoy.skill_drafts WHERE id = $1`,
      [id]
    );
    const row = result?.rows?.[0];
    if (!row) return null;
    return {
      id: row.id,
      status: row.status,
      session_id: row.session_id,
      messages_json: row.messages_json ?? [],
      job_id: row.job_id,
      callback_token: row.callback_token,
      pending_question: row.pending_question,
      result_json: row.result_json,
      created_at:
        row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
      updated_at:
        row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at),
    };
  } catch (err) {
    console.error('[skill-drafts] DB 读取失败（回退进程内缓存）:', err);
    return null;
  }
}

// ─── 软超时检测（2 小时）────────────────────────────────────────────────────────

const SOFT_TIMEOUT_MS = 2 * 60 * 60 * 1000; // 2 小时

function isTimedOut(draft: SkillDraft): boolean {
  if (draft.status !== 'running') return false;
  const updatedAt = new Date(draft.updated_at).getTime();
  return Date.now() - updatedAt > SOFT_TIMEOUT_MS;
}

const router = Router();
router.use(staffGuard);

const retired: RequestHandler = (_req, res) => {
  res.status(410).json({
    success: false,
    data: null,
    error: { code: 'SKILL_DRAFT_RETIRED', message: '此入口已停用。请通过团队 P-Stack 的 /dev 创建或修改 Skill。' },
    timestamp: new Date().toISOString(),
  });
};

router.post('/', retired);
router.post('/:id/chat', retired);
router.post('/:id/generate', retired);
router.post('/:id/answer', retired);

router.get('/:id', async (req, res): Promise<void> => {
  let draft = drafts.get(req.params.id);
  if (!draft) {
    const dbDraft = await fetchDraftRow(req.params.id);
    if (dbDraft) {
      draft = dbDraft;
      drafts.set(draft.id, draft);
    }
  }

  if (!draft) {
    res.status(200).json({
      success: true,
      data: {
        id: req.params.id,
        status: 'chatting',
        messages_json: [],
        pending_question: null,
        result_json: null,
      },
      timestamp: new Date().toISOString(),
    });
    return;
  }

  // 软超时检测（延迟检测，不主动扫描）
  if (isTimedOut(draft)) {
    draft.status = 'error';
    draft.result_json = { error_message: '生成超时（超过2小时未完成），请通过团队 P-Stack 的 /dev 处理' };
    draft.updated_at = new Date().toISOString();
    void updateDraftRow(draft);
  }

  res.status(200).json({
    success: true,
    data: {
      id: draft.id,
      status: draft.status,
      messages_json: draft.messages_json,
      job_id: draft.job_id,
      callback_token: draft.callback_token,
      pending_question: draft.pending_question,
      result_json: draft.result_json,
    },
    timestamp: new Date().toISOString(),
  });
});

export { router as skillDraftsRouter };

// ─── Internal Router（无 staffGuard，供子进程回调）──────────────────────────

export const skillDraftsInternalRouter = Router();

// POST /internal/skill-drafts/:id/callback — 子进程完成后通知终态
skillDraftsInternalRouter.post('/:id/callback', async (req, res): Promise<void> => {
  const { token, event, zip_path, question, error_message } = req.body as {
    token?: string;
    event?: string;
    zip_path?: string;
    question?: string;
    error_message?: string;
  };

  let draft = drafts.get(req.params.id);
  if (!draft) {
    const dbDraft = await fetchDraftRow(req.params.id);
    if (dbDraft) {
      draft = dbDraft;
      drafts.set(draft.id, draft);
    }
  }

  if (!draft) {
    res.status(404).json({
      success: false,
      error: { code: 'NOT_FOUND', message: '草稿不存在' },
      timestamp: new Date().toISOString(),
    });
    return;
  }

  // token 不匹配（包括：draft 无 token、token 已消费、token 值不同）
  if (!token || !draft.callback_token || draft.callback_token !== token) {
    res.status(400).json({
      success: false,
      error: { code: 'INVALID_TOKEN', message: 'callback_token 不匹配或已过期' },
      timestamp: new Date().toISOString(),
    });
    return;
  }

  // done 终态封闭：任何 callback 均拒绝（I-5）
  if (draft.status === 'done') {
    res.status(400).json({
      success: false,
      error: { code: 'TERMINAL_STATE', message: '草稿已处于终态，无法更新' },
      timestamp: new Date().toISOString(),
    });
    return;
  }

  // Validate before consuming the capability: malformed callbacks must not
  // invalidate the real worker's later completion token.
  if (!['done', 'needs_input', 'error'].includes(event ?? '')) {
    res.status(400).json({ success: false, error: { code: 'INVALID_EVENT', message: '未知 callback event' }, timestamp: new Date().toISOString() });
    return;
  }

  // token 单次绑定：消费后清空（I-9）
  draft.callback_token = null;

  switch (event) {
    case 'done':
      draft.status = transition(draft.status, 'DONE');
      draft.result_json = { zip_path: zip_path ?? '' };
      break;
    case 'needs_input':
      draft.status = transition(draft.status, 'NEEDS_INPUT');
      draft.pending_question = question ?? null;
      break;
    case 'error':
      draft.status = transition(draft.status, 'ERROR');
      draft.result_json = { error_message: error_message ?? '生成失败' };
      break;
    default:
      res.status(400).json({
        success: false,
        error: { code: 'INVALID_EVENT', message: `未知 event: ${String(event)}` },
        timestamp: new Date().toISOString(),
      });
      return;
  }

  draft.updated_at = new Date().toISOString();
  void updateDraftRow(draft);

  res.status(200).json({
    success: true,
    data: { status: draft.status },
    timestamp: new Date().toISOString(),
  });
});
