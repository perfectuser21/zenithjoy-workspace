import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import test from 'node:test';
import { runBusinessRequest } from '../native-business-dispatch.mjs';

test('通用入口不再分发或打包 101、103、104 专属执行模块',()=>{
  for(const name of ['native-discovery-business.mjs','native-discovery-evidence.mjs',
    'native-scoring-business.mjs','native-outreach-business.mjs',
    'native-outreach-action-port.mjs','native-outreach-sender.py']) {
    assert.equal(existsSync(new URL('../'+name,import.meta.url)),false,name);
    assert.equal(readFileSync(new URL('../native-business-cli.mjs',import.meta.url),'utf8').includes(name),false,name);
  }
});

const principal = {task_id:'task', run_id:'run', machine_id:'mac', tenant_id:'tenant'};
for (const workflow of ['douyin_video_discovery', 'douyin_video_processing', 'douyin_comment_scoring', 'douyin_lead_outreach']) {
  test(`${workflow} 不调用预制业务执行器`, async () => {
    let calls=0;
    const legacy=async()=>{calls++;return {executed:true};};
    const deps={readScope:async()=>({workflow, resource:{context:{}}, deadline:Date.now()+10000}),
      live:async()=>{},connect:async()=>({end:async()=>{}}),
      handlers:new Map([[workflow,{perform:legacy, read:legacy}]]),collection:{perform:legacy,read:legacy}};
    await assert.rejects(runBusinessRequest({principal,request:{operation:'legacy_execute',input:{}}},deps),/LEGACY_OPERATION/);
    assert.equal(calls,0);
  });
}
