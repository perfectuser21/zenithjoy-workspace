import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify, parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { deploymentJobSucceeded } from './release-gate/staging-evidence.mjs';
import { bindingIssue, gates, mergeCriterion } from './delivery-evidence.mjs';

const repo = 'perfectuser21/zenithjoy-workspace';
const execute = promisify(execFile);
const sha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const positive = value => Number.isSafeInteger(value) && value > 0;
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

function mergedCandidate(pr, c, branch) {
  return pr.number === c.pr_number && pr.html_url === c.pr_url && pr.base?.repo?.full_name === repo &&
    pr.base.ref === 'main' && pr.head?.repo?.full_name === repo && pr.head.ref === branch &&
    pr.head.sha === c.head_sha && pr.merged === true && sha(pr.merge_commit_sha);
}

async function nativeDelivery(task, gh, note, missing, fail) {
  const { payload: p, result: r } = task;
  const text = value => typeof value === 'string' && Boolean(value.trim());
  const prior = ['ship_candidate', 'ship_terminal', 'coding_pathway_verification',
    'coding_pathway_stage_verification', 'qa_stage_seal', 'independent_e2e', 'coding_pathway_qa_failure',
    'workspace_protected_delivery_failure'];
  if (task.status !== 'completed' || task.task_type !== 'dev' || task.executor_kind !== 'headed-session' ||
      p?.work_kind !== 'coding_mutation' || p.headed_manual !== 'true' || p.current_run_id != null ||
      (p.mode != null && p.mode !== 'headed') || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(p.routing_receipt_id) ||
      (p.director_request ?? false) !== false || p.director_read_policy != null || (p.registered_coding ?? false) !== false ||
      p.map_scope?.includes?.('toonflow_managed_coding') || prior.some(key => Object.hasOwn(r, key))) {
    return missing('缺普通有头原单或混用历史交付记录');
  }
  const number = Number(r.pr_url?.split('/').at(-1));
  if (p.repo !== repo.split('/')[1] || (p.base_repo ?? repo) !== repo || !text(p.branch) ||
      (p.base_ref ?? 'refs/heads/main') !== 'refs/heads/main' || !positive(number) ||
      r.pr_url !== `https://github.com/${repo}/pull/${number}` || (task.pr_url ?? r.pr_url) !== r.pr_url ||
      (p.pr_url ?? r.pr_url) !== r.pr_url || !sha(r.head_sha) || !sha(p.base_sha) || r.head_sha === p.base_sha ||
      !text(r.actor) || (task.claimed_by != null && task.claimed_by !== r.actor) ||
      (Object.hasOwn(r, 'coding_pathway_selection') && r.coding_pathway_selection?.actor !== r.actor)) {
    return missing('原单执行者、仓库或候选身份不符');
  }
  if (!Array.isArray(r.facts) || !r.facts.length || !r.facts.every(text) || !Array.isArray(r.evidence)) return missing('缺交付事实或证据');
  if (r.evidence.some(e => /^\s*(FAIL|FAILED|FAILURE|ERROR)\s*$/i.test(e?.result))) return fail('交付证据失败');
  const report = r.evidence.find(e => text(e?.verifier) && e.verifier.trim() !== r.actor.trim() &&
    e.head_sha === r.head_sha && sha(e.base_sha) && e.base_sha !== r.head_sha &&
    text(e.path) && text(e.command) && ['PASS', 'PASS+NOTES'].includes(e.result));
  if (!report) return missing('缺同版独立报告');
  const pr = await gh('pulls/' + number);
  if (!mergedCandidate(pr, { ...r, pr_number: number }, p.branch)) return missing('GitHub PR 身份、HEAD 或合并未确认');
  const commit = await gh('git/commits/' + pr.merge_commit_sha);
  if (commit?.parents?.[0]?.sha !== report.base_sha) return missing('独立报告与合并基线不符');
  note('代码交付 PR', number, r.head_sha, 'GitHub 已合并', pr.merge_commit_sha);
}

