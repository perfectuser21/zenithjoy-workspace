import { vi } from 'vitest';

// 单元测试替换会话提供方，组织与角色仍由真实中间件按成员表解析。
export const auth = {
  api: {
    getSession: vi.fn(async ({ headers }: { headers: Headers }) => {
      const id = headers.get('cookie')?.match(/(?:^|;\s*)fixture-user=([^;]+)/)?.[1];
      return id ? { user: { id }, session: { token: 'fixture', activeOrg: null } } : null;
    }),
  },
};
export const AUTH_TRUSTED_ORIGINS: string[] = [];
