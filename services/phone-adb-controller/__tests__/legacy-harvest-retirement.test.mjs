import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';

const root=join(dirname(fileURLToPath(import.meta.url)),'..');
for(const entry of [
  'batch2.sh','harvest-keyword.sh','harvest-keyword-lib.sh','harvest-cron.sh',
  'harvest-fallback.sh','discover-keyword.sh','discovery-v2-lib.sh',
  'plans/keyword_acquisition.plan','plans/benchmark_link_acquisition.plan',
]) test(`旧业务执行入口 ${entry} 已物理删除`,()=>{
  assert.equal(existsSync(join(root,entry)),false,entry);
});
for(const entry of ['douyin-phone-adb','brain-lock.sh','maintenance-install-window.py'])
 test(`通用设备能力 ${entry} 继续保留`,()=>assert.equal(existsSync(join(root,entry)),true,entry));
