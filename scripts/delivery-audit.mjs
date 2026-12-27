import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify, parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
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
    only: { type: 'string' }, task: { type: 'string', multiple: true }, json: { type: 'boolean' },
    concurrency: { type: 'string' }, 'timeout-ms': { type: 'string' },
    'api-run': { type: 'string' }, 'dashboard-run': { type: 'string' },
  } });
  const tasks = [...new Set((values.task ?? []).map(id => id.toLowerCase()))];
  const only = new Set((values.only ?? 'A,B,C,D,E').toUpperCase().split(','));
  const concurrency = Number(values.concurrency ?? 3);
  const timeout = Number(values['timeout-ms'] ?? 20000);
  if ([...only].some(id => !Object.hasOwn(registry, id)) ||
      !positive(concurrency) || concurrency > 5 || !positive(timeout) || timeout > 300000 ||
      tasks.some(id => !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)) ||
      ['api-run', 'dashboard-run'].some(k => values[k] !== undefined && !/^[a-zA-Z0-9_:-][a-zA-Z0-9_.:-]{0,179}$/.test(values[k]))) {
    throw Error();
  }
  return { ...values, tasks, only, concurrency, timeout };
}

function sources(signal) {
  async function run(file, args) {
    return (await execute(file, args, { signal, killSignal: 'SIGKILL', maxBuffer: 8_000_000 })).stdout.trim();
  }
  async function gh(path) {
    return JSON.parse(await run('gh', ['api', 'repos/' + repo + '/' + path]));
  }
  async function artifact({ id, digest }, file) {
    const { stdout } = await execute('gh', ['api', 'repos/' + repo + '/actions/artifacts/' + id + '/zip'],
      { signal, encoding: 'buffer', maxBuffer: 1_000_000 });
    if (digest !== 'sha256:' + createHash('sha256').update(stdout).digest('hex')) throw Error();
    const read = execute('python3', ['-I', '-c', `
import io, sys, zipfile
with zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())) as archive:
    items = [item for item in archive.infolist() if item.filename == sys.argv[1]]
    if len(items) != 1 or items[0].file_size > 65536:
        sys.exit(1)
    sys.stdout.buffer.write(archive.read(items[0]))
`, file], { signal, maxBuffer: 65536 });
    read.child.stdin.on('error', () => read.child.kill());
    read.child.stdin.end(stdout);
    return JSON.parse((await read).stdout);
  }
  async function brain(path) {
    const response = await fetch('http://localhost:5221/api/brain/' + path, { signal, redirect: 'error' });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw Object.assign(Error(), { status: response.status });
    }
    return response.json();
  }
  async function history(name) {
    const path = 'actions/workflows/' + name + '.yml/runs?branch=main&per_page=30';
    const rows = (await gh(path)).workflow_runs;
    if (!rows.every(r => r.head_branch === 'main' &&
      r.path === '.github/workflows/' + name + '.yml' && positive(r.id) && positive(r.run_attempt) && sha(r.head_sha))) throw Error();
    return rows;
  }
  return { run, gh, brain, history, artifact };
}

function transient(error) {
  if (error?.cmd && !error.cmd.startsWith('gh api ')) return false;
  const stderr = error?.stderr?.toString() ?? '';
  const status = error?.status ?? /\bHTTP (\d{3})\b/.exec(stderr)?.[1];
  if (status != null) return [408, 429, 500, 502, 503, 504].includes(Number(status));
  return ['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EAI_AGAIN', 'EPIPE', 'UND_ERR_SOCKET',
    'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT'].includes(error?.cause?.code ?? error?.code) ||
    /error connecting to api\.github\.com|i\/o timeout|TLS handshake timeout|connection reset by peer|unexpected EOF|temporary failure in name resolution/i.test(stderr);
}

function readSources(connect, signal) {
  const { run, gh, brain, history, artifact } = connect(signal);
  const retry = read => async (...args) => {
    for (let attempt = 1; ; attempt++) {
      signal.throwIfAborted();
      try {
        const value = await read(...args);
        signal.throwIfAborted();
        return value;
      } catch (error) {
        if (signal.aborted || attempt >= 3 || !transient(error)) throw error;
        await delay(100 * attempt, undefined, { signal });
      }
    }
  };
  return { run, gh: retry(gh), brain: retry(brain), history: retry(history), artifact: retry(artifact) };
}

const mergeCriterion = '同 HEAD 原生 CI、独立验证、按保护合并后读回 main 和原单交接';

