import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';

test('旧 104 专用提供器不再参与运行时装配', () => {
  const removed = [
    'registered-activity/managed-dm-input.mjs', 'registered-activity/managed-dm-step.mjs',
    'registered-activity/managed-order-authority.mjs', 'registered-activity/managed-order-tools.mjs',
    'registered-activity/managed-send-evidence.mjs', 'registered-activity/managed-send-once.mjs',
    'registered-activity/managed-send-ui.py', 'registered-activity/order-read-tools.mjs',
    'registered-activity/outreach-approval-scope.mjs', 'registered-activity/outreach-day-read.mjs',
    'registered-activity/outreach-preflight-facts.mjs',
  ];
  const catalogFile = new URL('../registered-activity/capability-catalog.json', import.meta.url);
  const catalog = existsSync(catalogFile) ? JSON.parse(readFileSync(catalogFile)) : {providers: []};
  for (const file of removed) {
    assert.equal(existsSync(new URL(`../${file}`, import.meta.url)), false, file);
    assert.equal(catalog.providers.some(provider => provider.entry.endsWith('/' + file)), false, file);
  }
});
