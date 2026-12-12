import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
for(const file of ['wf-run.sh','plans/keyword_acquisition.plan','plans/benchmark_link_acquisition.plan'])
 test(`旧执行入口 ${file} 不存在`,()=>assert.equal(existsSync(join(root,file)),false));
