import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

test('controller shell sources parse with zsh and reject unbraced variables adjacent to CJK', () => {
  for (const name of ['douyin-phone-adb', 'refill-profile-links.sh']) {
    const path = fileURLToPath(new URL(`../${name}`, import.meta.url));
    const result = spawnSync('zsh', ['-n', path], { encoding: 'utf8', timeout: 5000 });
    assert.equal(result.error, undefined); assert.equal(result.status, 0, result.stderr);
  }
  for (const name of readdirSync(new URL('../', import.meta.url)).filter(name => name.endsWith('.sh'))) {
    const code = readFileSync(new URL(`../${name}`, import.meta.url), 'utf8').split('\n').filter(line => !line.trimStart().startsWith('#')).join('\n');
    assert.doesNotMatch(code, /\$[A-Za-z_][A-Za-z0-9_]*[一-鿿]/, `${name}: shell treats adjacent CJK as part of the variable`);
  }
});
test('wall push and report execute one isolated fake API/ADB cycle', () => {
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('./wall-smoke-harness.mjs', import.meta.url))], {
    env: process.env, encoding: 'utf8', timeout: 60000,
  });
  assert.equal(result.error, undefined); assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /wall-smoke-harness: OK/);
});
