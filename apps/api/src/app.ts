import express from 'express';
import cors from 'cors';
import { toNodeHandler } from 'better-auth/node';
import { auth } from './auth';
import worksRouter from './routes/works';
import workPerformanceRouter from './routes/work-performance';
import fieldsRouter from './routes/fields';
import publishRouter from './routes/publish';
import aiVideoRouter from './routes/ai-video';
import { createMaterialsRouter } from './routes/materials';
import { createMashupRouter } from './routes/mashup';
import { createContentsPublishRouter, createPublishTasksRouter } from './routes/publish-dispatch';
import aiVideoPipelineRouter from './routes/ai-video-pipeline';
import snapshotsRouter from './routes/snapshots';
import douyinAuthRouter from './routes/douyin-auth';
import pipelineRouter from './routes/pipeline';
import contentImagesRouter from './routes/content-images';
import topicsRouter from './routes/topics';
import contentFactoryTopicsRouter from './routes/content-factory-topics';
import pacingConfigRouter from './routes/pacing-config';
import pipelinesWorkerRouter from './routes/pipelines-worker';
import competitorResearchRouter from './routes/competitor-research';
import { agentRouter } from './routes/agent';
import { heartbeatRouter, publishWsRouter } from './routes/walking-skeleton';
import { agentInstallPackRouter } from './routes/agent-install-pack';
import { adminLicenseRouter } from './routes/admin-license';
import { adminUsersRouter } from './routes/admin-users';
import { adminCustomersRouter } from './routes/admin-customers';
import { customerAdminRouter } from './routes/customer-admin';
import { operatorRouter } from './routes/operator';
import { accountRouter } from './routes/account';
import { profileRouter } from './routes/profile';
import { tasksRouter } from './routes/tasks';
import { tenantsRouter } from './routes/tenants';
import { skillsRouter } from './routes/skills';
import { creditsRouter } from './routes/credits';
import { agentCreditRouter } from './routes/agent-credit';
import feishuOauthRouter from './routes/feishu-oauth';
import crmRouter from './routes/crm';
// Path 2 Step4 — DEV-only fake-LLM 替身（根路径自托管，仅非生产挂载）
import { fakeLlmRouter } from './routes/_smoke-fake-llm';
// Path 2 Sprint B-1 — 抖音小号绑定 + 评论抓取
import agentBurnerRouter from './routes/agent-burner';
import agentMachinesRouter from './routes/agent-machines';
import agentEventsRouter from './routes/agent-events';
// 工作机控制塔（决策 e14297d4）：执行器面（内部 token）+ 读面（租户）
import workersExecutorRouter from './routes/workers-executor';
import workersReadRouter from './routes/workers-read';
import scheduleRouter from './routes/schedule';
import scheduleExecutorRouter from './routes/schedule-executor';
import devicesRouter from './routes/devices';
import smokeFakeAgentBurnerRouter from './routes/_smoke-fake-agent-burner';
// Path 2 Sprint B-1 architecture hotfix — DEV-only mock-agent helper
import smokeMockAgentRouter from './routes/_smoke-mock-agent';
// Line02 安卓真机采集 smoke 自愈 — DEV-only 幂等 seed 固定测试租户（抗 DB 重置）
import smokeAcquisitionSeedRouter from './routes/_smoke-acquisition-seed';
// Path 4 Sprint 1 WS1 — wechat 3 endpoints (thin stub)
import { wechatRouter } from './routes/wechat';
// Path 4 Sprint B — 微信客服中台配置（人设/企业知识库 CRUD + AI 帮填 A1-A5）
import { wechatConfigRouter } from './routes/wechat-config';
// Line04 对话记忆三层后端 — tenant 隔离的 写消息/取上下文/触发日收尾
import { wechatMemoryRouter } from './routes/wechat-memory';
// 作战窗 Agent Panel 刀1 — events 表薄写入端点
import { panelEventsRouter } from './routes/panel-events';
import clipsRouter from './routes/clips';
import clipsAuthRouter from './routes/clips-auth';
import { acquisitionRouter } from './routes/acquisition';
import { acquisitionDispatchRouter } from './routes/acquisition-dispatch';
import { companyProfileRouter } from './routes/company-profile';
import { customerWorkspacesRouter } from './routes/customer-workspaces';
import { line02Router } from './routes/line02';
// Line 00 Session Health Medium WS2 — 运营中枢 8 平台 session 端点
import { operatorSessionsRouter } from './routes/operator-sessions';
// Line 07 — AI 爆款视频翻拍 9节点流水线
import videoRemakeRouter from './routes/video-remake';
import { createVideoToolsRouter } from './routes/video-tools';
import { createAidgeRouter } from './routes/aidge';
import { createAidgeViewerGuard } from './middleware/aidge-viewer';
import staffRouter from './routes/staff';
// Line11 员工知识中枢 路① — 经验录入/最近沉淀/投影只读（挂 knowledgeAuthGuard，只信会话）
import { knowledgeRouter } from './routes/knowledge';
// Line11 路③ 结构化工作台 — 建表/字段/可见性/回收站（挂 workbenchAuthGuard，只信会话）
import { workbenchRouter } from './routes/workbench';
// Line11 多组织切换 — 组织上下文端点（列企业 / 切换，session-only）+ 管理员组织供给（super-admin）
import { orgContextRouter } from './routes/org-context';
import { adminOrgRouter } from './routes/admin-org';
// Line11 路② 协同笔记/文档 — 文档 CRUD+树+搜索+软删+导出+可见性（挂 documentAuthGuard，只信会话）
import { documentsRouter } from './routes/documents';
// Line11 路① — DEV-only 假飞书上游（生产不挂载）
import { fakeFeishuRouter, installFakeFeishuAxiosShim } from './routes/_smoke-fake-feishu';
import { skillDraftsRouter, skillDraftsInternalRouter } from './routes/skill-drafts';
import { agentOfflineScanRouter } from './routes/agent-offline-scan';
import { paymentCallbackRouter } from './routes/payment-callback';
import { creditsOrdersRouter } from './routes/credits-orders';
import { getProviderInitErrorsForHealth } from './services/payment/provider-registry';
import { errorHandler, notFoundHandler } from './middleware/error';
import { simpleRateLimit, ipKeyFn } from './middleware/simple-rate-limit';
import { verifyStartupConfig, verifyStartupBinaries } from './startup-check';
import { getBuildInfo } from './build-info';

