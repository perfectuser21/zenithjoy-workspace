import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { affected, changes } from '../../pstack-delivery.mjs';

const root = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url)));
const both = ['api', 'dashboard'];
const tools = { 'product-map:check': 'node scripts/product-map/cli.mjs check' };
const manifest = scripts => JSON.stringify({ scripts });

function fixture(t) {
  const previous = process.cwd();
  const repo = mkdtempSync(join(tmpdir(), 'offline-impact-'));
  process.chdir(repo);
  t.after(() => {
    process.chdir(previous);
    rmSync(repo, { recursive: true, force: true });
  });
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'cp-01010000-impact');
  return files => {
    for (const [name, content] of Object.entries(files)) {
      mkdirSync(dirname(name), { recursive: true });
      writeFileSync(name, content);
    }
    git('add', '.');
    git('-c', 'user.name=fixture', '-c', 'user.email=test@example.org', 'commit', '-qm', 'fixture');
    return git('rev-parse', 'HEAD');
  };
}

test('实际清单离线命令的增删改以提交内容为准，保留整段推送的应用变化', t => {
  const commit = fixture(t);
  const start = commit({ 'package.json': JSON.stringify(root, null, 2) });
  const scripts = { ...root.scripts, ...tools, 'leadgen:methods:write': 'node offline.mjs' };
  delete scripts['test:product-map'];
  const edit = commit({ 'package.json': JSON.stringify({ ...root, scripts }) });
  const api = commit({ 'apps/api/main.ts': 'api' });
  const dashboard = commit({ 'apps/dashboard/main.ts': 'dashboard' });
  writeFileSync('package.json', 'broken');
  assert.deepEqual(affected(['package.json']), both);
  assert.deepEqual(changes(edit), []);
  assert.deepEqual(changes(api, start), ['api']);
  assert.deepEqual(changes(dashboard, start, { push: true }), both);
  assert.deepEqual(changes(dashboard), ['dashboard']);
  assert.throws(() => changes(dashboard, start.slice(0, 7)));
  assert.throws(() => changes(start, dashboard));
  assert.throws(() => changes(start, start));
  assert.throws(() => changes('HEAD'));
});

test('构建、生命周期、依赖、异常清单、未知脚本和锁文件保留双端部署', t => {
  const commit = fixture(t);
  const base = commit({ 'package.json': manifest({}) });
  for (const content of [
    ...['build', 'prebuild', 'postinstall', 'prepare', 'start', 'test', 'product-map:build', 'other']
      .map(key => manifest({ ...tools, [key]: 'node other' })),
    JSON.stringify({ scripts: tools, dependencies: { foo: '1' } }),
    manifest({ 'product-map:check': null }),
    '{"scripts":{},"scripts":{"product-map:check":"offline"}}',
    '{"scripts":{"product-map:check":"one","product-map:check":"two"}}',
    '{',
  ]) assert.deepEqual(changes(commit({ 'package.json': content }), base), both, content);
  assert.deepEqual(changes(commit({ 'package.json': manifest(tools), 'package-lock.json': '{}' }), base), both);
  unlinkSync('package.json');
  symlinkSync('other.json', 'package.json');
  assert.deepEqual(changes(commit({}), base), both);
});

test('间接调用离线命令的构建脚本保留部署，纯文档遵守原有推送范围', t => {
  const commit = fixture(t);
  const build = 'npm run product-map:check';
  const base = commit({ 'package.json': manifest({ build }) });
  const edit = commit({ 'package.json': manifest({ build, ...tools }) });
  assert.deepEqual(changes(edit, base), both);
  const app = commit({ 'package.json': manifest({}), 'apps/api/package.json': manifest({ build }) });
  assert.deepEqual(changes(commit({ 'package.json': manifest(tools) }), app), both);
  const docs = commit({ 'apps/api/README.md': '', 'apps/dashboard/main.test.ts': '' });
  assert.deepEqual(changes(docs), []);
  assert.deepEqual(changes(docs, undefined, { push: true }), both);
});

for (const [target, name] of [['api', 'deploy-staging-hk'], ['dashboard', 'deploy-dashboard-staging']]) {
  test(target + ' 只有新增只读预检且部署内容未变时才排除工作流', t => {
    const path = '.github/workflows/' + name + '.yml';
    const routed = readFileSync(new URL('../../../' + path, import.meta.url), 'utf8');
    const original = routed.replace('  queue: max\n', '').replace(/  staging-impact:\n[\s\S]*?(?=  deploy-staging-)/, '')
      .replace('    needs: staging-impact\n', '').replace(" && needs.staging-impact.outputs.deploy != 'false'", '');
    const commit = fixture(t);
    const before = commit({ [path]: original });
    const head = commit({ [path]: routed });
    assert.deepEqual(changes(head, before), []);
    assert.deepEqual(changes(head, before, { push: true }), []);
    for (const source of [
      routed.replace('queue: max', 'queue: single'),
      routed.replace('creative-canvas-staging', 'another-environment'),
      routed.replace('fetch-depth: 0', 'fetch-depth: 1'),
      routed.replace('contents: read', 'contents: write'),
      routed.replace('plan ' + target, 'plan other'),
      original,
    ]) {
      const after = commit({ [path]: source });
      assert.deepEqual(changes(after), [target]);
      if (source !== original) assert.deepEqual(changes(after, before), [target]);
    }
  });
}

test('构建脚本间接引用的命令不属于离线变更', t => {
  const commit = fixture(t);
  const before = commit({
    'package.json': manifest(tools),
    'apps/api/package.json': manifest({ build: 'tsc && bash scripts/write-build-info.sh' }),
    'apps/api/scripts/write-build-info.sh': 'npm --prefix ../.. run product-map:check',
  });
  const after = commit({ 'package.json': manifest({}) });
  assert.deepEqual(changes(after, before), both);
  assert.deepEqual(changes(after, before, { push: true }), both);
});

test('按目标提交回放旧 API 触发范围，移除后只计算实际构建输入', t => {
  const commit = fixture(t);
  const workflow = '.github/workflows/deploy-staging-hk.yml';
  const map = 'product-map/generated/product-map.json';
  const docs = 'product-map/generated/product-map.md';
  const current = readFileSync(new URL('../../../' + workflow, import.meta.url), 'utf8');
  const previous = current.replace('    paths:\n', "    paths:\n      - 'product-map/generated/**'\n");
  commit({ [workflow]: previous });
  const archived = commit({ [map]: '{}', [docs]: 'old' });
  const switched = commit({ [workflow]: current });
  const next = commit({ [map]: '[]', [docs]: 'new' });
  const mixed = commit({ 'apps/dashboard/src/App.tsx': 'app', [docs]: 'edited' });
  assert.deepEqual(changes(archived), ['api']);
  assert.deepEqual(changes(switched), ['api']);
  assert.deepEqual(changes(next), []);
  assert.deepEqual(changes(next, switched, { push: true }), []);
  assert.deepEqual(changes(mixed, switched, { push: true }), ['dashboard']);
  assert.deepEqual(changes(commit({ 'apps/api/src/index.ts': 'api' }), switched, { push: true }), both);
  assert.deepEqual(affected([map, 'product-map/workflow-skill-sources.json']), ['phone']);
});
