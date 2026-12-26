import { realpathSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify, parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

const repo = 'perfectuser21/zenithjoy-workspace';
const execute = promisify(execFile);
const sha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const positive = value => Number.isSafeInteger(value) && value > 0;
const gates = ['L1 Process', 'L2 Consistency', 'L3 Code', 'L4 E2E', 'L4 Runtime', 'Integration',
  'Core Regression', 'Android CI', 'Line02 Lead', 'Orphan E2E', 'Smoke Glob', 'WeChat CS']
  .map(name => name + ' Gate Passed').concat('Skill source ownership', 'Smoke Glob Runner');
const registry = {
  A: ['原单交付', delivery], B: ['CI 门禁与耗时', ci], C: ['部署绑定', deployment],
  D: ['历史服务', legacy], E: ['业务与持续失败', business],
};

function options(args) {
  const { values } = parseArgs({ args, options: {
    only: { type: 'string' }, task: { type: 'string' }, json: { type: 'boolean' },
    concurrency: { type: 'string' }, 'timeout-ms': { type: 'string' },
    'api-run': { type: 'string' }, 'dashboard-run': { type: 'string' },
  } });
  const only = new Set((values.only ?? 'A,B,C,D,E').toUpperCase().split(','));
  const concurrency = Number(values.concurrency ?? 3);
  const timeout = Number(values['timeout-ms'] ?? 20000);
  if ([...only].some(id => !Object.hasOwn(registry, id)) ||
      !positive(concurrency) || concurrency > 5 || !positive(timeout) || timeout > 300000 ||
      values.task !== undefined && !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(values.task) ||
      ['api-run', 'dashboard-run'].some(k => values[k] !== undefined && !/^[a-zA-Z0-9_:-][a-zA-Z0-9_.:-]{0,179}$/.test(values[k]))) {
    throw Error();
  }
  return { ...values, only, concurrency, timeout };
}

function sources(signal) {
  async function run(file, args) {
    return (await execute(file, args, { signal, killSignal: 'SIGKILL', maxBuffer: 8_000_000 })).stdout.trim();
  }
  async function gh(path) {
    return JSON.parse(await run('gh', ['api', 'repos/' + repo + '/' + path]));
  }
  async function brain(path) {
    const response = await fetch('http://localhost:5221/api/brain/' + path, { signal, redirect: 'error' });
    if (!response.ok) throw Error();
    return response.json();
  }
  async function history(name) {
    const path = 'actions/workflows/' + name + '.yml/runs?branch=main&per_page=30';
    const rows = (await gh(path)).workflow_runs;
    if (!rows.every(r => r.head_branch === 'main' &&
      r.path === '.github/workflows/' + name + '.yml' && positive(r.id) && positive(r.run_attempt) && sha(r.head_sha))) throw Error();
    return rows;
  }
  return { run, gh, brain, history };
}

async function delivery({ opt, brain, note, missing, fail }) {
  if (!opt.task) return missing('请用 --task 指定原单');
  const task = await brain('tasks/' + opt.task);
  if (task.id !== opt.task) return missing('原单身份不符');
  const { ship_candidate: c, ship_terminal: t, handoff: h, coding_pathway_selection: selection } = task.result ?? {};
  note(opt.task, task.status === 'completed' ? '已完成' : '未完成');
  if (task.status === 'failed' || h?.verdict === 'FAIL' || t?.pr_state === 'CLOSED') fail('原单或交付失败');
  if (!Array.isArray(selection?.acceptance) || !selection.acceptance.length || !sha(selection.source_revision)) missing('缺冻结验收');
  if (!c || c.repo !== repo || !positive(c.pr_number) || c.pr_url !== `https://github.com/${repo}/pull/${c.pr_number}` ||
      !Array.isArray(c.evidence) || !c.evidence.length || c.task_id !== task.id || !sha(c.head_sha)) missing('缺原单候选');
  else {
    note('候选 PR', c.pr_number, c.head_sha);
    for (const criterion of selection?.acceptance ?? []) {
      const digest = c.dod_evidence?.[criterion];
      const results = c.evidence.filter(e => e.sha256 === digest).map(e => e.result?.trim().toUpperCase());
      if (results.some(value => ['FAIL', 'FAILED', 'FAILURE', 'ERROR'].includes(value))) {
        fail('验收项证据失败');
      } else if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/i.test(digest) ||
          !results.length || !results.every(value => ['PASS', 'PASS+NOTES'].includes(value))) {
        missing('缺验收项绑定证据');
      }
    }
  }
  if (!t || t.repo !== repo || t.pr_number !== c?.pr_number || t.pr_url !== c?.pr_url || t.task_id !== task.id || t.head_sha !== c?.head_sha || t.pr_state !== 'MERGED' ||
      !sha(t.merge_sha) || !Array.isArray(t.pending_criteria) || t.pending_criteria.length !== 0) missing('合并或待验项未确认');
  else note('合并', t.merge_sha);
  if (task.status !== 'completed' || h?.task_id !== task.id || h.verdict !== 'PASS' ||
      !Array.isArray(h.not_done) || h.not_done.length) missing('未读回完成交接');
}