const app = express();

// Better-auth 路由必须在 express.json() 之前 mount（否则 body 被消费两次会出错）
// CORS 须含 credentials 以让 session cookie 跨子域共享
app.use(
  cors({
    origin: (origin, cb) => cb(null, true),
    credentials: true,
  })
);
// vitest 单元测试跳过 auth 路由挂载：toNodeHandler(auth) 会立即 'handler' in auth 探测，
// 触发 Proxy lazy-init 然而单元测试 mock 了 pg.Pool → BetterAuthError.
// 用 VITEST env（vitest 自动设置 'true'）而不是 NODE_ENV（CI smoke 也设 test）。
// 真实 smoke / dev / prod 都正常 mount auth 路由。
if (!process.env.VITEST) {
  app.all('/api/auth/*', toNodeHandler(auth));
}

// 试用账号的服务端边界必须先于支付、画布及其它 API 路由。
app.use(createAidgeViewerGuard());

// 支付回调必须在 express.json() 之前挂载：
// APIv3 验签基于原始字节，body 被解析后无法还原签名串（同 better-auth 的理由）
app.use(
  '/api/payment/callback',
  express.raw({ type: '*/*' }),
  paymentCallbackRouter
);

// 之后才挂 body parser
// limit: '1mb' —— 真机排查 2026-07-19：/judge-video 的音频判定(capture_type=audio)真实
// payload 约 870-880KB（20秒16kHz单声道16bit PCM base64后），默认100KB早期就被拒
// (PayloadTooLargeError)。1mb 是 hk-vps nginx 反代 /api/ 通用路径未覆盖 client_max_body_size
// 时的默认上限——设更大在 nginx 那层就先被截断，1mb 是不碰生产nginx配置前提下的安全上限。
app.use(express.json({ limit: '1mb' }));

// 截图静态服务（Sprint E2E 截图托管）
const screenshotsDir = process.env.SCREENSHOTS_DIR || '/opt/zenithjoy/screenshots';
app.use('/screenshots', express.static(screenshotsDir));

