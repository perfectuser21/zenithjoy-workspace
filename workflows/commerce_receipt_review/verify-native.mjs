import {constants, open, realpath} from 'node:fs/promises';
import {join} from 'node:path';
import {deepStrictEqual, ok} from 'node:assert/strict';

const uuid = /^[a-f\d]{8}-[a-f\d]{4}-[1-8][a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i;
const counts = ['pages','total','unique','pending','rejected'];

const activities = ['scope','compare','verification','handoff'];
const categories = new Set(['platform','agent','workflow','skill','infrastructure','provider','data','unknown']);

function safeText(value, max) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) return false;
  const text = value.normalize('NFKC').replace(/(\p{Script=Han})\/(?=\p{Script=Han})/gu,'$1、');
  return !/[\p{Cc}\p{Cf}\p{Cs}]|:\/\/|@|(?:^|[\s:=\u4e00-\u9fff])[/~\\]|[a-z]:\\/iu.test(text)
    && !/\d{10}/.test(text.replace(/[() .-]/g,''))
    && !/\d{7}|[a-z0-9_+/-]{30}|(?:\d{1,3}\.){3}\d{1,3}/i.test(text)
    && !/\b(?:bearer|basic)\s|(?:token|passw(?:or)?d|secret|authorization|cookie|api[_ -]?key|密码|密钥|令牌|手机号|账号)\s*["']?\s*[:=]|private key|\b(?:sk-|gh[pousr]_)/i.test(text);
}

function checkReview(review, ids) {
  fields(review,['task_id','run_id','goal_met','issues','suggestion']);
  ok(review.task_id === ids.task_id && review.run_id === ids.run_id && review.goal_met === true);
  ok(safeText(review.suggestion,480));
  ok(Array.isArray(review.issues) && review.issues.length <= 8);
  for (const issue of review.issues) {
    fields(issue,['activity_id','category','recovered','lesson']);
    ok(issue.activity_id === null || activities.includes(issue.activity_id));
    ok(categories.has(issue.category) && issue.recovered === true && safeText(issue.lesson,240));
  }
}

function parse(text) {
  const value = JSON.parse(text);
  const keys = source => source.match(/"(?:[^"\\]|\\.)*"\s*:/g)?.length ?? 0;
  ok(keys(text) === keys(JSON.stringify(value)), 'duplicate JSON keys');
  return value;
}

async function read(file, limit = 16384) {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    ok(stat.isFile() && stat.nlink === 1 && stat.size <= limit);
    const buffer = Buffer.alloc(stat.size + 1);
    const {bytesRead} = await handle.read(buffer);
    ok(bytesRead === stat.size);
    return new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,bytesRead));
  } finally {
    await handle.close();
  }
}

function fields(value, names) {
  deepStrictEqual(Object.keys(value).sort(), [...names].sort());
}

function snapshot(row) {
  fields(row,['at',...counts]);
  ok(typeof row.at === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?\+08:00$/.test(row.at));
  const time = Date.parse(row.at);
  ok(new Date(time + 8*3600000).toISOString().slice(0,19) === row.at.slice(0,19));
  for (const key of counts) ok(Number.isSafeInteger(row[key]) && row[key] >= 0);
  ok(row.pages > 0 && row.unique <= row.total && row.pending + row.rejected <= row.unique);
  return time;
}

function expectedFiles(run) {
  const {task_id,run_id,input} = run;
  const ids = {task_id,run_id};
  ok(Object.keys(input).every(key => ['label','run_tag','__run_insights'].includes(key)));
  if (Object.hasOwn(input,'run_tag')) ok(input.run_tag === run_id);
  if (run.contract) deepStrictEqual(run.contract.activities.map(a => a.key),activities);
  ok(typeof input.label === 'string' && Buffer.byteLength(input.label) <= 16384);
  const data = parse(input.label);
  fields(data,['parent_task_id','account','plan','question','before','after']);
  const {parent_task_id,account,plan,question,before,after} = data;
  for (const id of [task_id,run_id,parent_task_id]) ok(typeof id === 'string' && uuid.test(id));
  for (const code of [account,plan]) ok(typeof code === 'string' && /^\d{4}$/.test(code));
  ok(question === 'audit_change' && snapshot(before) < snapshot(after));
  ok(before.at.slice(0,10) === after.at.slice(0,10));
  const delta = Object.fromEntries(counts.map(key => [key,after[key]-before[key]]));
  const limits = {pending_review:after.pending,unproven:['item_review','removal','addition','vacancy']};
  return {
    'scope.json':{...ids,...data},
    'compare.json':{...ids,delta},
    'verification.json':{...ids,...limits},
    'handoff.json':{...ids,parent_task_id,ref:'inbox.json'},
    'inbox.json':{...ids,...data,delta,...limits,mode:'audit_only'}
  };
}

async function checkThread(root, ids) {
  const binding = parse(await read(join(root,'thread.json')));
  const {thread_id} = binding;
  ok(typeof thread_id === 'string' && uuid.test(thread_id));
  deepStrictEqual(binding,{...ids,thread_id});
  const log = await read(join(root,'native.jsonl'),32*1024*1024);
  const events = log.trim().split('\n').map(line => JSON.parse(line));
  let phase = 'before';
  const calls = new Set();
  for (const event of events) {
    ok(event.thread_id === thread_id);
    if (event.type === 'session.snapshot') continue;
    if (phase === 'before') {
      ok(event.type === 'thread.started');
      phase = 'running';
      continue;
    }
    ok(phase === 'running' && event.type !== 'thread.started');
    if (event.type === 'turn.completed') phase = 'done';
    if (event.type !== 'item.completed') continue;
    const {type,id} = event.item;
    ok(!['collab_tool_call','collabAgentToolCall','subAgentActivity','webSearch'].includes(type));
    if (type === 'mcpToolCall') {
      ok(typeof id === 'string' && id.length > 0 && !calls.has(id));
      calls.add(id);
    }
  }
  ok(phase === 'done' && calls.size === 8);
}

export async function verifyWorkflowDelivery({run,runDir,result}) {
  try {
    const files = expectedFiles(run);
    const ids = {task_id:run.task_id,run_id:run.run_id};
    const evidence = Object.keys(files).map(ref => ({ref}));
    deepStrictEqual(result,{...ids,status:'completed',summary:'aggregate_only',evidence});
    const root = join(await realpath(runDir),'workflow-agent');
    const workspace = join(root,'workspace');
    ok(await realpath(root) === root && await realpath(workspace) === workspace);
    await checkThread(root,ids);
    for (const [name,expected] of Object.entries(files)) {
      deepStrictEqual(parse(await read(join(workspace,name))),expected);
    }
    checkReview(parse(await read(join(workspace,'run-review.json'))),ids);
    deepStrictEqual(parse(await read(join(workspace,'workflow-result.json'),32768)),result);
    return {verified:true,evidence};
  } catch {
    return {verified:false};
  }
}
