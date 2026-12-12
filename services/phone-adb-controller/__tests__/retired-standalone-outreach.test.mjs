import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';

test('旧四流程 standalone 入口及 104 业务工具不再发布', () => {
  const removed = ['standalone-outreach-tools.mjs', 'standalone-skill-runtime.mjs', 'public-domain-profile.mjs'];
  for (const name of removed) assert.equal(existsSync(new URL(`../${name}`, import.meta.url)), false, name);
  for (const file of ['leadgen-client.mjs', 'leadgen-rpc.mjs', 'deploy.sh']) {
    const content = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    for (const name of removed) assert.equal(content.includes(name), false, `${file}: ${name}`);
  }
});