async function delivery({ id, brain, gh, note, missing, fail }) {
  if (!id) return missing('请用 --task 指定原单');
  const task = await brain('tasks/' + id);
  if (task.id !== id) return missing('原单身份不符');
  const { ship_candidate: c, ship_terminal: t, handoff: h, coding_pathway_selection: selection } = task.result ?? {};
  note(id, task.status === 'completed' ? '已完成' : '未完成');
  if (task.status === 'failed' || h?.verdict === 'FAIL' || t?.pr_state === 'CLOSED') fail('原单或交付失败');
  const native = ['head_sha', 'facts', 'evidence'].some(key => Object.hasOwn(task.result ?? {}, key));
  if ((!native || Object.hasOwn(task.result, 'handoff')) &&
      (task.status !== 'completed' || h?.task_id !== id || h.verdict !== 'PASS' ||
       !Array.isArray(h.not_done) || h.not_done.length)) missing('未读回完成交接');
  if (native) return nativeDelivery(task, gh, note, missing, fail);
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
  const merged = mergedCandidate(pr, c, branch) &&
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
    const issue = bindingIssue(criterion, digest, c.evidence, c.head_sha, merged ? t.merge_sha : undefined);
    if (issue) {
      (issue.failed ? fail : missing)(issue.reason + ' ' + (index + 1) + (issue.hint || ''));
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

function trustedSample(r) {
  return r.event === 'pull_request' && r.status === 'completed' && positive(r.id) && positive(r.workflow_id) &&
    positive(r.run_attempt) && positive(r.run_number) && sha(r.head_sha) &&
    r.repository?.full_name === repo && r.head_repository?.full_name === repo &&
    typeof r.head_branch === 'string' && r.head_branch.trim() && /^\.github\/workflows\/[\w.-]+\.ya?ml$/.test(r.path) &&
    Date.parse(r.created_at) <= Date.parse(r.run_started_at) && Date.parse(r.run_started_at) <= Date.parse(r.updated_at);
}

function belongsTo(r, pr) {
  const refs = r.pull_requests;
  return Date.parse(pr.created_at) <= Date.parse(r.created_at) &&
    (pr.state === 'open' || Date.parse(r.updated_at) <= Date.parse(pr.merged_at)) &&
    Array.isArray(refs) && (!refs.length || (refs.length === 1 && refs[0]?.number === pr.number &&
      refs[0].head?.sha === r.head_sha && refs[0].head.ref === pr.head.ref && refs[0].base?.ref === 'main'));
}

async function recoveries(runs, gh) {
  const branches = new Map(), latest = new Map(), recovered = new Map();
  for (const r of runs) {
    if (!trustedSample(r) || !['failure', 'cancelled', 'timed_out'].includes(r.conclusion) ||
        branches.has(r.head_branch)) continue;
    branches.set(r.head_branch, null);
    try {
      const rows = await gh('pulls?state=all&head=' + encodeURIComponent(repo.split('/')[0] + ':' + r.head_branch) + '&per_page=2');
      const [pr] = rows;
      if (Array.isArray(rows) && rows.length === 1 && positive(pr?.number) && pr.head?.ref === r.head_branch && sha(pr.head.sha) &&
          pr.head.repo?.full_name === repo && pr.base?.repo?.full_name === repo && pr.base.ref === 'main' &&
          (pr.state === 'open' || (pr.state === 'closed' && pr.merged_at))) branches.set(r.head_branch, pr);
    } catch { continue; }
  }
  for (const r of runs) {
    const pr = branches.get(r.head_branch);
    if (!pr || r.head_sha !== pr.head.sha) continue;
    const key = pr.number + '/' + r.workflow_id;
    latest.set(key, latest.has(key) ? null : r);
  }
  for (const old of runs) {
    const pr = branches.get(old.head_branch);
    if (!pr || !trustedSample(old) || !['failure', 'cancelled', 'timed_out'].includes(old.conclusion)) continue;
    const next = latest.get(pr.number + '/' + old.workflow_id);
    if (next && trustedSample(next) && next.conclusion === 'success' && next.path === old.path &&
        next.id > old.id && next.run_number > old.run_number && Date.parse(old.updated_at) < Date.parse(next.created_at) &&
        belongsTo(old, pr) && belongsTo(next, pr)) recovered.set(old, { pr, next });
  }
  return recovered;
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
  const resolved = await recoveries(runs, gh);
  const times = new Map(), repeated = new Map();
  for (const r of runs) {
    if (!positive(r.workflow_id) || !positive(r.id) || !sha(r.head_sha) || r.event !== 'pull_request') {
      missing('PR 样本身份不完整');
      continue;
    }
    const key = r.workflow_id + '/' + r.head_sha;
    if (repeated.has(key)) missing('同工作流同版本重复，核查运行 ' + repeated.get(key) + '/' + r.id);
    else repeated.set(key, r.id);
    if (resolved.has(r)) {
      const { pr, next } = resolved.get(r);
      note('PR #' + pr.number, '工作流', r.workflow_id, '历史', r.conclusion, r.id + '/' + r.run_attempt, r.head_sha,
        '当前 HEAD 已恢复', next.id + '/' + next.run_attempt, next.head_sha);
      continue;
    }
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

async function latestDeployment(target, rows, ctx) {
  let previous = Infinity;
  for (const source of rows) {
    if (!checkRun(source, target + ' 预发部署', ctx)) return;
    if (!trusted(source, deploys[target]) || !['push', 'workflow_dispatch'].includes(source.event) ||
        source.id >= previous) return ctx.missing(target + ' 预发部署来源或顺序未确认');
    const label = source.id + '/' + source.run_attempt;
    try {
      const page = await ctx.gh(`actions/runs/${source.id}/attempts/${source.run_attempt}/jobs?per_page=100`);
      const deployed = deploymentJobSucceeded(source, target, () => page);
      const impact = page.jobs.find(job => job.name === 'staging-impact');
      if (page.jobs.length === 1 && deployed) return source;
      if (page.jobs.length !== 2 || !impact || impact.status !== 'completed' || impact.conclusion !== 'success' ||
          impact.run_id !== source.id || impact.run_attempt !== source.run_attempt || impact.head_branch !== 'main' ||
          impact.head_sha !== source.head_sha || !page.jobs.every(job => positive(job.id)) ||
          page.jobs[0].id === page.jobs[1].id) throw Error();
      if (deployed) return source;
    } catch {
      return ctx.missing(target + ' 预发作业未确认 ' + label);
    }
    ctx.note(target, '分流跳过', label);
    previous = source.id;
  }
  ctx.missing(target + ' 样本中无实际预发部署');
}

async function deployment(ctx) {
  const workflow = 'staging-business-verification';
  const verifies = await ctx.history(workflow);
  for (const [target, name] of Object.entries(deploys)) {
    const source = await latestDeployment(target, await ctx.history(name), ctx);
    if (!source) continue;
    await verifyArtifact(ctx, target, source, verifies);
  }
}

async function verifyArtifact(ctx, target, source, verifies, latest) {
  const workflow = 'staging-business-verification';
  const matches = verifies.filter(r => r.event === 'workflow_run' &&
    r.display_title === 'Staging ' + source.id + '/' + source.run_attempt);
  const [verify] = matches;
  if (matches.length !== 1 || !trusted(source, deploys[target]) || !['push', 'workflow_dispatch'].includes(source.event) ||
      !trusted(verify, workflow) || verify.run_attempt !== 1) {
    return ctx.missing(target + ' 缺同次预发的唯一可信验收触发，请核对 Staging ' + source.id + '/' + source.run_attempt);
  }
  if (!checkRun(verify, target + ' 验收触发', ctx)) return;
  const prefix = target === 'api' ? 'hz-api' : 'dashboard';
  const { artifacts, total_count } = await ctx.gh('actions/runs/' + verify.id + '/artifacts?per_page=100');
  const items = artifacts.filter(a => a.name === `${prefix}-verification-${verify.id}-${verify.run_attempt}`);
  const [item] = items;
  if (total_count !== artifacts.length || items.length !== 1 || !positive(item.id) || item.expired !== false ||
      item.workflow_run?.id !== verify.id || item.workflow_run.head_sha !== verify.head_sha) {
    return ctx.missing(target + ' 缺可信验收工件，核查运行 ' + verify.id);
  }
  const key = [item.id, item.digest, verify.id, prefix].join('/');
  const record = ctx.records.get(key) ?? await ctx.artifact(item, prefix + '-business-verification.json');
  if (record) ctx.records.set(key, record);
  const stage = record.staging?.[target];
  if (![1, 2].includes(record.schema) || record.target !== target || !requiredChecks[target].every(key => record.checks?.[key] === true) ||
      !Object.values(record.checks).every(value => value === true) || stage?.sha !== source.head_sha ||
      stage.run_id !== source.id || stage.run_attempt !== source.run_attempt) {
    return ctx.missing(target + ' 工件校验、部署版本或尝试不符');
  }
  ctx.note(target, '验收工件', item.id, stage.sha, stage.run_id + '/' + stage.run_attempt);
  if (record.schema === 1) {
    if (latest) ctx.missing(target + ' 缺 business_observations，请提供同版 schema 2 实测工件');
    return;
  }
  const { validateObservations } = await import('./release-gate/business-observations.mjs');
  const backend = record.staging.api;
  if (record.origin !== 'https://staging-autopilot.zenjoymedia.media' ||
      (latest && target === 'dashboard' && (!latest.api || backend?.sha !== latest.api.head_sha ||
        backend.run_id !== latest.api.id || backend.run_attempt !== latest.api.run_attempt))) {
    return ctx.missing(target + ' 实测来源或配套 API 版本与尝试不符');
  }
  try {
    const observed = validateObservations(record);
    ctx.note(target, '实测已核对登录、草稿保存和恢复，非正式裁定');
    if (!observed.topics.total) ctx.missing(target + ' 缺 topic_list_detail，请补充选题列表与详情实测');
  } catch {
    ctx.fail(target + ' 实测校验失败，核查工件 ' + item.id + ' 的版本、权限和草稿读回');
  }
}

const staticReferences = new Map([
  ['HEAD:apps/api/src/env-registry.ts', "{ name: 'GH_TOKEN', reason: 'GitHub API 读取 token，缺则 staff-hub path health 走匿名请求，可能遇到 rate limit' },"],
  ['HEAD:apps/api/src/routes/knowledge.ts', "VALUES ($1, 'knowledge_hub', $2, $3::jsonb, 'staff-hub', 'user')"],
  ['HEAD:apps/api/src/services/staff-health.ts', "'User-Agent': 'zenithjoy-staff-hub',"],
]);

const servicePolicies = {
  停用: ['deploy-staff-hub-staging', 'promote-staff-hub-prod-hk', 'agent-line-module-build-pr',
    'ci-line-modules-build', 'lint-feature-has-smoke', 'ci-l4-playwright', 'e2e-line04-cs-work-stats',
    'e2e-acquisition-config-validation', 'cleanup-merged-artifacts', 'pilot-ubuntu-diagnostic'],
  已移除: ['ai-acceptance-capture', 'agent-preflight-e2e', 'deploy', 'deploy-us-vps', 'promote-prod', 'promote-all-prod', 'promote-prod-hk', 'rollback-prod',
    'promote-dashboard-prod', 'rollback-dashboard-prod', 'deploy-creative-canvas-staging', 'video-tools-live-acceptance'],
  仅手动: ['hangzhou-api-release', 'zenithjoy-dashboard-production', 'e2e-windows', 'agent-installpack', 'phone-review-reopen'],
  仍活动: [...Object.values(deploys), 'e2e-staff-acceptance-windows', 'e2e-staff-line-health-windows'],
};

async function legacy({ gh, run, note, missing, fail }) {
  const { workflows, total_count } = await gh('actions/workflows?per_page=100');
  if (total_count !== workflows.length) missing('工作流列表不完整');
  for (const [policy, names] of Object.entries(servicePolicies)) for (const name of names) {
    const path = '.github/workflows/' + name;
    const entries = workflows.filter(w => w.path === path + '.yml' || w.path === path + '.yaml');
    const state = entries[0]?.state;
    if (policy === '已移除') {
      if (entries.length) fail(name + ' 已退役入口重新出现');
      continue;
    }
    if (entries.length !== 1) {
      if (entries.some(w => w.state === 'active')) fail(name + ' 重复入口已启用');
      else missing(name + ' 缺唯一工作流');
      continue;
    }
    if (policy === '停用') {
      if (state === 'active') fail(name + ' 已启用');
      else if (state === 'disabled_manually') note(name, policy, state);
      else missing(name + ' 状态不明');
      continue;
    }
    if (state !== 'active') { missing(name + ' 未确认启用'); continue; }
    try {
      const yaml = await import('yaml');
      const file = await gh('contents/' + entries[0].path + '?ref=main');
      if (file.path !== entries[0].path || file.encoding !== 'base64') throw Error();
      const trigger = yaml.parse(Buffer.from(file.content, 'base64').toString()).on;
      const events = typeof trigger === 'string' ? [trigger] : Array.isArray(trigger) ? trigger : Object.keys(trigger);
      if (!events.length || !events.every(e => typeof e === 'string' && /^[a-z_]+$/.test(e))) throw Error();
      if (policy === '仅手动' && (events.length !== 1 || events[0] !== 'workflow_dispatch')) {
        fail(name + ' 仅手动入口出现自动触发 ' + events.join(','));
      } else if (policy === '仍活动' && (name.startsWith('deploy-')
        ? !Array.isArray(trigger.push?.branches) || !trigger.push.branches.includes('main')
        : !events.includes('pull_request'))) {
        missing(name + ' 缺预期自动触发');
      } else note(name, policy, events.join(','));
    } catch {
      missing(name + ' 无法核对 main 触发条件，请检查源文件和 yaml 依赖');
    }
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
  const { note, opt, connect, signal } = ctx;
  const statuses = { 账号巡检: '通过', 代码交付: '通过' };
  let scope = '代码交付';
  const fail = reason => { statuses[scope] = '失败'; ctx.fail(reason); };
  const missing = reason => {
    if (statuses[scope] !== '失败') statuses[scope] = '缺证';
    ctx.missing(reason);
  };
  const channel = { note, fail, missing };
  const workflows = ['staging-business-verification', 'phone-account-patrol', pilot, 'session-health-check'];
  const targets = Object.keys(deploys).filter(target => opt[target + '-run']);
  const deployments = Object.keys(deploys);
  let verifies;
  let remaining = workflows.length + 3 * deployments.length + targets.length;
  const deadline = performance.now() + opt.timeout;
  async function read(label, kind, ...args) {
    const budget = Math.max(1, Math.floor((deadline - performance.now()) / remaining--));
    const slice = AbortSignal.any([signal, AbortSignal.timeout(budget)]);
    try {
      slice.throwIfAborted();
      const value = await readSources(connect, slice)[kind](...args);
      if (value === undefined || (kind === 'history' && (!Array.isArray(value) || value.some(row => !row)))) throw Error();
      slice.throwIfAborted();
      return value;
    } catch (error) {
      const reason = slice.aborted ? '查询超时' : error?.status === 404 ? 'HTTP 404 未找到原件' : '数据源不可用或格式异常';
      missing(label + ' ' + reason);
    }
  }
  note('账号巡检与代码交付分列，失败次数不代表账号数。phone-account-patrol 仅合同测试，不能证明手机在线');
  for (const name of workflows) {
    scope = ['phone-account-patrol', 'session-health-check'].includes(name) ? '账号巡检' : '代码交付';
    const rows = await read(name, 'history', name);
    if (name === 'staging-business-verification') verifies = rows;
    if (!rows) continue;
    const failures = rows.filter(r => ['failure', 'timed_out'].includes(r.conclusion));
    const streak = rows.findIndex(r => !failures.includes(r));
    note(scope, name, '失败/样本', failures.length + '/' + rows.length, '连续失败', streak < 0 ? rows.length : streak);
    if (name === pilot && failures.length) {
      note(name, '历史失败记录', failures.map(r => r.id).join(','));
      if (checkRun(rows[0], name, channel)) {
        const reserved = remaining;
        remaining += 2 + failures.length;
        await checkPilot(rows[0], failures, read, channel);
        remaining = reserved;
      } else fail(name + ' 未确认恢复 ' + failures.map(r => r.id).join(','));
      continue;
    }
    if (failures.length >= 2) fail(name + ' 反复失败 ' + failures.slice(0, 3).map(r => r.id).join(','));
    if (failures.length < 2 || !failures.includes(rows[0])) checkRun(rows[0], name, channel);
  }
  scope = '代码交付';
  const latest = {};
  for (const target of deployments) {
    const name = deploys[target];
    const rows = await read(name, 'history', name);
    if (rows) latest[target] = await latestDeployment(target, rows, {
      ...channel, gh: path => {
        remaining++;
        return read(target + ' 预发作业', 'gh', path);
      },
    });
  }
  for (const target of deployments) {
    const reserved = remaining - 2;
    if (!verifies || !latest[target]) {
      remaining = reserved;
      missing(target + ' 实测待核对，请补齐预发部署与验收触发记录');
      continue;
    }
    try {
      await verifyArtifact({ ...channel, records: ctx.records,
        gh: path => read(target + ' 工件清单', 'gh', path),
        artifact: (...args) => read(target + ' 实测工件', 'artifact', ...args),
      }, target, latest[target], verifies, latest);
    } catch {
      missing(target + ' 实测工件不可读，请核对工件来源与摘要');
    }
    remaining = reserved;
  }
  for (const target of deployments) {
    const runKey = opt[target + '-run'];
    if (!runKey) { missing(target + ' 历史正式裁定缺证，已有 run_key 可用 --' + target + '-run 回放。当前业务按原单实测核对'); continue; }
    const record = await read(target + ' Brain', 'brain', 'acceptance/runs/' + encodeURIComponent(runKey));
    const source = latest[target], backend = latest.api;
    if (record === undefined) continue;
    if (!record?.run || !Array.isArray(record.checks)) {
      fail(target + ' 正式裁定原件结构校验失败');
      continue;
    }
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
      note(target, '正式裁定通过，验收格', result.check_count);
    } catch {
      fail(target + ' 正式裁定或版本校验失败，请核对冻结规程、逐格证据和同版部署尝试');
    }
  }
  note('账号巡检', statuses.账号巡检, '代码交付', statuses.代码交付);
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
  const records = new Map();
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
        await registry[row.id][1]({ opt, records, id: row.task, note, missing, fail, signal, connect, ...readSources(connect, signal) });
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
  --api-run KEY 和 --dashboard-run KEY 回放 E 的历史 Brain 预发验收原件，不能代替原单业务实测`);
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
