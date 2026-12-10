import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { copyFileSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installPreflightPg, preflightPgLockIdentity } from '../../phone-adb-controller/preflight-pg-dependencies.mjs';
import { verifyWorkflowDelivery } from '../../phone-adb-controller/registered-activity/business-readback-verifier.mjs';

const controller = new URL('../../phone-adb-controller/', import.meta.url);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

async function launch(input, env, entry) {
  const cli = fileURLToPath(new URL(entry, controller));
  const processHandle = spawn(process.execPath, [cli], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  const done = once(processHandle, 'close');
  let output = '';
  processHandle.stdout.setEncoding('utf8').on('data', chunk => { output += chunk; });
  processHandle.stdin.end(JSON.stringify(input));
  const [code] = await done;
  return { code, output };
}

export async function checkReadbackCommand({ dir, ctx, task, principal, commentId, videoId }) {
  const root = realpathSync(dir), runtime = join(root, 'runtime'), secret = join(root, 'database.json');
  mkdirSync(runtime, { mode: 0o700 });
  const runtime_sha256 = {};
  for (const name of ['preflight-pg-dependencies.mjs', 'preflight-pg-lock.json']) {
    copyFileSync(new URL(name, controller), join(runtime, name));
    runtime_sha256[name] = hash(readFileSync(join(runtime, name)));
  }
  const source_commit = 'a'.repeat(40);
  const archiveDir=process.env.QA_PG_TARBALLS_DIR;
  const lock=JSON.parse(readFileSync(join(runtime,'preflight-pg-lock.json'),'utf8'));
  const tarballs=archiveDir && new Map(lock.packages.map(({name})=>[name,readFileSync(join(archiveDir,name+'.tgz'))]));
  await installPreflightPg({ runtimeRoot: runtime, sourceCommit: source_commit, tarballs });
  writeFileSync(secret, JSON.stringify({ DATABASE_URL: 'postgresql://native_test@localhost/zenithjoy?host=' + encodeURIComponent(root) }), { mode: 0o600 });
  const context = { ...ctx, credentials: { database: secret }, source_commit, runtime_root: runtime,
    verification: { ...ctx.verification, runtime_sha256, pg: { deployment: { source_commit }, preflight_pg: preflightPgLockIdentity({runtimeRoot:runtime}) } } };
  const config = JSON.stringify({ machine_id: principal.machine_id, bindings: { fixture: { allowed_workflows: ['102'], context } } });
  const filename = join(root, 'host-config.json');
  writeFileSync(filename, config, { mode: 0o600 });
  let reads = 0;
  const brain = createServer((req, res) => {
    if (req.method !== 'GET' || req.url !== '/api/brain/tasks/' + task.id) return res.writeHead(404).end();
    reads++;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(task));
  });
  brain.listen(0, '127.0.0.1');
  await once(brain, 'listening');
  try {
    const env = { BRAIN_URL: 'http://127.0.0.1:' + brain.address().port, LEADGEN_HOST_CONFIG: filename, LEADGEN_HOST_CONFIG_SHA256: hash(config) };
    const result = {task_id:principal.task_id, run_id:principal.run_id, status:'completed'};
    const original = await launch({principal}, env, 'native-collection-readback-cli.mjs');
    assert.equal(original.code, 0);
    assert.equal(reads, 2);
    const ok = await launch({principal}, env, 'native-business-readback-cli.mjs');
    assert.deepEqual(ok, original);
    assert.equal(reads, 5);
    const receipt = JSON.parse(ok.output);
    const digest = hash(JSON.stringify({ task_id:principal.task_id, run_id:principal.run_id, comments:[{video_id:videoId, comment_id:commentId}] }));
    assert.deepEqual(verifyWorkflowDelivery({run:principal, result, businessReadback:receipt}),
      {verified:true, evidence:[{ref:'business-readback:sha256:' + digest}]});
    assert.ok(!ok.output.includes(videoId) && !ok.output.includes(commentId));
    const wrong = await launch({principal}, {...env, LEADGEN_HOST_CONFIG_SHA256:'0'.repeat(64)}, 'native-business-readback-cli.mjs');
    assert.deepEqual(wrong, {code:1, output:''});
  } finally { await new Promise(resolve => brain.close(resolve)); }
}