// Health check —— 含 env 自检状态 + 二进制依赖自检 + 构建信息，让部署后冒烟能看到
// 配置是否漏 key/漏可执行文件、跑的是哪个构建。二进制自检治根 2026-09-19 事故：
// 镜像漏 ffmpeg 时批量混剪渲染静默 fail-closed，此前 /health 完全看不出来。
// 加限速：verifyStartupBinaries() 用 spawnSync 起子进程，比纯 env 读取重，CodeQL
// js/missing-rate-limiting 标出这条路由——与 /api/health 同款限速对齐。
app.get('/health', simpleRateLimit({ windowMs: 60_000, max: 600, keyFn: ipKeyFn }), (req, res) => {
  const cfg = verifyStartupConfig();
  const bin = verifyStartupBinaries();
  res.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    config: { ok: cfg.ok && bin.ok, missing: [...cfg.missing, ...bin.missing] },
    build: getBuildInfo(),
    // C-1：支付 provider 启动加载错误（env 齐了但证书/私钥读取或解析失败）——
    // 让"响亮报错"在日志之外也能被外部探测/告警看到，不是新端点，是既有字段旁加一个。
    // N-1：这条路由只挂了限速、没有鉴权，用 getProviderInitErrorsForHealth()（只回
    // provider 名 + 错误类型）而不是 getProviderInitErrors()（含服务器文件系统路径），
    // 绝不能把完整 reason 挂到无鉴权公网端点上——完整信息在 console.error 红日志里。
    payment: { providerInitErrors: getProviderInitErrorsForHealth() },
  });
});

// Version —— 暴露真正在跑的构建（git sha / version / 构建时间）。
// 发版脚本干净重启后断言 /version.sha == 刚部署 commit，不一致 = 跑的是旧进程 → 发版红。
// D2 FR-3：/api/version 与 /version 同时挂载（capture.mjs fail-loud 路径为 /api/version）。
// /api/health 与 /health 同挂：反代下 /api 前缀是唯一稳定可达的路径，
// 部署/E2E 的就绪探测走它。
app.get('/api/health', simpleRateLimit({ windowMs: 60_000, max: 600, keyFn: ipKeyFn }), (req, res) => {
  const cfg = verifyStartupConfig();
  const bin = verifyStartupBinaries();
  res.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    config: { ok: cfg.ok && bin.ok, missing: [...cfg.missing, ...bin.missing] },
    build: getBuildInfo(),
    payment: { providerInitErrors: getProviderInitErrorsForHealth() },
  });
});

app.get('/version', (req, res) => {
  res.json(getBuildInfo());
});
app.get('/api/version', (req, res) => {
  res.json(getBuildInfo());
});

// Path 2 Step4 — fake-LLM 替身：仅非生产挂载于根路径，
// 供 evaluator/CI 把 OPENROUTER_BASE_URL 指向 apps/api 自身做端到端验证。
// 生产不挂载 → 真 OpenRouter 链路不受影响。router 对未匹配路径会 next() 透传。
if (process.env.NODE_ENV !== 'production') {
  app.use(fakeLlmRouter);
  // Line11 路① — 假飞书上游：HTTP 形态供 smoke/E2E，进程内形态供没有真监听端口的单测。
  // 生产两条都不挂，登录一律走真 open.feishu.cn。
  app.use('/api/_smoke/fake-feishu', fakeFeishuRouter);
  installFakeFeishuAxiosShim();
}

