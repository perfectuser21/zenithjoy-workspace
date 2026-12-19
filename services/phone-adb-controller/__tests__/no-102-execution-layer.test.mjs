import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';

const old=['native-collection-business-cli.mjs','native-collection-business.mjs','native-collection-qualification.mjs',
  'native-collection-readback-cli.mjs','native-collection-readback.mjs'];
test('102 的执行与回读由 Agent 和通用工具完成，不保留专用执行器',()=>{
  for(const name of old) assert.equal(existsSync(new URL('../'+name,import.meta.url)),false,name);
});