async function ci({ gh, note, missing, fail }) {
  const protection = await gh('branches/main/protection');
  const contexts = protection.required_status_checks?.contexts;
  if (!Array.isArray(contexts)) missing('缺 main 必需检查');
  else {
    const absent = gates.filter(name => !contexts.includes(name));
    note('main 已知门禁覆盖', gates.length - absent.length, '/', gates.length);
    if (absent.length) fail('缺门禁 ' + absent.join(', '));
  }
  const { workflow_runs: runs } = await gh('actions/runs?event=pull_request&per_page=100');
  const times = new Map(), repeated = new Map();
  for (const r of runs) {
    if (!positive(r.workflow_id) || !positive(r.id) || !sha(r.head_sha) || r.event !== 'pull_request') {
      missing('PR 样本身份不完整');
      continue;
    }
    const key = r.workflow_id + '/' + r.head_sha;
    if (repeated.has(key)) missing('同工作流同版本重复，核查运行 ' + repeated.get(key) + '/' + r.id);
    else repeated.set(key, r.id);
    const elapsed = (Date.parse(r.updated_at) - Date.parse(r.run_started_at)) / 1000;
    if (['failure', 'timed_out', 'startup_failure', 'action_required'].includes(r.conclusion)) fail('CI 异常运行 ' + r.id);
    if (r.status !== 'completed' || !(elapsed >= 0) || !['success','failure','timed_out'].includes(r.conclusion)) {
      missing('PR 样本存在未完成、跳过或未知结果');
      continue;
    }
    if (elapsed > (times.get(r.workflow_id)?.elapsed ?? -1)) times.set(r.workflow_id, { elapsed, id: r.id });
  }
  if (!times.size) missing('无有效 PR 耗时样本');
  for (const [id, sample] of [...times].sort((a,b) => b[1].elapsed - a[1].elapsed).slice(0, 3)) {
    note('工作流', id, '运行', sample.id, sample.elapsed + '秒');
  }
}

function checkRun(run, label, { note, missing, fail }) {
  if (!run) return missing(label + ' 无运行');
  note(label, run.id + '/' + run.run_attempt, run.head_sha);
  if (run.status === 'completed' && run.conclusion === 'success') return true;
  if (['failure', 'timed_out', 'action_required'].includes(run.conclusion)) fail(label + ' 失败 ' + run.id);
  else missing(label + ' 未确认成功 ' + run.id);
}

const deploys = { api: 'deploy-staging-hk', dashboard: 'deploy-dashboard-staging' };
async function deployment(ctx) {
  const verifies = await ctx.history('staging-business-verification');
  for (const [target, name] of Object.entries(deploys)) {
    const [source] = await ctx.history(name);
    if (!checkRun(source, target, ctx)) continue;
    const verify = verifies.find(r => r.event === 'workflow_run' &&
      r.display_title === 'Staging ' + source.id + '/' + source.run_attempt);
    checkRun(verify, target + ' 验收触发', ctx);
  }
}

async function legacy({ gh, run, note, missing, fail }) {
  const { workflows } = await gh('actions/workflows?per_page=100');
  for (const name of ['deploy-staff-hub-staging', 'promote-staff-hub-prod-hk']) {
    const state = workflows.find(w => w.path === '.github/workflows/' + name + '.yml')?.state;
    if (state === 'active') fail(name + ' 已启用');
    else if (state === 'disabled_manually') note(name, state);
    else missing(name + ' 状态不明');
  }
  try {
    const files = await run('git', ['grep', '-IlzE', 'staff-hub|:9444', 'HEAD', '--', 'apps/api/src', 'apps/dashboard/src', 'services']);
    const hits = files.split('\0').filter(path => path && !/(?:\/__tests__\/|\/tests?\/|\.(?:test|spec)\.)/.test(path));
    const paths = hits.filter(path => /^HEAD:[a-zA-Z0-9_/.-]+$/.test(path));
    note('消费者线索', hits.length, ...paths.slice(0, 5));
    if (hits.length) missing('核实 Staff Hub 引用是否仍有流量');
  } catch (error) {
    if (error.code !== 1) throw error;
    note('指定目录无引用');
  }
}

