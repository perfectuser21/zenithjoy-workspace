import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import type { AgentStatus } from '../api/walking-skeleton-1.api';
import { fetchAccountMe } from '../api/account.api';

const LICENSE_PLACEHOLDER = 'ZJ-F-XXXXXX';

export default function AgentDownloadPage() {
  // Read cached license from localStorage synchronously on mount (for returning users).
  // This avoids a 401 on first render while fetchAccountMe is still in-flight.
  const [cachedLicense] = useState<string>(() => {
    try {
      return typeof window !== 'undefined' ? (window.localStorage.getItem('zj_license') || '') : '';
    } catch { return ''; }
  });

  const accountQuery = useQuery({
    queryKey: ['ws1', 'account-me'],
    queryFn: fetchAccountMe,
    retry: false,
    staleTime: 30_000,
  });

  // 优先用真 license（注册即建 free license），未拿到回退 localStorage 缓存值
  const realLicense = accountQuery.data?.license?.license_key;
  const effectiveLicense = realLicense || cachedLicense;

  // Persist license to localStorage for future page loads.
  useEffect(() => {
    if (realLicense) {
      try { window.localStorage.setItem('zj_license', realLicense); } catch { /* ignore */ }
    }
  }, [realLicense]);

  // Agent status: use effectiveLicense directly in queryFn (avoids localStorage timing race).
  // Query key includes effectiveLicense so a fresh fetch fires when license becomes available.
  const { data, isLoading } = useQuery({
    queryKey: ['ws1', 'agent-status', effectiveLicense],
    queryFn: async (): Promise<AgentStatus> => {
      const res = await fetch('/api/agent/me/status', {
        headers: { Authorization: `Bearer ${effectiveLicense}` },
      });
      if (!res.ok) {
        const json = await res.json().catch(() => ({})) as { error?: { message?: string } };
        throw new Error(`HTTP_${res.status}: ${json.error?.message ?? res.statusText}`);
      }
      return res.json() as Promise<AgentStatus>;
    },
    refetchInterval: 10_000,
    enabled: !!effectiveLicense,
    retry: false,
  });

  const connected = !!data?.connected;
  const license = realLicense ?? LICENSE_PLACEHOLDER;

  return (
    <div style={{ padding: 24, maxWidth: 720 }}>
      <h1 style={{ fontSize: 22, fontWeight: 600, marginBottom: 16 }}>
        ZenithJoy Agent · 客户端
      </h1>

      {/* ===== 我的 License（注册即建 free 1 装机配额）===== */}
      <section
        style={{
          padding: 16,
          border: '1px solid #fde68a',
          borderRadius: 8,
          marginBottom: 16,
          background: '#fffbeb',
        }}
      >
        <div style={{ fontSize: 13, color: '#92400e', marginBottom: 6 }}>
          你的 License（启动 Agent 时需要）
        </div>
        <code
          style={{
            display: 'inline-block',
            fontSize: 16,
            fontWeight: 600,
            color: '#78350f',
            background: '#fff',
            padding: '4px 10px',
            borderRadius: 4,
            border: '1px solid #fde68a',
          }}
        >
          {license}
        </code>
        {!realLicense && (
          <div style={{ fontSize: 12, color: '#b45309', marginTop: 6 }}>
            未检测到你的 license。请先{' '}
            <a href="/signup" style={{ color: '#2563eb' }}>
              注册账号
            </a>
            ；注册成功后会自动建一个 free license（1 台 Agent 试用）。
          </div>
        )}
      </section>

      <section style={{ marginBottom: 24 }}>
        <h2 style={{ fontSize: 16, fontWeight: 600 }}>个人配置</h2>
        <p>将下载的 .env 复制到 Agent 目录。文件包含你的 License，请勿分享。</p>
        <a href="/api/agent/install-pack/dotenv" download=".env" style={{ color: '#2563eb' }}>
          下载 Agent 配置（.env）
        </a>
      </section>

      <section
        style={{
          padding: 20,
          border: '1px solid #e5e7eb',
          borderRadius: 8,
          marginBottom: 24,
          background: '#fafafa',
        }}
      >
        <h2 style={{ fontSize: 15, fontWeight: 500, marginBottom: 12, color: '#6b7280' }}>
          macOS 源码启动
        </h2>
        <ol style={{ paddingLeft: 20, lineHeight: 1.8, color: '#6b7280', fontSize: 13 }}>
          <li>
            在源码目录 <code>services/agent</code> 运行 <code>npm ci --workspaces=false</code>。
          </li>
          <li>
            启动脚本默认连接生产环境并启用真实发布。请在确认授权和目标环境后运行。
            <pre
              style={{
                background: '#f3f4f6',
                padding: 10,
                borderRadius: 4,
                marginTop: 6,
                fontSize: 13,
                overflowX: 'auto',
                color: '#374151',
              }}
            >
{`export ZENITHJOY_LICENSE=${license}
bash scripts/customer-start.sh`}
            </pre>
          </li>
        </ol>
      </section>

      {/* ===== 状态徽标 ===== */}
      <section
        style={{
          padding: 20,
          border: '1px solid #e5e7eb',
          borderRadius: 8,
          background: '#fff',
        }}
      >
        <h2 style={{ fontSize: 16, fontWeight: 600, marginBottom: 12 }}>
          连接状态
        </h2>
        {isLoading ? (
          <div style={{ color: '#9ca3af' }}>检查中…</div>
        ) : connected ? (
          <div>
            <span
              style={{
                display: 'inline-block',
                padding: '4px 10px',
                background: '#10b981',
                color: '#fff',
                borderRadius: 999,
                fontSize: 13,
              }}
            >
              ● 已连接
            </span>
            <div style={{ marginTop: 12, fontSize: 14, color: '#374151' }}>
              <div>主机：{data?.hostname ?? '—'}</div>
              <div>版本：{data?.version ?? '—'}</div>
              <div>
                上次心跳：
                {data?.last_heartbeat_at
                  ? new Date(data.last_heartbeat_at).toLocaleString('zh-CN')
                  : '—'}
              </div>
            </div>
          </div>
        ) : (
          <div>
            <span
              style={{
                display: 'inline-block',
                padding: '4px 10px',
                background: '#9ca3af',
                color: '#fff',
                borderRadius: 999,
                fontSize: 13,
              }}
            >
              ● 未连接
            </span>
            <div
              style={{ marginTop: 12, fontSize: 14, color: '#6b7280' }}
            >
              请先下载 Agent 并启动。每 10 秒自动刷新一次状态。
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
