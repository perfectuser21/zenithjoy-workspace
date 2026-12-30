import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import AgentDownloadPage from '../AgentDownloadPage';
import * as accountApi from '../../api/account.api';

vi.mock('../../api/account.api', () => ({
  fetchAccountMe: vi.fn(),
}));

const STATUS_OFFLINE = {
  connected: false,
  agent_id: null,
  hostname: null,
  version: null,
  last_heartbeat_at: null,
} as const;

const ACCOUNT_WITH_LICENSE = {
  user: { id: 'u1', email: 'chalex@example.com', name: 'chalex' },
  license: {
    license_key: 'ZJ-F-ABC123',
    tier: 'free' as const,
    max_machines: 1,
    expires_at: '2036-01-01T00:00:00Z',
  },
};

const ACCOUNT_WITHOUT_LICENSE = {
  user: { id: 'u1', email: 'chalex@example.com', name: 'chalex' },
  license: null,
};

function createWrapper() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
}

describe('AgentDownloadPage [BEHAVIOR]', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // 默认：未登录 / 未拿到 license（避免 useQuery hang），具体 case 各自覆盖
    vi.mocked(accountApi.fetchAccountMe).mockResolvedValue(ACCOUNT_WITHOUT_LICENSE);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('只提供个人配置，不请求旧包清单或显示 Windows 启动命令', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected request'));
    render(<AgentDownloadPage />, { wrapper: createWrapper() });
    const link = await screen.findByRole('link', { name: /下载 Agent 配置/ });
    expect(link).toHaveAttribute('href', '/api/agent/install-pack/dotenv');
    expect(link).toHaveAttribute('download', '.env');
    expect(screen.queryByText(/Windows|\.bat|完整安装包/i)).not.toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('显示 macOS 源码启动指引', () => {
    render(<AgentDownloadPage />, { wrapper: createWrapper() });
    expect(screen.getByRole('heading', { name: /macOS/ })).toBeInTheDocument();
    expect(screen.getByText(/customer-start\.sh/)).toBeInTheDocument();
    expect(screen.getByText(/export ZENITHJOY_LICENSE/)).toBeInTheDocument();
  });

  it('已登录 + 有 license → 命令片段嵌入真 license_key（不再是占位）', async () => {
    vi.mocked(accountApi.fetchAccountMe).mockResolvedValue(ACCOUNT_WITH_LICENSE);
    render(<AgentDownloadPage />, { wrapper: createWrapper() });

    // 显示真 license（在 my-license 区域 + 嵌入命令）
    await waitFor(() => {
      expect(screen.getAllByText(/ZJ-F-ABC123/).length).toBeGreaterThanOrEqual(1);
    });
    // 占位字符串不应再单独出现
    expect(screen.queryByText(/ZJ-F-XXXXXX/)).not.toBeInTheDocument();
  });

  it('已登录 + 无 license → 显示占位 + 提示注册', async () => {
    vi.mocked(accountApi.fetchAccountMe).mockResolvedValue(ACCOUNT_WITHOUT_LICENSE);
    render(<AgentDownloadPage />, { wrapper: createWrapper() });

    // 命令片段中出现占位 ZJ-F-XXXXXX（让客户清晰知道要去哪拿）
    await waitFor(() => {
      expect(screen.getAllByText(/ZJ-F-XXXXXX/).length).toBeGreaterThanOrEqual(1);
    });
  });

  it('agent 已连接 → 状态显示"已连接"', async () => {
    // 需要有 license 才能启用 agent status query（enabled: !!effectiveLicense）
    vi.mocked(accountApi.fetchAccountMe).mockResolvedValue(ACCOUNT_WITH_LICENSE);
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        connected: true,
        agent_id: 'agent-uuid-1',
        hostname: 'mac-mini-01',
        version: '0.1.0',
        last_heartbeat_at: new Date().toISOString(),
      }),
    } as Response);
    render(<AgentDownloadPage />, { wrapper: createWrapper() });
    await waitFor(() => {
      expect(screen.getByText(/已连接/)).toBeInTheDocument();
    });
    expect(screen.getByText(/mac-mini-01/)).toBeInTheDocument();
  });

  it('离线状态取自当前账号的 Agent', async () => {
    vi.mocked(accountApi.fetchAccountMe).mockResolvedValue(ACCOUNT_WITH_LICENSE);
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify(STATUS_OFFLINE)));
    render(<AgentDownloadPage />, { wrapper: createWrapper() });
    await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/agent/me/status', {
      headers: { Authorization: 'Bearer ZJ-F-ABC123' },
    }));
    expect(await screen.findByText(/未连接/)).toBeInTheDocument();
  });
});
