import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';

const root=new URL('../',import.meta.url);
const retired=['kpi-gate.js','fetch-seen-videos.js','fetch-seen-titles.js','check-own-account.js','discovery-cleanup-readback.mjs','commander-model-receipt.mjs','push-videos.js','push-raw-comments.js','push-leads.js','judge-video.js','qualify-video.js','next-keywords.js','update-keyword-stats.js','official-skill-owner.mjs','comment-tier-lib.js','judge-video-lib.js','push-stats-lib.js','stats-line.js','keyword-enabled-lib.js','keyword-stats-lib.js','next-outreach-lib.js','registered-activity/outreach-day-read.mjs','update-profile-links.js','lead-fields-lib.js','qualification-agent-decision.mjs','qualification-handoff.mjs','leadgen-authorization-intent.mjs','comment-compose-rows.py','judge-jev.js','registered-activity/adapter.mjs','registered-activity/activity-output.mjs','registered-activity/invoke.mjs','registered-activity/tools.txt','queued-comment-history.js','registered-activity/workflow-activity-check.mjs','registered-activity/workflow-capabilities.mjs','registered-activity/workflow-resources.mjs','registered-activity/douyin-observation.mjs','registered-activity/douyin-observation.py','registered-activity/video-coverage.mjs','registered-activity/visual-checker.mjs','registered-activity/visual-comment-evidence.mjs','registered-activity/visual-comment-fields.mjs','registered-activity/visual-dm-fields.mjs','registered-activity/visual-observation.mjs','registered-activity/visual-self-tab.mjs','registered-activity/visual-video-evidence.mjs'];
test('旧获客批处理执行脚本及部署引用已移除',()=>{
 const deploy=readFileSync(new URL('deploy.sh',root),'utf8');
 for(const name of retired){
  assert.equal(existsSync(new URL(name,root)),false,`${name} 仍可执行`);
  assert.doesNotMatch(deploy,new RegExp('(^|[\\s(])'+name.replaceAll('.','\\.')+'([\\s)]|$)','m'),`${name} 仍被部署`);
 }
});

test('旧专用目录及子进程分支不再存在',()=>{
 for(const file of ['registered-activity/capability-catalog.json','registered-activity/company-tools.mjs','registered-activity/outreach-approval-scope.mjs','registered-activity/qualification-budget.mjs','registered-activity/visual-recipient-key.mjs','registered-activity/workflow-verifier.mjs']) {
  assert.equal(existsSync(new URL(file,root)),false,`${file} 仍存在`);
 }
 const handoff=readFileSync(new URL('commander/wf-agent-handoff.py',root),'utf8');
 assert.doesNotMatch(handoff,/leadgen-activity-v1|official-child-v1/);
});

test('通用 PG 依赖不再提供 103 专用评分入口',async()=>{
 const pg=await import('../preflight-pg-dependencies.mjs');
 for(const name of ['verifyScoringPg','prepareFrozenScoringPg','loadScoringPg'])assert.equal(Object.hasOwn(pg,name),false,name);
 assert.equal(typeof pg.loadPreflightPg,'function');
 assert.equal(typeof pg.verifyPreflightPg,'function');
});

test('桌面包名解析留在通用原语且没有忽略非桌面窗口',async()=>{
 const {DESKTOP_PACKAGES_PYTHON}=await import('../desktop-packages-parser.mjs');
 const {spawnSync}=await import('node:child_process');
 const run=xml=>spawnSync('/usr/bin/python3',['-I','-S','-c',DESKTOP_PACKAGES_PYTHON,'com.example.launcher'],{input:xml,encoding:'utf8'});
 const result=run('<hierarchy><node package="com.example.launcher"/><node package="com.foreign.app"/></hierarchy>');
 assert.equal(result.status,0,result.stderr);assert.deepEqual(JSON.parse(result.stdout),['com.example.launcher','com.foreign.app']);
});
