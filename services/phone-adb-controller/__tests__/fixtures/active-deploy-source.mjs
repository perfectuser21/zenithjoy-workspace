import assert from 'node:assert/strict';
import {retiredRuntimeFiles} from '../../deployment-protocol.mjs';

// 只排除一份纯数据、逐项匹配协议的禁用清单，所有可执行内容仍须扫描。
export function activeDeploySource(source) {
 const blocks=[...source.matchAll(/^V2_RETIRED_FILES=\(\n([a-zA-Z0-9_./ \n-]+)\n\)$/gm)];
 assert.equal(blocks.length,1);
 assert.deepEqual(blocks[0][1].trim().split(/\s+/).sort(),[...retiredRuntimeFiles].sort());
 return source.replace(blocks[0][0],'');
}
