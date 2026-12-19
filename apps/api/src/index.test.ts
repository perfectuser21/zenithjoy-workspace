import { readFileSync } from 'node:fs';
import type { Pool } from 'pg';
import { expect, it, vi } from 'vitest';
import { assertActiveOrgDimensionReady } from './startup/single-org-selfcheck';

it('多组织员工存在时，监听端口前必须先确认会话可保存组织', async () => {
  const main = readFileSync(new URL('./index.ts', import.meta.url), 'utf8');
  expect(main).toMatch(/await assertActiveOrgDimensionReady\(pool\);[\s\S]*?process\.exit\(1\);[\s\S]*?server\.listen\(/);
  const query = vi.fn()
    .mockResolvedValueOnce({ rows: [{ feishu_user_id: 'member', org_count: 2 }] })
    .mockResolvedValueOnce({ rows: [] });
  await expect(assertActiveOrgDimensionReady({ query } as unknown as Pool)).rejects.toThrow(/A12-DIMENSION-MISSING/);
  expect(query).toHaveBeenCalledTimes(2);
});
