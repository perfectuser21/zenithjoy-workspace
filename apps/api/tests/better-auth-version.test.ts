import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { expect, it } from 'vitest';

it('API 加载的 better-auth 包含 GHSA-q747-mqgr-4gh7 修复', () => {
  const entry = createRequire(import.meta.url).resolve('better-auth');
  const manifest = resolve(dirname(entry), '../package.json');
  const { name, version } = JSON.parse(readFileSync(manifest, 'utf8'));
  expect(name).toBe('better-auth');
  expect(version).toMatch(/^\d+\.\d+\.\d+$/);
  const [major, minor, patch] = version.split('.').map(Number);
  expect(major > 1 || (major === 1 && (minor > 7 || (minor === 7 && patch >= 16)))).toBe(true);
});
