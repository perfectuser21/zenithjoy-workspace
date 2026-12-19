import axios from 'axios';

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || '/api';
const API_KEY = import.meta.env.VITE_COLLECTOR_API_KEY || '';

/**
 * 从 cookie 或 localStorage 读取当前飞书 user 的 open_id。
 * Sprint B 多租户隔离：旧版 API 请求自动注入 X-Feishu-User-Id 头。
 *
 * 优先级：user.feishu_user_id > user.id（兼容字段）。
 * 解析失败 / 无 user → 返回空串。
 */
export function getFeishuUserIdFromStorage(): string {
  // Cookie 优先（飞书登录后由 AuthContext 写入）
  if (typeof document !== 'undefined') {
    const m = document.cookie.match(/(^|; )user=([^;]+)/);
    if (m) {
      try {
        const u = JSON.parse(decodeURIComponent(m[2]));
        return (u && (u.feishu_user_id || u.id)) || '';
      } catch {
        /* fall through to localStorage */
      }
    }
  }
  // localStorage fallback（迁移期）
  try {
    if (typeof localStorage !== 'undefined' && typeof localStorage.getItem === 'function') {
      const ls = localStorage.getItem('user');
      if (ls) {
        try {
          const u = JSON.parse(ls);
          return (u && (u.feishu_user_id || u.id)) || '';
        } catch {
          return '';
        }
      }
    }
  } catch {
    /* ignore localStorage access errors */
  }
  return '';
}

export const apiClient = axios.create({
  baseURL: API_BASE_URL,
  headers: {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${API_KEY}`
  }
});

// 页面第一次加载业务数据时固定企业。另一个标签页切换企业后，由服务端拒绝旧页提交。
let pageOrg: Promise<string> | undefined;
async function readPageOrg(): Promise<string> {
  const response = await fetch(API_BASE_URL.replace(/\/$/, '') + '/knowledge/org', {
    credentials: 'include', cache: 'no-store', redirect: 'error',
  });
  const active = response.ok && (await response.json())?.data?.active_org_id;
  if (typeof active !== 'string' || !active) throw new Error('请先登录并选择企业');
  return active;
}

apiClient.interceptors.request.use(async (config) => {
  const scoped = /^\/(works|fields|publish-logs|contents|materials|mashup|publish-dispatch)(?:[/?]|$)/.test(config.url || '');
  if (scoped || config.url === '/account/me') {
    config.withCredentials = true;
    config.headers.delete('X-Feishu-User-Id');
    config.headers.delete('Authorization');
    // 先通过本人会话读取许可证，未登录时仍由账户路由返回 401。
    if (!scoped) return config;
    pageOrg ??= readPageOrg().catch(error => { pageOrg = undefined; throw error; });
    config.headers.set('If-Org-Match', await pageOrg);
    return config;
  }
  const id = getFeishuUserIdFromStorage();
  if (id) {
    config.headers = config.headers ?? {};
    (config.headers as Record<string, string>)['X-Feishu-User-Id'] = id;
  }
  return config;
});

// Account types
export interface Account {
  platform: string;
  accountId: string;
  displayName: string;
  isActive?: boolean;
  lastHealthCheck?: {
    loggedIn: boolean;
    reason?: string;
    checkedAt?: string;
  };
}

export interface HealthCheckResult {
  loggedIn: boolean;
  reason?: string;
}

export interface MetricsData {
  platform: string;
  accountId: string;
  date: string;
  followers_total: number;
  followers_delta: number;
  impressions: number;
  engagements: number;
  posts_published: number;
  top_post_url?: string;
  top_post_engagement?: number;
}

export interface DailyReport {
  date: string;
  total_accounts: number;
  total_followers_delta: number;
  total_impressions: number;
  total_engagements: number;
  by_platform: Record<string, any>;
}

// API functions
export const api = {
  // Accounts
  getAccounts: () =>
    apiClient.get<Account[]>('/v1/accounts'),

  addAccount: (account: Omit<Account, 'isActive' | 'lastHealthCheck'>) =>
    apiClient.post('/v1/accounts', account),

  // Health check
  healthCheck: (platform: string, accountId: string) =>
    apiClient.post<HealthCheckResult>('/v1/healthcheck', { platform, accountId }),

  // Collection
  collectDaily: (platform: string, accountId: string, date: string) =>
    apiClient.post<MetricsData>('/v1/collect_daily', { platform, accountId, date }),

  // Metrics
  getMetrics: (platform?: string, accountId?: string, startDate?: string, endDate?: string) =>
    apiClient.get<MetricsData[]>('/v1/metrics', { params: { platform, accountId, startDate, endDate } }),

  // Reports
  getDailyReport: (date: string) =>
    apiClient.get<DailyReport>(`/v1/reports/daily/${date}`),

  // Login
  initiateLogin: (platform: string, accountId: string) =>
    apiClient.post('/v1/login/initiate', { platform, accountId }),

  getLoginStatus: (sessionId: string) =>
    apiClient.get(`/v1/login/status/${sessionId}`),

  // Manual trigger
  triggerWorkflow: () =>
    apiClient.post('/v1/trigger/workflow'),
};
