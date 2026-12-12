import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {execFileSync} from 'node:child_process';

test('实际双机发行清单不包含旧四流程专用执行器或预写手机业务动作',()=>{
 const source=readFileSync(new URL('../deploy.sh',import.meta.url),'utf8');
 const begin=source.indexOf('MMV_JS_FILES=('),end=source.indexOf('# 在任何SSH前',begin);
 assert.ok(begin>=0&&end>begin,'找不到发行数组，不能假绿');
 const shell=source.slice(begin,end)+`\nprintf '%s\\n' "\${MMV_RUNTIME_FILES[@]}" "\${DEVICE_NODE_FILES[@]}" "\${DEVICE_CTL_FILES[@]}" "\${DEVICE_SH_FILES[@]}" "\${DEVICE_RPC_PROBE_FILES[@]}" "\${DEVICE_PLAN_FILES[@]}"\n`;
 const files=execFileSync('/bin/bash',['-c',shell],{encoding:'utf8'}).split('\n').filter(Boolean);
 assert.ok(files.includes('adb-existing-route.py'),'通用设备路由必须仍在实际包内');
 const retired=[
  'leadgen-run.sh','leadgen-workflow.mjs','leadgen-handlers.mjs','leadgen-rpc.mjs','leadgen-client.mjs',
  'native-collection-business.mjs','native-discovery-business.mjs','native-scoring-business.mjs','native-outreach-business.mjs',
  'native-phone-search-macros.mjs','native-phone-link-macros.mjs','profile-card-link.sh','sort-comments.js','judge-video.js',
  'activity-native-facts.mjs','outreach-tick.sh',
  ...['douyin_video_discovery','douyin_video_processing','douyin_comment_scoring','douyin_lead_outreach'].flatMap(name=>[`plans/${name}.plan`,`plans/${name}.steps.json`]),
 ];
 assert.deepEqual(files.filter(path=>retired.includes(path)),[], '旧业务实现不可进入发行包');
});

test('104 预制私信回执解析器不存在',()=>{
 assert.equal(existsSync(new URL('../activity-native-facts.mjs',import.meta.url)),false);
});
