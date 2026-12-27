import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createContractsFixture } from './helpers/cli-fixture.js';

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
  const root = createContractsFixture();
  try { await fn(root); } finally { rmSync(root, { recursive: true, force: true }); }
}

test('仅凭工作流合同和技能锁生成并检查 contracts.json', () => withFixture(root => {
  const generated = resolve(root, 'product-map/generated');
  const expected = readFileSync(resolve(generated, 'contracts.json'), 'utf8');
  rmSync(generated, { recursive: true });
  const missing = jsonResult(run(root), 1);
  assert.equal(missing.ok, false);
  assert.match(missing.errors.join(' '), /contracts\.json/);
  for (const command of ['validate', 'generate', 'check']) {
    const result = run(root, [command]);
    assert.equal(result.status, 0, result.stderr);
  }
  assert.deepEqual(readdirSync(generated), ['contracts.json']);
  assert.equal(readFileSync(resolve(generated, 'contracts.json'), 'utf8'), expected);
  assert.deepEqual(jsonResult(run(root), 0), { ok: true, errors: [] });
}));

test('合同违反 schema 时拒绝生成和检查，保留既有文件', () => withFixture(root => {
  const path = resolve(root, 'product-map/generated/contracts.json');
  const original = readFileSync(path, 'utf8');
  writeFileSync(resolve(root, 'product-map/contracts/douyin_video_processing.yaml'), 'capability: douyin_video_processing\n');
  for (const command of ['validate', 'generate', 'check']) {
    const result = run(root, [command]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /douyin_video_processing: schema/);
  }
  assert.equal(readFileSync(path, 'utf8'), original);
  const value = jsonResult(run(root), 1);
  assert.equal(value.ok, false);
  assert.match(value.errors.join(' '), /douyin_video_processing: schema/);
}));

test('无法解析合同 YAML 时也输出合法失败 JSON', () => withFixture(root => {
  writeFileSync(resolve(root, 'product-map/contracts/douyin_video_processing.yaml'), '{broken');
  const value = jsonResult(run(root), 1);
  assert.equal(value.ok, false);
  assert.ok(value.errors.length);
}));

test('contracts.json 与当前契约哈希不符时 --json 也必须报 drift', () => withFixture(root => {
  const contractsPath = resolve(root, 'product-map/generated/contracts.json');
  const stale = JSON.parse(readFileSync(contractsPath, 'utf8'));
  stale.capabilities.douyin_video_processing.sha256 = '0'.repeat(64);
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