async function business(ctx) {
  const { history, note, fail, missing, opt, brain } = ctx;
  for (const name of ['staging-business-verification', 'phone-account-patrol', 'pilot-release-verification', 'session-health-check']) {
    const rows = await history(name);
    const failures = rows.filter(r => ['failure', 'timed_out'].includes(r.conclusion));
    const streak = rows.findIndex(r => !failures.includes(r));
    note(name, '失败/样本', failures.length + '/' + rows.length, '连续失败', streak < 0 ? rows.length : streak);
    if (failures.length >= 2) fail(name + ' 反复失败 ' + failures.slice(0, 3).map(r => r.id).join(','));
    if (failures.length < 2 || !failures.includes(rows[0])) checkRun(rows[0], name, ctx);
  }
  for (const [target, name] of Object.entries(deploys)) {
    const runKey = opt[target + '-run'];
    if (!runKey) { missing('缺 ' + target + ' Brain 业务验收原件'); continue; }
    const [source] = await history(name);
    if (!checkRun(source, target, ctx)) continue;
    const [backend] = target === 'dashboard' ? await history(deploys.api) : [];
    if (target === 'dashboard' && !checkRun(backend, 'dashboard 后端', ctx)) continue;
    const record = await brain('acceptance/runs/' + encodeURIComponent(runKey));
    const { validateAcceptance } = await import('./release-gate/acceptance-record.mjs');
    try {
      const result = validateAcceptance(record, { sha: source.head_sha, targets: [target], runKey,
        apiStaging: target === 'api' ? { runId: source.id, attempt: source.run_attempt } : undefined });
      if (target === 'dashboard') {
        const versions = record.run.detail.version_sources;
        const frontend = versions?.frontends?.find(item => item.target === target)?.deployment;
        for (const [component, observed, live] of [[target, frontend, source], ['api', versions?.backend, backend]]) {
          if (observed?.target !== component || observed.sha !== live.head_sha ||
              observed.run_id !== live.id || observed.run_attempt !== live.run_attempt) throw Error();
        }
      }
      note(target, '验收格', result.check_count);
    } catch {
      fail(target + ' 业务验收或版本校验失败');
    }
  }
}

/** @param {string[]} args
 *  @param {(signal: AbortSignal) => Partial<ReturnType<typeof sources>>} [connect] */
export async function audit(args, connect = sources) {
  const opt = options(args);
  const checks = Object.entries(registry).map(([id, [name]]) => ({ id, name, status: '未运行', evidence: [] }));
  const queue = checks.filter(row => opt.only.has(row.id));
  const issues = new Map();
  async function worker() {
    while (queue.length) {
      const row = queue.shift();
      const signal = AbortSignal.timeout(opt.timeout);
      const note = (...parts) => row.evidence.push(parts.join(' '));
      const issue = (status, reason) => {
        if (row.status !== '失败') row.status = status;
        if (!issues.has(reason)) issues.set(reason, new Set());
        issues.get(reason).add(row.id);
      };
      const missing = reason => issue('缺证', reason);
      const fail = reason => issue('失败', reason);
      try {
        await registry[row.id][1]({ opt, note, missing, fail, ...connect(signal) });
        if (row.status === '未运行') {
          if (row.evidence.length) row.status = '通过';
          else missing('未返回可验证证据');
        }
      } catch {
        missing(signal.aborted ? '查询超时' : '数据源不可用或格式异常');
      }
    }
  }
  await Promise.all(Array.from({ length: opt.concurrency }, worker));
  return { checks, issues: [...issues].map(([reason, ids]) => ({ reason, ids: [...ids].sort() })) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    const result = await audit(process.argv.slice(2));
    if (process.argv.includes('--json')) console.log(JSON.stringify(result, null, 2));
    else {
      for (const row of result.checks) console.log(row.id, row.name, row.status, row.evidence.join('；'));
      for (const item of result.issues) console.log('待处理', item.ids.join(','), item.reason);
    }
    process.exitCode = result.issues.length ? 1 : 0;
  } catch {
    console.error('参数错误，请检查 --only A,B,C,D,E --task UUID --concurrency 1..5 --timeout-ms 1..300000 --json');
    process.exitCode = 2;
  }
}
