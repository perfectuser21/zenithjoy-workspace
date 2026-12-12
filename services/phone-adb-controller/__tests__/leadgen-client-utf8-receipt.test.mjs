import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {execInput} from '../runtime-process.mjs';

const fixture=fileURLToPath(new URL('./fixtures/utf8-receipt-process.mjs',import.meta.url));

test('RPC stdout 跨数据块的 UTF-8 中文保持原字节和回执摘要', async () => {
  const raw=JSON.stringify({status:'ok',reason:'实际视频采集完成，继续处理评论'})+'\n';
  const result=await execInput(process.execPath,[fixture,'utf8'],{timeoutMs:3000});
  assert.equal(result.code,0);
  assert.equal(result.stdout,raw);
  assert.equal(createHash('sha256').update(result.stdout).digest('hex'),createHash('sha256').update(raw).digest('hex'));
});

test('受控原生超时留下可独立读回的同一次操作身份和终态', {skip:process.platform==='win32'}, async()=>{
 const dir=mkdtempSync(join(tmpdir(),'native-operation-red-'));
 const operationId='op-'+Date.now();
 const pids=join(dir,'pids.json');
 try {
  await assert.rejects(execInput(process.execPath,[fixture,'timeout-parent',dir],{timeoutMs:500,receipt:{runDir:dir,operationId,runId:'fixture-run',taskId:'fixture-task',profile:'fixture-profile',serial:'fixture-serial',sourceCommit:'a'.repeat(40),owner:'fixture-owner',activity:'collect_videos'}}),/EXECUTION_DEADLINE/);
  const receipt=JSON.parse(readFileSync(join(dir,'native-operations',operationId+'.json'),'utf8'));
  assert.equal(receipt.operation_id,operationId);
  assert.equal(receipt.run_id,'fixture-run');
  assert.ok(Number.isSafeInteger(receipt.pid));
  assert.ok(receipt.start_identity);
  assert.equal(receipt.execution_stopped,false);
  assert.equal(receipt.process_coverage,'observed_only');
  assert.equal(receipt.wait_signal,'SIGKILL');
  assert.ok(Array.isArray(receipt.processes)&&receipt.processes.length>=2);
  assert.ok(receipt.processes.every(p=>p.termination?.confirmed===true));
 } finally {
  // 只清理本 fixture 的、命令行仍含本临时目录的进程。
  try {for(const pid of Object.values(JSON.parse(readFileSync(pids,'utf8')))) {
   const ps=spawnSync('/bin/ps',['-ww','-p',String(pid),'-o','command='],{encoding:'utf8'});
   if(ps.status===0&&ps.stdout.includes(dir))try{process.kill(pid,'SIGKILL');}catch{}
  }}catch{}
  rmSync(dir,{recursive:true,force:true});
 }
});
