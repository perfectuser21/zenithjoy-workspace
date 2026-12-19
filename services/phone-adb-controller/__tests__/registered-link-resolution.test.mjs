import assert from 'node:assert/strict';
import test from 'node:test';
import {createLinkResolutionTool} from '../registered-activity/link-resolution.mjs';

const policy = {entry_hosts: ['short.example.org'], redirect_hosts: ['view.example.org', 'short.example.org']};
const binding = {deadline_ms: Date.now() + 10000, link_policies: {collect: policy}};
const request = {kind: 'link_resolve', activityKey: 'collect', binding, args: ['https://short.example.org/abc']};
test('link resolution exposes only explicitly permitted HEAD redirects', async () => {
  const exchanges = [];
  const invoke = createLinkResolutionTool({async fetchHead(url, options) {
    exchanges.push([url.href, options.method, options.redirect]);
    return new Response(null,{status:302,headers:{location:'https://view.example.org/items/1'}});
  }});
  assert.deepEqual(await invoke(request), {
    input_url: 'https://short.example.org/abc', resolved_url: 'https://view.example.org/items/1',
    hops: ['https://view.example.org/items/1'],
  });
  assert.deepEqual(exchanges, [['https://short.example.org/abc','HEAD','manual']]);
  assert.equal((await invoke({...request, activityKey:'another_activity'})).resolved_url, 'https://view.example.org/items/1');
  await assert.rejects(invoke({...request, args:['https://other.example.org/abc']}), /link_host/);
  assert.equal(exchanges.length,2);
});

test('link resolution rejects ports, credentials, and unapproved redirects', async () => {
  const invoke=createLinkResolutionTool({
    fetchHead:async()=>new Response(null,{status:302,headers:{location:'https://untrusted.example.org/1'}}),
  });
  await assert.rejects(invoke({...request,args:['https://short.example.org:8443/abc']}),/link_host/);
  await assert.rejects(invoke({...request,args:['https://name:secret@short.example.org/abc']}),/link_host/);
  await assert.rejects(invoke(request),/link_host/);
});