async function verifyMergeReceipt(gh, pr, candidate, criteria) {
  const independent = candidate.evidence.some(e => e.head_sha === pr.head.sha && sha(e.base_sha) &&
    e.base_sha === pr.base.sha && typeof e.verifier === 'string' && e.verifier.trim() &&
    e.verifier.trim() !== candidate.actor.trim() && ['PASS', 'PASS+NOTES'].includes(e.result) &&
    criteria.some(key => key !== mergeCriterion && candidate.dod_evidence[key] === e.sha256));
  if (!independent) return false;
  const path = 'commits/' + pr.head.sha + '/check-runs?per_page=100';
  const checks = [];
  const ids = new Set();
  let total;
  for (let page = 1; page <= 10; page++) {
    const { check_runs, total_count } = await gh(page === 1 ? path : path + '&page=' + page);
    if (page === 1) total = total_count;
    if (!positive(total) || total > 1000 || total_count !== total ||
        !Array.isArray(check_runs) || check_runs.length !== Math.min(100, total - checks.length)) return false;
    if (total > 100) {
      for (const run of check_runs) {
        if (!positive(run.id) || ids.has(run.id)) return false;
        ids.add(run.id);
      }
    }
    checks.push(...check_runs);
    if (checks.length === total) break;
  }
  return gates.every(name => {
    const runs = checks.filter(r => r.name === name && r.app?.id === 15368 && r.head_sha === pr.head.sha);
    return runs.length === 1 && runs[0].conclusion === 'success' &&
      Date.parse(runs[0].completed_at) <= Date.parse(pr.merged_at);
  });
}

async function delivery({ id, brain, gh, note, missing, fail }) {
  if (!id) return missing('请用 --task 指定原单');
  const task = await brain('tasks/' + id);
  if (task.id !== id) return missing('原单身份不符');
  const { ship_candidate: c, ship_terminal: t, handoff: h, coding_pathway_selection: selection } = task.result ?? {};
  note(id, task.status === 'completed' ? '已完成' : '未完成');
  if (task.status === 'failed' || h?.verdict === 'FAIL' || t?.pr_state === 'CLOSED') fail('原单或交付失败');
  if (task.status !== 'completed' || h?.task_id !== id || h.verdict !== 'PASS' ||
      !Array.isArray(h.not_done) || h.not_done.length) missing('未读回完成交接');
  const branch = task.payload?.branch;
  if (![repo, repo.split('/')[1]].includes(task.payload?.repo) || (task.payload.base_repo ?? repo) !== repo ||
      typeof c?.actor !== 'string' || !c.actor.trim() || c.actor !== selection?.actor ||
      c.repo !== repo || !positive(c.pr_number) || c.pr_url !== `https://github.com/${repo}/pull/${c.pr_number}` ||
      c.task_id !== id || !sha(c.head_sha) || typeof branch !== 'string' || !branch.trim() ||
      (Object.hasOwn(c, 'branch') && c.branch !== branch)) {
    return missing('缺原单候选');
  }
  note('候选 PR', c.pr_number, c.head_sha);
  const pr = await gh('pulls/' + c.pr_number);
  const merged = pr.number === c.pr_number && pr.html_url === c.pr_url && pr.base?.repo?.full_name === repo &&
    pr.base.ref === 'main' && pr.head?.repo?.full_name === repo && pr.head.ref === branch &&
    pr.head.sha === c.head_sha && pr.merged === true && sha(pr.merge_commit_sha) &&
    t?.repo === repo && t.actor === c.actor && t.pr_number === c.pr_number && t.pr_url === c.pr_url && t.task_id === id &&
    t.head_sha === c.head_sha && t.pr_state === 'MERGED' && t.merge_sha === pr.merge_commit_sha;
  if (merged) note('GitHub 已合并', t.merge_sha);
  else missing('GitHub PR 身份、HEAD 或合并未确认');
  if (!Array.isArray(t?.pending_criteria) || t.pending_criteria.length) missing('待验项未清空');
  const criteria = selection?.acceptance;
  if (!sha(selection?.source_revision) || !Array.isArray(criteria) || !criteria.length ||
      criteria.some(key => typeof key !== 'string' || !key.trim()) ||
      new Set(criteria.map(key => key.trim())).size !== criteria.length) return missing('冻结验收无效');
  if (!Array.isArray(c.evidence)) return missing('缺候选证据');
  for (const [index, criterion] of criteria.entries()) {
    const digest = c.dod_evidence?.[criterion];
    const entries = c.evidence.filter(e => e.sha256 === digest);
    const receipt = merged && criterion === mergeCriterion && entries.length === 1 &&
      entries[0].result === `MERGED ${t.merge_sha}，${gates.length}/${gates.length}`;
    if (entries.some(e => /^\s*(FAIL|FAILED|FAILURE|ERROR)\s*$/i.test(e.result))) {
      fail('验收项证据失败 ' + (index + 1));
    } else if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/i.test(digest) || !entries.length ||
        !entries.every(e => (e.head_sha === undefined || e.head_sha === c.head_sha) &&
          typeof e.result === 'string' && (receipt || /^PASS(?:\+NOTES)?$/i.test(e.result.trim())))) {
      missing('缺验收项绑定证据 ' + (index + 1));
    } else if (merged && criterion.trim() === mergeCriterion && !await verifyMergeReceipt(gh, pr, c, criteria)) {
      missing('合并回执缺同 HEAD 门禁或独立验收');
    }
  }
}

