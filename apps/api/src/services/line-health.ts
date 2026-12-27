import axios from 'axios';
import {
  JourneyFeature,
  fetchJourneyFeatures,
  githubHeaders,
  githubRepo,
  maturityFromCounts,
} from './staff-health';

export const NOT_CONNECTED_MESSAGE = '该业务线尚未接入 Brain 数据，暂无法展示';

const GITHUB_CACHE_TTL_MS = 5 * 60 * 1000;

/** apps/api 自身 /version 端点是内网直连（同机 docker/localhost），缓存 TTL 远短于 GitHub 那档 */
const DEPLOYMENT_SUMMARY_TTL_MS = 30 * 1000;
const LIVE_VERSION_TIMEOUT_MS = 5000;

/**
 * env 覆盖必须是合法 http(s) URL，否则忽略并落回默认值——避免一个手滑的错误配置
 * （比如误填了非 URL 字符串）导致后续 axios.get 用一个奇怪的地址发起请求。
 */
export function resolveVersionUrl(envValue: string | undefined, fallback: string): string {
  if (!envValue) return fallback;
  try {
    const parsed = new URL(envValue);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return fallback;
    return envValue;
  } catch {
    return fallback;
  }
}

// hk-vps 上 staging/production 是 zenithjoy-net 桥接网络里两个独立容器（zenithjoy-api-staging /
// zenithjoy-api-prod），彼此网络命名空间隔离——不管请求实际由哪个容器处理，"localhost" 永远只
// 指向处理请求的这个容器自己，够不着兄弟容器（2026-07-29 真机验证踩过：曾用 localhost:5201/5200
// 做默认值，结果无论谁处理请求，"staging" 那次查询都打不通，"production" 那次其实打的是自己，
// 把自己的版本误标成"production"）。跨容器互访必须用 Docker 内置 DNS 按容器名解析，
// 两个容器内部都监听同一个 PORT=5200（宿主机才分别映射到 :5201/:5200 两个不同端口）。
/** 供测试断言真机默认值——严禁改回 localhost，回归守卫见 line-health.test.ts */
export const DEFAULT_STAGING_VERSION_URL = 'http://zenithjoy-api-staging:5200/version';
export const DEFAULT_PROD_VERSION_URL = 'http://zenithjoy-api-prod:5200/version';

const STAGING_VERSION_URL = resolveVersionUrl(process.env.LINE_HEALTH_STAGING_VERSION_URL, DEFAULT_STAGING_VERSION_URL);
const PROD_VERSION_URL = resolveVersionUrl(process.env.LINE_HEALTH_PROD_VERSION_URL, DEFAULT_PROD_VERSION_URL);

export type LineKey = 'line01' | 'line02' | 'line04';

export type LineDef = {
  lineKey: LineKey;
  label: string;
  /** null 表示尚未接入 Brain */
  journeyId: string | null;
  journeyName: string | null;
  /** 按路径过滤"最近相关提交"/"待发布变更清单"用；thin 阶段每条线取首个代表路径 */
  relatedPaths: string[];
  prTitleKeywords: string[];
};

export const LINE_DEFS: LineDef[] = [
  {
    lineKey: 'line01',
    label: 'Line 01 智能发布',
    journeyId: 'c019cdeb-d90b-4f8b-a658-ae333663ac35',
    journeyName: '智能发布',
    relatedPaths: ['apps/api/src/routes/publish.ts'],
    prTitleKeywords: ['line01', 'path1'],
  },
  {
    lineKey: 'line02',
    label: 'Line 02 智能获客',
    journeyId: 'afa6abca-53c0-4815-8594-b7fb81ca547f',
    journeyName: '客户智能获客路径',
    relatedPaths: ['apps/api/src/routes/acquisition.ts'],
    prTitleKeywords: ['line02', 'acquisition'],
  },
  {
    lineKey: 'line04',
    label: 'Line 04 智能客服',
    // PR #1487 修复后的整合版"智能客服" journey，不得回退到已废弃孤儿 journey
    journeyId: 'e675da0f-1117-4301-a801-cd4753beb8c8',
    journeyName: '智能客服',
    relatedPaths: ['apps/api/src/routes/wechat.ts', 'apps/api/src/services/wechat'],
    prTitleKeywords: ['wechat'],
  },
];

