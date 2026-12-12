import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';

const root=new URL('../',import.meta.url);
const retired=['push-videos.js','push-raw-comments.js','push-leads.js','judge-video.js','qualify-video.js','next-keywords.js','update-keyword-stats.js','official-skill-owner.mjs','comment-tier-lib.js','judge-video-lib.js','push-stats-lib.js','stats-line.js','keyword-enabled-lib.js','keyword-stats-lib.js','next-outreach-lib.js','registered-activity/outreach-day-read.mjs','update-profile-links.js','lead-fields-lib.js','qualification-agent-decision.mjs','qualification-handoff.mjs','leadgen-authorization-intent.mjs','comment-compose-rows.py','registered-activity/adapter.mjs','registered-activity/activity-output.mjs','registered-activity/invoke.mjs','registered-activity/tools.txt','queued-comment-history.js','registered-activity/workflow-activity-check.mjs','registered-activity/workflow-capabilities.mjs','registered-activity/workflow-resources.mjs','registered-activity/douyin-observation.mjs','registered-activity/douyin-observation.py','registered-activity/video-coverage.mjs','registered-activity/visual-checker.mjs','registered-activity/visual-comment-evidence.mjs','registered-activity/visual-comment-fields.mjs','registered-activity/visual-dm-fields.mjs','registered-activity/visual-observation.mjs','registered-activity/visual-self-tab.mjs','registered-activity/visual-video-evidence.mjs'];
test('旧获客批处理执行脚本及部署引用已移除',()=>{
 const deploy=readFileSync(new URL('deploy.sh',root),'utf8');
 for(const name of retired){
  assert.equal(existsSync(new URL(name,root)),false,`${name} 仍可执行`);
  assert.doesNotMatch(deploy,new RegExp('(^|[\\s(])'+name.replaceAll('.','\\.')+'([\\s)]|$)','m'),`${name} 仍被部署`);
 }
});
