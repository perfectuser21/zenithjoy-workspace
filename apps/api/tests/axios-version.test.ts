import axios from 'axios';
import { expect, it } from 'vitest';

it('API 加载的 axios 包含 GHSA-26pv-57r2-4g6r 修复', () => {
  expect(axios.VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  const [major, minor] = axios.VERSION.split('.').map(Number);
  expect(major > 1 || (major === 1 && minor >= 22)).toBe(true);
});
