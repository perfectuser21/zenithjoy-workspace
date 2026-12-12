import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,realpathSync,rmSync,copyFileSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {installPreflightPg,preflightPgLockIdentity} from '../preflight-pg-dependencies.mjs';
import {loadActivityHostPg} from '../managed-pg-loader.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
test('通用 PG 加载器固定执行版本、依赖字节和依赖锁', async t => {
 const root=realpathSync(mkdtempSync(join(tmpdir(),'managed-pg-loader-')));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const names=['preflight-pg-dependencies.mjs','preflight-pg-lock.json'];
 for(const name of names)copyFileSync(new URL('../'+name,import.meta.url),join(root,name));
 const commit='a'.repeat(40);await installPreflightPg({runtimeRoot:root,sourceCommit:commit});
 const context={source_commit:commit,runtime_root:root,verification:{runtime_sha256:Object.fromEntries(names.map(name=>[name,sha(readFileSync(join(root,name)))])),pg:{deployment:{source_commit:commit},preflight_pg:preflightPgLockIdentity({runtimeRoot:root})}}};
 const {Pool}=await loadActivityHostPg(context);assert.equal(typeof Pool,'function');
 for(const mutate of [v=>v.verification.pg.preflight_pg.lock_sha256='b'.repeat(64),v=>v.verification.pg.deployment.source_commit='b'.repeat(40),v=>v.source_commit='b'.repeat(40),v=>v.verification.runtime_sha256[names[0]]='b'.repeat(64)]){
  const changed=structuredClone(context);mutate(changed);await assert.rejects(loadActivityHostPg(changed),/ACTIVITY_HOST_PG_|PREFLIGHT_PG_/);
 }
});