function sampleIssue(run, elapsed) {
  if (['queued', 'in_progress', 'waiting', 'pending', 'requested'].includes(run.status)) return '进行中';
  if (run.status !== 'completed') return '状态未知';
  if (run.conclusion === 'cancelled') return '已取消';
  if (run.conclusion === 'skipped') return '已跳过';
  if (!['success', 'failure', 'timed_out'].includes(run.conclusion)) return '结果未知或不可用';
  if (!(elapsed >= 0)) return '耗时无效';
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
    const issue = sampleIssue(r, elapsed);
    if (issue) {
      missing('PR 工作流运行 ' + r.id + ' ' + issue);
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
const requiredChecks = {
  api: ['anonymous_denied', 'login', 'outreach_settings_read', 'source_sync_state_read', 'topic_pacing_read',
    'draft_write', 'independent_readback', 'stale_version_rejected', 'safe_retry_and_cleanup'],
  dashboard: ['login', 'company_profile_navigation', 'draft_write', 'independent_readback', 'cleanup_readback'],
};

function trusted(run, name) {
  return run.repository?.full_name === repo && run.head_repository?.full_name === repo &&
    run.head_branch === 'main' && run.path === '.github/workflows/' + name + '.yml' &&
    positive(run.id) && positive(run.run_attempt) && sha(run.head_sha);
}

async function deployment(ctx) {
  const workflow = 'staging-business-verification';
  const verifies = await ctx.history(workflow);
  for (const [target, name] of Object.entries(deploys)) {
    const [source] = await ctx.history(name);
    if (!checkRun(source, target, ctx)) continue;
    const verify = verifies.find(r => r.event === 'workflow_run' &&
      r.display_title === 'Staging ' + source.id + '/' + source.run_attempt);
    if (!checkRun(verify, target + ' 验收触发', ctx)) continue;
    if (!trusted(source, name) || !['push', 'workflow_dispatch'].includes(source.event) ||
        !trusted(verify, workflow) || verify.run_attempt !== 1) {
      ctx.missing(target + ' 工作流来源不符');
      continue;
    }
    const prefix = target === 'api' ? 'hz-api' : 'dashboard';
    const { artifacts, total_count } = await ctx.gh('actions/runs/' + verify.id + '/artifacts?per_page=100');
    const matches = artifacts.filter(a => a.name === `${prefix}-verification-${verify.id}-${verify.run_attempt}`);
    const [item] = matches;
    if (total_count !== artifacts.length || matches.length !== 1 || !positive(item.id) || item.expired !== false ||
        item.workflow_run?.id !== verify.id || item.workflow_run.head_sha !== verify.head_sha) {
      ctx.missing(target + ' 缺可信验收工件');
      continue;
    }
    const record = await ctx.artifact(item, prefix + '-business-verification.json');
    const stage = record.staging?.[target];
    if (record.schema !== 1 || record.target !== target || !requiredChecks[target].every(key => record.checks?.[key] === true) ||
        !Object.values(record.checks).every(value => value === true) || stage?.sha !== source.head_sha ||
        stage.run_id !== source.id || stage.run_attempt !== source.run_attempt) {
      ctx.missing(target + ' 工件校验、部署版本或尝试不符');
    } else ctx.note(target, '验收工件', item.id, stage.sha, stage.run_id + '/' + stage.run_attempt);
  }
}

const staticReferences = new Map([
  ['HEAD:apps/api/src/env-registry.ts', "{ name: 'GH_TOKEN', reason: 'GitHub API 读取 token，缺则 staff-hub path health 走匿名请求，可能遇到 rate limit' },"],
  ['HEAD:apps/api/src/routes/knowledge.ts', "VALUES ($1, 'knowledge_hub', $2, $3::jsonb, 'staff-hub', 'user')"],
  ['HEAD:apps/api/src/services/staff-health.ts', "'User-Agent': 'zenithjoy-staff-hub',"],
]);

async function legacy({ gh, run, note, missing, fail }) {
  const { workflows } = await gh('actions/workflows?per_page=100');
  for (const name of ['deploy-staff-hub-staging', 'promote-staff-hub-prod-hk']) {
    const state = workflows.find(w => w.path === '.github/workflows/' + name + '.yml')?.state;
    if (state === 'active') fail(name + ' 已启用');
    else if (state === 'disabled_manually') note(name, state);
    else missing(name + ' 状态不明');
  }
  let files;
  try {
    files = await run('git', ['grep', '-IlzE', 'staff-hub|:9444', 'HEAD', '--', 'apps/api/src', 'apps/dashboard/src', 'services']);
  } catch (error) {
    if (error.code !== 1) throw error;
    files = '';
  }
  const known = [], hits = [];
  for (const path of files.split('\0')) {
    if (!path || /(?:\/__tests__\/|\/tests?\/|\.(?:test|spec)\.)/.test(path)) continue;
    if (staticReferences.has(path)) {
      const content = await run('git', ['show', path]);
      const lines = content.split('\n').filter(line => /staff-hub|:9444/.test(line));
      if (lines.length === 1 && lines[0].trim() === staticReferences.get(path)) {
        known.push(path);
        continue;
      }
    }
    hits.push(path);
  }
  note('静态说明', known.length, ...known, '静态扫描不能证明无流量');
  const paths = hits.filter(path => /^HEAD:[a-zA-Z0-9_/.-]+$/.test(path));
  note('消费者线索', hits.length, ...paths.slice(0, 5));
  if (hits.length) missing('核实 Staff Hub 引用是否仍有流量');
}

const pilot = 'pilot-release-verification';

async function pilotJobs(run, read) {
  const data = await read(pilot + ' 任务 ' + run.id, 'gh',
    `actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`);
  if (!Array.isArray(data?.jobs) || data.total_count !== data.jobs.length || !data.total_count || data.total_count > 100) return;
  const jobs = new Map();
  const ids = new Set();
  for (const job of data.jobs) {
    if (!positive(job?.id) || ids.has(job.id) || job.run_id !== run.id || job.run_attempt !== run.run_attempt ||
        job.head_sha !== run.head_sha || job.status !== 'completed' || typeof job.name !== 'string' ||
        !job.name.trim() || jobs.has(job.name) || !['success', 'skipped', 'failure', 'timed_out'].includes(job.conclusion)) return;
    ids.add(job.id);
    jobs.set(job.name, job.conclusion);
  }
  return jobs;
}

async function checkPilot(latest, failures, read, { note, fail, missing }) {
  const valid = run => trusted(run, pilot) && ['push', 'workflow_dispatch'].includes(run.event) &&
    run.status === 'completed' && positive(run.workflow_id) && positive(run.run_number);
  const branch = await read(pilot + ' 当前 main', 'gh', 'branches/main');
  if (branch?.name !== 'main' || !sha(branch.commit?.sha) || branch.commit.sha !== latest.head_sha) {
    missing(pilot + ' 未核实最新成功运行对应当前 main');
    return fail(pilot + ' 未确认恢复 ' + failures.map(r => r.id).join(','));
  }
  const current = valid(latest) && await pilotJobs(latest, read);
  if (!current || [...current.values()].some(value => value !== 'success' && value !== 'skipped')) {
    missing(pilot + ' 最新任务证据不完整');
    return fail(pilot + ' 未确认恢复 ' + failures.map(r => r.id).join(','));
  }
  for (const previous of failures) {
    const older = valid(previous) && previous.workflow_id === latest.workflow_id && previous.id !== latest.id &&
      previous.run_number < latest.run_number && Date.parse(previous.updated_at) < Date.parse(latest.run_started_at);
    const jobs = older && await pilotJobs(previous, read);
    const failed = jobs && [...jobs].filter(([, value]) => value === 'failure' || value === 'timed_out');
    if (!failed?.length) missing(pilot + ' 历史任务证据不完整 ' + previous.id);
    if (failed?.length && failed.every(([name]) => current.get(name) === 'success')) {
      note(pilot, '历史失败', previous.id + '/' + previous.run_attempt, previous.head_sha,
        '当前 main 同目标已恢复', latest.id + '/' + latest.run_attempt, '不代表旧版本复验');
    } else fail(pilot + ' 未确认恢复 ' + previous.id);
  }
}

async function business(ctx) {
  const { note, fail, missing, opt, connect, signal } = ctx;
  const workflows = ['staging-business-verification', 'phone-account-patrol', pilot, 'session-health-check'];
  const targets = Object.keys(deploys).filter(target => opt[target + '-run']);
  const deployments = targets.includes('dashboard') ? Object.keys(deploys) : targets;
  let remaining = workflows.length + deployments.length + targets.length;
  const deadline = performance.now() + opt.timeout;
  async function read(label, kind, path) {
    const budget = Math.max(1, Math.floor((deadline - performance.now()) / remaining--));
    const slice = AbortSignal.any([signal, AbortSignal.timeout(budget)]);
    try {
      slice.throwIfAborted();
      const value = await readSources(connect, slice)[kind](path);
      if (value === undefined || (kind === 'history' && (!Array.isArray(value) || value.some(row => !row)))) throw Error();
      slice.throwIfAborted();
      return value;
    } catch (error) {
      const reason = slice.aborted ? '查询超时' : error?.status === 404 ? 'HTTP 404 未找到原件' : '数据源不可用或格式异常';
      missing(label + ' ' + reason);
    }
  }
  note('phone-account-patrol 仅合同测试，不能证明手机在线');
  for (const name of workflows) {
    const rows = await read(name, 'history', name);
    if (!rows) continue;
    const failures = rows.filter(r => ['failure', 'timed_out'].includes(r.conclusion));
    const streak = rows.findIndex(r => !failures.includes(r));
    note(name, '失败/样本', failures.length + '/' + rows.length, '连续失败', streak < 0 ? rows.length : streak);
    if (name === pilot && failures.length) {
      note(name, '历史失败记录', failures.map(r => r.id).join(','));
      if (checkRun(rows[0], name, ctx)) {
        const reserved = remaining;
        remaining += 2 + failures.length;
        await checkPilot(rows[0], failures, read, ctx);
        remaining = reserved;
      } else fail(name + ' 未确认恢复 ' + failures.map(r => r.id).join(','));
      continue;
    }
    if (failures.length >= 2) fail(name + ' 反复失败 ' + failures.slice(0, 3).map(r => r.id).join(','));
    if (failures.length < 2 || !failures.includes(rows[0])) checkRun(rows[0], name, ctx);
  }
  const latest = {};
  for (const target of deployments) {
    const name = deploys[target];
    const rows = await read(name, 'history', name);
    if (rows && checkRun(rows[0], target, ctx)) latest[target] = rows[0];
  }
  for (const target of Object.keys(deploys)) {
    const runKey = opt[target + '-run'];
    if (!runKey) { missing('缺 ' + target + ' Brain 业务验收原件 run_key'); continue; }
    const record = await read(target + ' Brain', 'brain', 'acceptance/runs/' + encodeURIComponent(runKey));
    const source = latest[target], backend = latest.api;
    if (record === undefined) continue;
    if (!source || (target === 'dashboard' && !backend)) {
      missing(target + ' Brain 原件无法核对部署版本');
      continue;
    }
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
  const checks = Object.entries(registry).flatMap(([id, [name]]) => {
    const tasks = id === 'A' && opt.tasks.length ? opt.tasks : [undefined];
    return tasks.map(task => ({ id, name, task, status: '未运行', evidence: [] }));
  });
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
        issues.get(reason).add(row.task && opt.tasks.length > 1 ? 'A/' + row.task : row.id);
      };
      const missing = reason => issue('缺证', reason);
      const fail = reason => issue('失败', reason);
      try {
        await registry[row.id][1]({ opt, id: row.task, note, missing, fail, signal, connect, ...readSources(connect, signal) });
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
    if (process.argv.length === 3 && process.argv[2] === '--help') {
      console.log(`node scripts/delivery-audit.mjs [--task UUID]... [--only A,B,C,D,E] [--json]
  --task UUID 可重复，去重后并行核对原单 A，B 至 E 各运行一次
  --concurrency 1..5 默认 3，--timeout-ms 1..300000 默认每项 20000，含短暂读取故障的两次退避重试
  --api-run KEY 和 --dashboard-run KEY 指定 E 的 Brain 预发验收原件`);
      process.exit(0);
    }
    const result = await audit(process.argv.slice(2));
    if (process.argv.includes('--json')) console.log(JSON.stringify(result, null, 2));
    else {
      const batch = result.checks.filter(row => row.id === 'A').length > 1;
      for (const row of result.checks) {
        console.log(batch && row.task ? 'A/' + row.task : row.id, row.name, row.status, row.evidence.join('；'));
      }
      for (const item of result.issues) console.log('待处理', item.ids.join(','), item.reason);
    }
    process.exitCode = result.issues.length ? 1 : 0;
  } catch {
    console.error('参数错误，请检查 --only A,B,C,D,E --task UUID --concurrency 1..5 --timeout-ms 1..300000 --json');
    process.exitCode = 2;
  }
}