/** apps/api /version 端点的原样透传；sha/version/build_time 全 null = 该环境不可达或未知 */
export type LiveVersion = {
  sha: string | null;
  version: string | null;
  build_time: string | null;
};

/** 总览页顶部的共享部署摘要——staging/production 对三条业务线都是同一份数据 */
export type LineHealthDeploymentSummary = {
  staging: LiveVersion;
  production: LiveVersion;
};

export type LineRecentCommit = {
  sha: string;
  message: string;
  date: string | null;
  url: string;
};

export type LineRelatedPr = {
  number: number;
  title: string;
  url: string;
  state: string;
  updated_at: string | null;
};

/** main 分支上、production 当前版本之后新增、命中该线相关路径的提交（"待发布变更清单"） */
export type LinePendingChange = {
  sha: string;
  message: string;
  url: string;
  date: string | null;
};

export type LineDeployment = {
  line_key: string;
  connected: boolean;
  message: string | null;
  staging: LiveVersion;
  production: LiveVersion;
  /** main 上按本线相关路径过滤的最近一次提交——描述"代码最近改到哪"，不代表已部署 */
  recent_commit: LineRecentCommit | null;
  related_prs: LineRelatedPr[];
};

export type LineAbility = {
  id: string;
  name: string;
  status: string;
  thickness: string;
  kind: string;
  updated_at: string | null;
};

export type LineAbilities = {
  line_key: string;
  connected: boolean;
  message: string | null;
  abilities: LineAbility[];
};

export type LineHealthItem = {
  line_key: string;
  label: string;
  journey_id: string | null;
  journey_name: string | null;
  maturity: string;
  availability: 'ready' | 'degraded' | 'not_connected';
  message: string | null;
  feature_counts: { total: number; done: number; working: number; planned: number };
  /** production 相对 main 的待发布变更清单，未接入线为空数组 */
  pending_changes: LinePendingChange[];
};

export type LineHealthOverview = {
  data: LineHealthItem[];
  /** 三条线共享的部署摘要（同一个 apps/api 部署），只在总览页展示一次 */
  deployment: LineHealthDeploymentSummary;
  source: 'line_defs';
  fallback_reason: null;
};

export function findLineDef(lineKey: string): LineDef | null {
  return LINE_DEFS.find((def) => def.lineKey === lineKey) ?? null;
}

type GhOk<T> = { ok: true; data: T; status: number };
type GhErr = { ok: false; error: string };
type GhResult<T> = GhOk<T> | GhErr;

async function githubGet<T>(url: string, params: Record<string, unknown>): Promise<GhResult<T>> {
  try {
    const resp = await axios.get(url, { headers: githubHeaders(), params, timeout: 20000 });
    return {
      ok: true,
      data: resp?.data as T,
      status: typeof resp?.status === 'number' ? resp.status : 0,
    };
  } catch (err) {
    const message = axios.isAxiosError(err) ? err.message : 'github unavailable';
    return { ok: false, error: message };
  }
}

/**
 * 缓存写入前提：本次请求确实从 GitHub 成功拿到过数据（至少一个真实 HTTP 200 响应）。
 * 全部失败（限流/网络故障）不写缓存，避免把一次故障态钉死 5 分钟——失败语义要求下次请求重试。
 */
type SingleSlotCache<T> = { key: string; value: T; expiresAt: number } | null;

/**
 * deployment 单槽缓存（maxEntries = 1）。员工详情页的真实使用模式是"反复看同一条线"
 * （部署/能力 tab 来回切、返回总览再进同一条），单槽即可吃掉绝大部分重复 GitHub 调用；
 * 切换到另一条业务线立刻释放上一槽，保证不会长期持有陈旧部署信息、内存也恒定有界。
 */
let deploymentCache: SingleSlotCache<LineDeployment> = null;

/** 总览页"待发布变更清单"缓存——按 lineKey 分别持有一份（总览一次要同时展示三条线，单槽会互相驱逐）。 */
const pendingChangesCache = new Map<string, { value: LinePendingChange[]; expiresAt: number }>();

