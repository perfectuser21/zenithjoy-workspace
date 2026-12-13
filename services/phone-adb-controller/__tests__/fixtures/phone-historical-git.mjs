import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdirSync,readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';

// Git objects retain the commit→tree→blob chain, including the original commit bytes.
export function installHistoricalObjects(root) {
 const archive=readFileSync(new URL('./phone-registry-recovery-git-objects.json.gz',import.meta.url));
 assert.equal(createHash('sha256').update(archive).digest('hex'),'4ff441fb8213f0135a6bda72f7f3f6fc04d747e04888fee92df9ad7bda6a62e9');
 const objects=JSON.parse(gunzipSync(archive));
 mkdirSync(root,{recursive:true});
 execFileSync('git',['init','-q',root]);
 for(const [sha,object] of Object.entries(objects)) {
  assert.match(sha,/^[0-9a-f]{40}$/);
  assert.ok(['commit','tree','blob'].includes(object.type));
  const bytes=Buffer.from(object.data,'base64');
  const header=Buffer.from(`${object.type} ${bytes.length}\0`);
  assert.equal(createHash('sha1').update(header).update(bytes).digest('hex'),sha);
  assert.equal(execFileSync('git',['-C',root,'hash-object','-w','-t',object.type,'--stdin'],{input:bytes}).toString().trim(),sha);
 }
}
