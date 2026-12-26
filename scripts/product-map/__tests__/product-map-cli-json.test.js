import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createProductMapFixture } from './helpers/cli-fixture.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const passText = readFileSync(resolve(repoRoot, 'product-map/generated/product-map.json'), 'utf8');
const digest = JSON.parse(passText).digest;
const expectedText = `PASS: no drift — generated files match current product-map.yaml (digest: ${digest.slice(0, 8)}...)\n`;


function run(root, args = ['check', '--json']) {
  return spawnSync(process.execPath, ['scripts/product-map/cli.mjs', ...args], { cwd: root, encoding: 'utf8' });
}

function jsonResult(result, expectedStatus) {
  assert.equal(result.status, expectedStatus);
  assert.equal(result.stderr, '');
  const value = JSON.parse(result.stdout);
  assert.deepEqual(Object.keys(value).sort(), ['errors', 'ok']);
  assert.equal(typeof value.ok, 'boolean');
  assert.ok(Array.isArray(value.errors) && value.errors.every(error => typeof error === 'string'));
  return value;
}

async function withFixture(fn) {
  const root = createProductMapFixture();
  try { await fn(root); } finally { rmSync(root, { recursive: true, force: true }); }
}

test('成功时只输出 ok=true 与空 errors', () => withFixture(root => {
  assert.deepEqual(jsonResult(run(root), 0), { ok: true, errors: [] });
}));

test('缺少 product-map.json 时输出合法失败 JSON', () => withFixture(root => {
  unlinkSync(resolve(root, 'product-map/generated/product-map.json'));
  const value = jsonResult(run(root), 1);
  assert.equal(value.ok, false);
  assert.ok(value.errors.some(error => /does not exist/i.test(error)));
}));

test('不可解析 product-map.json 时输出具体错误 JSON', () => withFixture(root => {
  writeFileSync(resolve(root, 'product-map/generated/product-map.json'), '{broken', 'utf8');
  const value = jsonResult(run(root), 1);
  assert.equal(value.ok, false);
  assert.ok(value.errors.some(error => /json|parse|unexpected/i.test(error)));
}));

test('不带 --json 时成功 stdout 与既有文本逐字一致', () => withFixture(root => {
  const result = run(root, ['check']);
  assert.equal(result.status, 0);
  assert.equal(result.stderr, '');
  assert.equal(result.stdout, expectedText);
}));

test('多个检查问题分别进入 errors 且失败对象严格 keys', () => withFixture(root => {
  const jsonPath = resolve(root, 'product-map/generated/product-map.json');
  const generated = JSON.parse(readFileSync(jsonPath, 'utf8'));
  generated.digest = '0'.repeat(64);
  writeFileSync(jsonPath, `${JSON.stringify(generated, null, 2)}\n`);
  writeFileSync(resolve(root, 'product-map/generated/product-map.md'), '# wrong digest\n');
  const smokePath = generated.golden_paths.find(gp => gp.smoke_files?.length)?.smoke_files[0];
  rmSync(resolve(root, smokePath));
  const value = jsonResult(run(root), 1);
  assert.equal(value.ok, false);
  assert.ok(value.errors.length >= 3);
  assert.ok(value.errors.some(error => /digest|drift/i.test(error)));
  assert.ok(value.errors.some(error => /markdown|product-map\.md/i.test(error)));
  assert.ok(value.errors.some(error => /smoke/i.test(error)));
}));

test('既有 check 位置参数与新增 --json 选项并存', () => withFixture(root => {
  assert.deepEqual(jsonResult(run(root, ['check', '--json']), 0), { ok: true, errors: [] });
}));

// 0930 回归：主干活动契约（product-map/contracts/*.yaml）改了但 generated/contracts.json 没重生成时，
// 文本模式 check 报 drift 退 1，而 --json 模式漏了这项校验静默放行——两种模式必须校验同一组东西。
test('contracts.json 与当前契约哈希不符时 --json 也必须报 drift', () => withFixture(root => {
  const contractsPath = resolve(root, 'product-map/generated/contracts.json');
  const stale = JSON.parse(readFileSync(contractsPath, 'utf8'));
  stale.digest = '0'.repeat(64);
  writeFileSync(contractsPath, `${JSON.stringify(stale, null, 2)}\n`);
  const value = jsonResult(run(root), 1);
  assert.equal(value.ok, false);
  assert.ok(value.errors.some(error => /contracts\.json/.test(error)), JSON.stringify(value.errors));
  const text = run(root, ['check']);
  assert.equal(text.status, 1);
  assert.match(text.stderr, /contracts\.json/);
}));

test('同根 Commander 不能用同版本的过期正文或缺少 Git 原件的本地文件通过', () => withFixture(root => {
  const key = 'douyin_video_processing';
  const path = resolve(root, 'services/phone-adb-controller/commander/skills/wf-' + key + '/SKILL.md');
  const lock = resolve(root, '.skills-source.json');
  const pins = JSON.parse(readFileSync(resolve(root, 'product-map/workflow-skill-sources.json')));
  writeFileSync(lock, JSON.stringify({...JSON.parse(readFileSync(lock)), revision:pins[key]}));
  const pinned = readFileSync(path, 'utf8');
  assert.deepEqual(jsonResult(run(root), 0), {ok:true,errors:[]});
  writeFileSync(path, pinned + '\n同版本但不同正文。\n');
  assert.ok(jsonResult(run(root), 1).errors.some(error => error.includes(key) && error.includes('与固定源不一致')));
  writeFileSync(path, pinned);
  const cache = resolve(root, '.skills-source');
  unlinkSync(cache);
  mkdirSync(cache);
  assert.ok(jsonResult(run(root), 1).errors.some(error => error.includes(key) && error.includes('固定源不可读')));
}));