function readPendingChanges(lineKey: string): LinePendingChange[] | null {
  const slot = pendingChangesCache.get(lineKey);
  if (slot && Date.now() < slot.expiresAt) return slot.value;
  return null;
}

function writePendingChanges(lineKey: string, value: LinePendingChange[]): void {
  pendingChangesCache.set(lineKey, { value, expiresAt: Date.now() + GITHUB_CACHE_TTL_MS });
}

type DeploymentSummaryInternal = {
  summary: LineHealthDeploymentSummary;
  /** production sha 对应的真实提交时间，供"待发布变更清单"的 since 过滤用，不对外暴露 */
  productionCommitDate: string | null;
};

let deploymentSummaryCache: { value: DeploymentSummaryInternal; expiresAt: number } | null = null;

/** 仅供测试/运维排障使用：清空 line-health 的全部缓存（GitHub + 部署摘要） */
export function clearLineHealthCache(): void {
  deploymentCache = null;
  pendingChangesCache.clear();
  deploymentSummaryCache = null;
}

function readSlot<T>(slot: SingleSlotCache<T>, key: string): { hit: true; value: T } | { hit: false } {
  if (slot && slot.key === key && Date.now() < slot.expiresAt) {
    return { hit: true, value: slot.value };
  }
  return { hit: false };
}

function makeSlot<T>(key: string, value: T): SingleSlotCache<T> {
  return { key, value, expiresAt: Date.now() + GITHUB_CACHE_TTL_MS };
}

type GhCommit = {
  sha?: string;
  html_url?: string;
  commit?: { message?: string; author?: { date?: string }; committer?: { date?: string } };
};

type GhSearchItem = {
  number?: number;
  title?: string;
  html_url?: string;
  state?: string;
  updated_at?: string;
};

/** apps/api 自己的 /version 端点——直接问"正在跑的进程是哪个 build"，零 git 历史推断。 */
async function fetchLiveVersion(url: string): Promise<LiveVersion> {
  try {
    const resp = await axios.get(url, { timeout: LIVE_VERSION_TIMEOUT_MS });
    const data = (resp?.data ?? {}) as Record<string, unknown>;
    const pick = (v: unknown): string | null =>
      typeof v === 'string' && v.trim() !== '' && v !== 'unknown' ? v : null;
    return {
      sha: pick(data.sha),
      version: pick(data.version),
      build_time: pick(data.buildTime),
    };
  } catch {
    return { sha: null, version: null, build_time: null };
  }
}

async function fetchCommitDate(sha: string): Promise<string | null> {
  const result = await githubGet<GhCommit>(`https://api.github.com/repos/${githubRepo()}/commits/${sha}`, {});
  if (!result.ok) return null;
  return result.data?.commit?.author?.date ?? result.data?.commit?.committer?.date ?? null;
}

/**
 * 三条线共享的部署摘要：staging(zenithjoy-api-staging)/production(zenithjoy-api-prod) 各自真实 /version。
 * 只要有一边真拿到过数据就缓存（本地/CI 环境两边都拿不到很正常，不缓存好让下次重试）。
 */
async function fetchDeploymentSummary(): Promise<DeploymentSummaryInternal> {
  if (deploymentSummaryCache && Date.now() < deploymentSummaryCache.expiresAt) {
    return deploymentSummaryCache.value;
  }

  const [staging, production] = await Promise.all([
    fetchLiveVersion(STAGING_VERSION_URL),
    fetchLiveVersion(PROD_VERSION_URL),
  ]);
  const productionCommitDate = production.sha ? await fetchCommitDate(production.sha) : null;

  const value: DeploymentSummaryInternal = {
    summary: { staging, production },
    productionCommitDate,
  };
  if (staging.sha || production.sha) {
    deploymentSummaryCache = { value, expiresAt: Date.now() + DEPLOYMENT_SUMMARY_TTL_MS };
  }
  return value;
}

