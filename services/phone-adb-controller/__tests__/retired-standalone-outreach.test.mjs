import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {handleRpc} from '../leadgen-rpc.mjs';

test('旧四流程 standalone 入口及 104 业务工具不再发布', () => {
  const removed = ['standalone-outreach-tools.mjs', 'standalone-skill-runtime.mjs', 'public-domain-profile.mjs'];
  for (const name of removed) assert.equal(existsSync(new URL(`../${name}`, import.meta.url)), false, name);
  for (const file of ['leadgen-client.mjs', 'leadgen-rpc.mjs', 'deploy.sh']) {
    const content = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    for (const name of removed) assert.equal(content.includes(name), false, `${file}: ${name}`);
  }
});

test('拒绝已退役受管请求，不降级到普通订单', async () => {
  await assert.rejects(handleRpc({kind:'outreach', managed_outreach:{}, source:{}},
    {verify:()=>{}, pool:{}}), /RPC_OUTREACH_RELAY_SCOPE/);
});

test('保留普通订单和话术调用，不访问外部服务', async t => {
  const orders = createRequire(import.meta.url)('../leadgen-outreach-orders.js');
  const deps = {verify:()=>{}, pool:{}};
  for (const [kind, method] of [['outreach','outreachRequest'],['outreach_policy','outreachPolicy']]) {
    const packet = {kind, source:{commit:'a'.repeat(40)}, request:{op:'claim_outreach'}};
    t.mock.method(orders, method, async (input, options) => {
      assert.equal(input, kind==='outreach' ? packet.request : packet);
      assert.equal(options.pool, deps.pool);
      if (kind==='outreach') assert.equal(options.sourceCommit, packet.source.commit);
      return kind;
    });
    assert.deepEqual(await handleRpc(packet, deps), {ok:true,result:kind});
  }
});
