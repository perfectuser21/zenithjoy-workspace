import { it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

it('API 镜像各构建阶段均不依赖生成的产品地图', () => {
  const dockerfile = readFileSync(new URL('../../../Dockerfile', import.meta.url), 'utf8');
  expect(dockerfile).not.toMatch(/^\s*(?:ADD|COPY)\b.*product-map/im);
});