async function fetchRecentCommitOnMain(
  relatedPath: string
): Promise<{ commit: LineRecentCommit | null; sawHttp200: boolean }> {
  const result = await githubGet<GhCommit[]>(`https://api.github.com/repos/${githubRepo()}/commits`, {
    sha: 'main',
    path: relatedPath,
    per_page: 1,
  });
  if (!result.ok) return { commit: null, sawHttp200: false };

  const commits = Array.isArray(result.data) ? result.data : [];
  const top = commits[0];
  if (!top?.sha) return { commit: null, sawHttp200: result.status === 200 };

  return {
    commit: {
      sha: top.sha,
      message: top.commit?.message ?? '',
      date: top.commit?.author?.date ?? top.commit?.committer?.date ?? null,
      url: top.html_url ?? `https://github.com/${githubRepo()}/commit/${top.sha}`,
    },
    sawHttp200: true,
  };
}

async function fetchRelatedPrs(
  keywords: string[]
): Promise<{ prs: LineRelatedPr[]; sawHttp200: boolean }> {
  const query = `repo:${githubRepo()} is:pr in:title ${keywords.join(' OR ')}`;
  const result = await githubGet<{ items?: GhSearchItem[] }>('https://api.github.com/search/issues', {
    q: query,
    sort: 'updated',
    order: 'desc',
    per_page: 5,
  });
  if (!result.ok) return { prs: [], sawHttp200: false };

  const items = Array.isArray(result.data?.items) ? result.data.items : [];
  const prs = items
    .filter((item) => typeof item.number === 'number')
    .map((item) => ({
      number: item.number as number,
      title: item.title ?? '',
      url: item.html_url ?? '',
      state: item.state ?? 'unknown',
      updated_at: item.updated_at ?? null,
    }));
  return { prs, sawHttp200: result.status === 200 };
}

/**
 * main 分支上、production 真实提交时间之后、命中该线相关路径的提交列表——"待发布变更清单"。
 * sinceDate 为空（production /version 不可达，取不到真实提交时间）时直接返回空，不发起请求。
 * GitHub commits API 的 since 是按提交时间闭区间，返回结果里若含 production 自身那条提交
 * （sha 相同）需要过滤掉，只保留严格更新的部分。
 */
async function fetchPendingChanges(
  relatedPath: string,
  sinceDate: string | null,
  excludeSha: string | null
): Promise<{ changes: LinePendingChange[]; sawHttp200: boolean }> {
  if (!sinceDate) return { changes: [], sawHttp200: false };
  const result = await githubGet<GhCommit[]>(`https://api.github.com/repos/${githubRepo()}/commits`, {
    sha: 'main',
    path: relatedPath,
    since: sinceDate,
    per_page: 15,
  });
  if (!result.ok) return { changes: [], sawHttp200: false };

  const commits = Array.isArray(result.data) ? result.data : [];
  const changes = commits
    .filter((c) => typeof c.sha === 'string' && c.sha !== excludeSha)
    .map((c) => ({
      sha: c.sha as string,
      message: (c.commit?.message ?? '').split('\n')[0],
      url: c.html_url ?? `https://github.com/${githubRepo()}/commit/${c.sha}`,
      date: c.commit?.author?.date ?? c.commit?.committer?.date ?? null,
    }));
  return { changes, sawHttp200: result.status === 200 };
}

async function fetchLinePendingChanges(
  def: LineDef,
  productionSha: string | null,
  productionCommitDate: string | null
): Promise<LinePendingChange[]> {
  const cached = readPendingChanges(def.lineKey);
  if (cached) return cached;

  const relatedPath = def.relatedPaths[0] ?? '';
  const { changes, sawHttp200 } = await fetchPendingChanges(relatedPath, productionCommitDate, productionSha);
  if (sawHttp200) writePendingChanges(def.lineKey, changes);
  return changes;
}

// ─── 三个端点的聚合构造 ──────────────────────────────────────────────────────

const EMPTY_LIVE_VERSION: LiveVersion = { sha: null, version: null, build_time: null };

function notConnectedDeployment(lineKey: string): LineDeployment {
  return {
    line_key: lineKey,
    connected: false,
    message: NOT_CONNECTED_MESSAGE,
    staging: EMPTY_LIVE_VERSION,
    production: EMPTY_LIVE_VERSION,
    recent_commit: null,
    related_prs: [],
  };
}