// API routes
app.use('/api/works', worksRouter);
app.use('/api/works/:id/performance', workPerformanceRouter);
app.use('/api/fields', fieldsRouter);
app.use('/api', publishRouter);
app.use('/api/ai-video', aiVideoRouter);
// 素材上传：iPhone 快捷指令 / 小程序 / 电脑 agent 唯一认识的地址
app.use('/api/materials', createMaterialsRouter());
// 批量混剪 S2 — 槽位模板分配（GP f6f96e17）
app.use('/api/mashup', createMashupRouter());
// Line01 刀1 — 作品→发布任务派发接缝 + 统一发布包
app.use('/api/contents', createContentsPublishRouter());
app.use('/api/publish-tasks', createPublishTasksRouter());
// Path 1 Step 5 — AI 视频本地流水线（jobs CRUD + AI API 代理）
app.use('/api/ai-video/jobs', aiVideoPipelineRouter);
app.use('/api/ai-video-pipeline', aiVideoPipelineRouter);
app.use('/api/snapshots', snapshotsRouter);
app.use('/api', douyinAuthRouter);
app.use('/api/pipeline', pipelineRouter);
// content-images：公开访问（图片由 <img> 直接加载，不能加鉴权中间件）
app.use('/api/content-images', contentImagesRouter);
app.use('/api/topics', topicsRouter);
app.use('/api/content-factory/topics', contentFactoryTopicsRouter);
app.use('/api/pacing-config', pacingConfigRouter);
app.use('/api/pipelines', pipelinesWorkerRouter);
app.use('/api/competitor-research', competitorResearchRouter);
// /api/agent/tasks must be registered before /api/agent to avoid route conflict
app.use('/api/agent/tasks', tasksRouter);
// /api/agent/credit 必须在 /api/agent 之前注册（路径精确匹配，避免被 agentRouter 吞）
app.use('/api/agent/credit', agentCreditRouter);
// /api/agent/machines 同样必须在 /api/agent(agentRouter) 之前注册（按顺序匹配，避免被吞）
app.use('/api/agent/machines', agentMachinesRouter);
// 工作机控制塔（决策 e14297d4）：执行器面先注册（internalAuth，仅 POST），读面后注册（租户，GET）。
app.use('/api/workers', workersExecutorRouter);
app.use('/api/workers', workersReadRouter);
// 排程看板读写面（task 3abb7f8c）：读 Brain 的 device_job（真身在 us-vps），
// 派单/改时间/取消都在这里；租户隔离靠中台自己（Brain tasks 表无租户维度）。
// 执行器面先注册（internalAuth，工作机领单器用），读写面后注册（租户）——
// 与 /api/workers 同一套顺序约定，避免 GET 被执行器面的鉴权拦下。
app.use('/api/schedule', scheduleExecutorRouter);
app.use('/api/schedule', scheduleRouter);
// OpenClaw 信号桥·件2（决策 7a4c0369）：设备指令桥——internalAuth only + prod 缺 token 拒服务
app.use('/api/devices', devicesRouter);

