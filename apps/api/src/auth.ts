/**
 * Better-auth 配置 — 邮箱+密码登录 + 邮件验证 + 忘记密码
 *
 * 主理人 2026-04-28 决策：
 *  - 飞书登录限于 ZenithJoy 内部主理人通道（保留）
 *  - 客户用邮箱+密码登录（跨企业通用，避免飞书 open_id per-app 限制）
 *  - 邮件验证 + 忘记密码标配
 *
 * PR-1 范围：
 *  - 装包 + 配置 + mount /api/auth/*
 *  - 邮件先 console.log（PR-4 接 SMTP）
 *  - 不与 tenant_members 桥接（PR-2 做）
 *  - 不改 Dashboard（PR-3 做）
 */
import { betterAuth } from 'better-auth';
import { createAuthMiddleware } from 'better-auth/api';
import pool from './db/connection';
import { bridgeNewUserToTenant } from './auth-bridge';


export const AUTH_TRUSTED_ORIGINS = (process.env.BETTER_AUTH_TRUSTED_ORIGINS ?? 'http://localhost:5173,https://autopilot.zenjoymedia.media')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

const BASE_URL = process.env.BETTER_AUTH_URL ?? 'http://localhost:5200';

const SECRET = process.env.BETTER_AUTH_SECRET;
if (!SECRET || SECRET.length < 32) {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('BETTER_AUTH_SECRET 必须设置（≥ 32 字符）');
  }
  // dev 兜底（生产必须显式设置）
  console.warn('[better-auth] BETTER_AUTH_SECRET 未设置，使用 dev 默认（生产必改）');
}

function buildAuth() {
  return betterAuth({
    database: pool,
    baseURL: BASE_URL,
    secret: SECRET ?? 'dev-only-secret-change-me-in-production-please-min-32-chars',
    trustedOrigins: AUTH_TRUSTED_ORIGINS,

    /**
     * 多组织切换（J7）：active_org 存 better-auth session 附加字段（服务端会话态），
     * 绝不引入 X-Org-Id 类请求头。input:false —— 客户端不能经 API 直接写这一维度，
     * 只能走服务端受校验的 POST /switch-org（校验目标 ∈ 成员集合）落库，杜绝客户端伪造。
     * 列名 activeOrg 对应 20260823 migration 加的 public.session."activeOrg" 列。
     */
    session: {
      additionalFields: {
        activeOrg: { type: 'string', required: false, input: false },
      },
    },

    emailAndPassword: {
      enabled: true,
      requireEmailVerification: false, // PR-1：先关掉强制验证（让客户立即可登录测试）；PR-4 接 SMTP 后开
      minPasswordLength: 8,
      maxPasswordLength: 128,
      autoSignIn: true,

      sendResetPassword: async ({ user, url }) => {
        // PR-1：邮件占位，console.log 让本地能看到链接
        // PR-4 替换为真实 SMTP
        console.log('[auth] 忘记密码邮件 →', user.email);
        console.log('[auth]   重置链接：', url);
      },

      onPasswordReset: async ({ user }) => {
        console.log('[auth] 密码已重置 →', user.email);
      },
    },

    emailVerification: {
      sendOnSignUp: true,
      autoSignInAfterVerification: true,
      sendVerificationEmail: async ({ user, url }) => {
        console.log('[auth] 验证邮件 →', user.email);
        console.log('[auth]   验证链接：', url);
      },
    },

    /**
     * PR-2 + PR-B：注册成功后桥接到 tenant_members
     *
     * 流程：
     *  - 有有效 license_key → 加入对应 tenant（PR-2 paid 路径，role='member'）
     *  - 缺/无效 license_key → 自动建 free license + free tenant + owner（PR-B）
     *  - 任何错误不阻塞注册（容错由 bridgeNewUserToTenant 兜）
     */
    hooks: {
      after: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== '/sign-up/email') return;

        const newSession = ctx.context?.newSession;
        const userId = newSession?.user?.id;
        if (!userId) {
          // requireEmailVerification=true 时 autoSignIn 不发生 → newSession=null
          // 此时跳过桥接（用户验证邮箱后再走另外的入口关联，PR-4 处理）
          return;
        }
        const email = newSession?.user?.email ?? null;

        const body = (ctx.body ?? {}) as { license_key?: unknown };
        const licenseKey =
          typeof body.license_key === 'string' ? body.license_key : undefined;

        const result = await bridgeNewUserToTenant({ userId, email, licenseKey });
        if (result.linked) {
          console.log(
            '[auth-bridge] 用户已关联 tenant',
            { userId, tenantId: result.tenantId, reason: result.reason }
          );
        } else {
          console.log(
            '[auth-bridge] 用户未关联 tenant',
            { userId, reason: result.reason }
          );
        }
      }),
    },
  });
}

/**
 * Lazy 单例：延迟到首次访问 auth 属性时才调 betterAuth()。
 * 原因：betterAuth() 启动时会做 DB schema 内省，单元测试 mock 的 pg.Pool
 * 无法满足，会抛 "Failed to initialize database adapter"。
 * 通过 Proxy 让 auth 在 import 阶段不触发 DB 调用，运行时（HTTP 请求 / smoke）
 * 第一次访问时才真正初始化。
 */
type AuthInstance = ReturnType<typeof buildAuth>;
let _instance: AuthInstance | null = null;
function getAuth(): AuthInstance {
  if (!_instance) {
    _instance = buildAuth();
  }
  return _instance;
}

export const auth = new Proxy({} as AuthInstance, {
  get(_, prop) {
    const target = getAuth();
    const value = Reflect.get(target, prop);
    // 函数属性 bind 到 better-auth 实例，避免 this 丢失
    if (typeof value === 'function') {
      return value.bind(target);
    }
    return value;
  },
  // 关键：'handler' in auth 必须返回 true（better-auth 的 toNodeHandler 用此判断）
  // 否则 Proxy target {} 没 handler，会被当成 handler 函数本身使用 → TypeError
  has(_, prop) {
    return prop in getAuth();
  },
  ownKeys() {
    return Reflect.ownKeys(getAuth());
  },
  getOwnPropertyDescriptor(_, prop) {
    return Reflect.getOwnPropertyDescriptor(getAuth(), prop);
  },
});