export async function buildLineDeployment(def: LineDef): Promise<LineDeployment> {
  const cached = readSlot(deploymentCache, def.lineKey);
  if (cached.hit) return cached.value;

  if (!def.journeyId) {
    const payload = notConnectedDeployment(def.lineKey);
    deploymentCache = makeSlot(def.lineKey, payload);
    return payload;
  }

  const relatedPath = def.relatedPaths[0] ?? '';
  const [{ summary }, { commit: recentCommit, sawHttp200: recentOk }, { prs, sawHttp200: prsOk }] =
    await Promise.all([
      fetchDeploymentSummary(),
      fetchRecentCommitOnMain(relatedPath),
      fetchRelatedPrs(def.prTitleKeywords),
    ]);

  const payload: LineDeployment = {
    line_key: def.lineKey,
    connected: true,
    message: null,
    staging: summary.staging,
    production: summary.production,
    recent_commit: recentCommit,
    related_prs: prs,
  };

  if (recentOk || prsOk || summary.staging.sha || summary.production.sha) {
    deploymentCache = makeSlot(def.lineKey, payload);
  }
  return payload;
}

export async function buildLineAbilities(def: LineDef): Promise<LineAbilities> {
  if (!def.journeyId) {
    return {
      line_key: def.lineKey,
      connected: false,
      message: NOT_CONNECTED_MESSAGE,
      abilities: [],
    };
  }

  try {
    const features = await fetchJourneyFeatures(def.journeyId);
    return {
      line_key: def.lineKey,
      connected: true,
      message: null,
      abilities: features.map(mapAbility),
    };
  } catch (err) {
    const message = axios.isAxiosError(err) ? err.message : (err as Error).message || 'brain unavailable';
    return {
      line_key: def.lineKey,
      connected: true,
      message: `Brain: ${message}`,
      abilities: [],
    };
  }
}

function mapAbility(feature: JourneyFeature): LineAbility {
  return {
    id: feature.id,
    name: feature.name,
    status: feature.status ?? 'unknown',
    thickness: feature.thickness ?? 'unknown',
    kind: feature.kind ?? 'feature',
    updated_at: feature.updated_at ?? null,
  };
}

function notConnectedItem(def: LineDef): LineHealthItem {
  return {
    line_key: def.lineKey,
    label: def.label,
    journey_id: null,
    journey_name: null,
    maturity: 'not_connected',
    availability: 'not_connected',
    message: null,
    feature_counts: { total: 0, done: 0, working: 0, planned: 0 },
    pending_changes: [],
  };
}

async function buildConnectedItem(
  def: LineDef,
  productionSha: string | null,
  productionCommitDate: string | null
): Promise<LineHealthItem> {
  let features: JourneyFeature[] = [];
  const messages: string[] = [];

  try {
    features = await fetchJourneyFeatures(def.journeyId as string);
  } catch (err) {
    const message = axios.isAxiosError(err) ? err.message : (err as Error).message || 'brain unavailable';
    messages.push(`Brain: ${message}`);
  }

  // 待发布变更清单走独立的 GitHub 抓取，永不抛异常（各自独立降级），
  // 不把"抓不到"当成 degraded 的理由——只有 Brain 真故障才算 degraded。
  const pending_changes = await fetchLinePendingChanges(def, productionSha, productionCommitDate);

  const doneCount = features.filter((feature) => feature.status === 'done').length;

  return {
    line_key: def.lineKey,
    label: def.label,
    journey_id: def.journeyId,
    journey_name: def.journeyName,
    maturity: maturityFromCounts(doneCount, features.length),
    availability: messages.length > 0 ? 'degraded' : 'ready',
    message: messages.length > 0 ? messages.join('; ') : null,
    feature_counts: {
      total: features.length,
      done: doneCount,
      working: features.filter((feature) => feature.status === 'working').length,
      planned: features.filter((feature) => feature.status === 'planned').length,
    },
    pending_changes,
  };
}

export async function buildLineHealthOverview(): Promise<LineHealthOverview> {
  const { summary, productionCommitDate } = await fetchDeploymentSummary();

  const data = await Promise.all(
    LINE_DEFS.map((def) =>
      def.journeyId
        ? buildConnectedItem(def, summary.production.sha, productionCommitDate)
        : notConnectedItem(def)
    )
  );

  return {
    data,
    deployment: summary,
    source: 'line_defs',
    fallback_reason: null,
  };
}