// 观测事件路由：POST /api/agent/events + GET /api/agent/machines/:id/events
// 必须在 agentMachinesRouter 之后、agentRouter 之前注册（路径写全，避免被吞）
app.use('/api/agent', agentEventsRouter);
// Walking Skeleton #1：先挂 heartbeat / folder/bind，再挂旧 agentRouter（按顺序匹配）
app.use('/api/agent', heartbeatRouter);
app.use('/api/agent', agentRouter);
// Sprint 2.1e：install pack manifest + download
app.use('/api/agent/install-pack', agentInstallPackRouter);
// Walking Skeleton #1：publish task 队列（/api/publish/task /receipt /tasks/:id）
app.use('/api/publish', publishWsRouter);
app.use('/api/admin/license', adminLicenseRouter);
app.use('/api/admin/users', adminUsersRouter);
app.use('/api/admin/customers', adminCustomersRouter);
// Line 10 客户管理后台 — 公司名 / 子账号 / 客服-PC 绑定 / 诊断（singular /api/tenant，区别于 /api/tenants 复数）
app.use('/api/tenant', customerAdminRouter);
// operatorSessionsRouter 必须在 operatorRouter 之前注册：
// operator.ts 有 router.use(superAdminGuard) 全局拦截所有 /api/operator/* 请求，
// 若先注册 operatorRouter，sessions 的 GET/POST 会被 superAdminGuard 401 终止，
// 永远到不了 operatorSessionsRouter。
app.use('/api/operator/sessions', operatorSessionsRouter);
app.use('/api/operator', operatorRouter);
// Walking Skeleton #1：客户自查 license（better-auth session 鉴权）
app.use('/api/account', accountRouter);
// Walking Skeleton #3：画像诊断（行业/受众/风格）
app.use('/api/profile', profileRouter);
app.use('/api/tenants', tenantsRouter);
app.use('/api/skills', skillsRouter);
app.use('/api/credits', creditsRouter);
app.use('/api/credits/orders', creditsOrdersRouter);
// Path 2 Sprint A — 多租户飞书集成
app.use('/api/feishu/oauth', feishuOauthRouter);
// Line04 中台 AI-native CRM·客户列表页（/customers 读名册租户闸 + manage/status/POST 写接口）
app.use('/api/crm', crmRouter);
// Path 2 Sprint B-1 — 抖音小号绑定 6 路由 + smoke fake-agent helper
app.use('/api/agent/burner', agentBurnerRouter);
app.use('/api/_smoke', smokeFakeAgentBurnerRouter);
// Path 2 Sprint B-1 architecture hotfix — DEV-only mock-agent helper（lead 自验用）
app.use('/api/_smoke', smokeMockAgentRouter);
// Line02 安卓真机采集 smoke 自愈 seed helper（生产 NODE_ENV=production 必返 404）
app.use('/api/_smoke', smokeAcquisitionSeedRouter);
// Path 4 — wechat endpoints (qr-bind / scheduler-tick / draft-generate 去飞书自动直发)
app.use('/api/wechat', wechatRouter);
// Path 4 Sprint B — 微信客服配置 CRUD（/persona, /business-kb, /business-kb/suggest-audience）
app.use('/api/wechat', wechatConfigRouter);
// Line04 对话记忆三层后端 — /api/wechat/memory/{message,consolidate,context}
app.use('/api/wechat', wechatMemoryRouter);
app.use('/api/panel', panelEventsRouter);
app.use('/api/clips', clipsRouter);
app.use('/api/clips/auth', clipsAuthRouter);
// 智能获客「分析+指派」中台大脑（刀1）— 挂同前缀，路径(/config,/dispatch/*,/cookie-health)不与 acquisitionRouter 冲突
app.use('/api/acquisition', acquisitionDispatchRouter);
app.use('/api/acquisition', acquisitionRouter);
// Harness Sprint State — Walking Skeleton 本地持久化（Brain DB source of truth）
// Line 07 — AI 爆款视频翻拍 9节点流水线
app.use('/api/video-remake', videoRemakeRouter);
app.use('/api/video-tools', createVideoToolsRouter({ resultWorkerIntervalMs: process.env.NODE_ENV === 'test' ? undefined : 15000 }));
app.use('/api/aidge', createAidgeRouter());
app.use('/api/staff/skill-drafts', skillDraftsRouter);
// 内部回调端点（子进程完成后通知终态，不挂员工身份头闸，无公网暴露）
app.use('/internal/skill-drafts', skillDraftsInternalRouter);
// 内部 Agent 离线扫描触发端点（无鉴权，仅内部/smoke 调用）
app.use('/api/internal/agent-offline-scan', agentOfflineScanRouter);
// Line11 员工知识中枢 —— 必须排在 staffRouter 之前：staffRouter 内部有一道全局身份头闸，
// 会拦下 /api/staff/* 的一切后续请求，挂在它后面的话知识端点会被那道闸接管，
// 「身份只来自会话」当场作废。
app.use('/api/staff/knowledge', knowledgeRouter);
// Line11 路③ 结构化工作台 —— 独立命名空间，**不在 /api/staff 之下**：
// 那个前缀的身份头闸与本路的命门（身份只来自会话）直接冲突，且挂进去会让既有
// 16 端点的计数变成 17，路① 的前置保护线当场报红。
app.use('/api/knowledge/db', workbenchRouter);
// Line11 多组织切换 —— 组织上下文端点（列企业 / 切换），session-only，挂**独立**命名空间 /api/knowledge/org：
// 不能挂进 /api/knowledge/db（那里 workbenchRouter 的 blanket 鉴权闸会把未选态下的"看企业/选企业"也 409 挡死），
// 独立挂载也让路③ 的 A2 扫描域推导保持「workbench 是唯一 /api/knowledge/db 挂载点」不被挤出。
app.use('/api/knowledge/org', orgContextRouter);
// Line11 路② 协同笔记 —— 独立命名空间 /api/workbench/documents（同路③ 命门：身份只来自会话），
// 不在 /api/staff 之下（那个前缀的身份头闸与本路命门直接冲突）。
app.use('/api/workbench/documents', documentsRouter);
// Line 00 运营中枢 — 员工工具（staff only，受员工身份头闸保护）
app.use('/api/staff', staffRouter);
// Line11 多组织切换 —— 管理员组织供给（J8，super-admin 鉴权，独立挂载不污染路③ 命门守卫扫描域）
app.use('/api/admin/org', adminOrgRouter);
// Line 02 — 公司信息页 + 账号状态
app.use('/api/company-profile', companyProfileRouter);
app.use('/api/internal/customer-workspaces', customerWorkspacesRouter);
app.use('/api/line02', line02Router);
// (operatorSessionsRouter 已在 operatorRouter 之前注册，见上方)

// Error handling
app.use(notFoundHandler);
app.use(errorHandler);

export default app;
