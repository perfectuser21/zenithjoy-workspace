import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { validateObservations } from './business-observations.mjs';
import { REPO } from './acceptance-record.mjs';
import { validateStagingRun, stagingQuery } from './staging-evidence.mjs';

const targets = {
  api: {
    workflow: 'deploy-staging-hk.yml', prefix: 'hz-api',
    checks: ['anonymous_denied', 'login', 'outreach_settings_read', 'source_sync_state_read', 'topic_pacing_read',
      'draft_write', 'independent_readback', 'stale_version_rejected', 'safe_retry_and_cleanup'],
  },
  dashboard: {
    workflow: 'deploy-dashboard-staging.yml', prefix: 'dashboard',
    checks: ['login', 'company_profile_navigation', 'draft_write', 'independent_readback', 'cleanup_readback'],
  },
};
const verification = 'staging-business-verification.yml';
const positive = n => Number.isSafeInteger(n) && n > 0;
const fullSha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);

function github(path) {
  try {
    const zip = path.endsWith('/zip');
    const bytes = execFileSync('gh', stagingQuery('repos/' + REPO + '/' + path), {
      stdio: ['ignore', 'pipe', 'pipe'], timeout: 20000, maxBuffer: zip ? 1_000_000 : 8_000_000,
    });
    return zip ? bytes : JSON.parse(bytes);
  } catch {
    throw Error('无法读取 GitHub 历史证据');
  }
}

function readRecord(bytes, filename) {
  try {
    return JSON.parse(execFileSync('python3', ['-I', '-c', `
import io, sys, zipfile
with zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())) as archive:
    entry, = [item for item in archive.infolist() if item.filename == sys.argv[1]]
    if entry.file_size > 65536:
        sys.exit(1)
    sys.stdout.buffer.write(archive.read(entry))
`, filename], { input: bytes, stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 65536, timeout: 5000 }));
  } catch {
    throw Error('业务工件内容不可读');
  }
}

function trusted(run) {
  return positive(run?.id) && positive(run.run_attempt) && run.repository?.full_name === REPO &&
    run.head_repository?.full_name === REPO && positive(run.repository.id) && run.repository.id === run.head_repository.id;
}

function runs(api, workflow, filter) {
  const rows = [];
  const ids = new Set();
  let total;
  for (let page = 1; ; page++) {
    const result = api(`actions/workflows/${workflow}/runs?branch=main&${filter}&per_page=100&page=${page}`);
    total ??= result.total_count;
    const batch = result.workflow_runs;
    if (!Number.isSafeInteger(total) || total > 1000 || total !== result.total_count ||
        !Array.isArray(batch) || batch.length !== Math.min(100, total - rows.length)) throw Error('运行清单不完整');
    for (const run of batch) {
      if (ids.has(run.id)) throw Error('运行清单重复');
      ids.add(run.id);
      rows.push(run);
    }
    if (rows.length === total) return rows;
  }
}

function coordinates(run) {
  return { sha: run.head_sha, run_id: run.id, run_attempt: run.run_attempt };
}

function deployment(api, target, sha) {
  if (!fullSha(sha) || !['ahead', 'identical'].includes(api(`compare/${sha}...main`).status)) throw Error('版本不在 main');
  const { workflow } = targets[target];
  const [run] = runs(api, workflow, 'head_sha=' + sha).sort((a, b) => b.id - a.id);
  if (!trusted(run)) throw Error('缺可信预发运行');
  validateStagingRun(run, { sha, workflow });
  return run;
}

function matches(observed, expected) {
  return observed?.sha === expected.sha && observed.run_id === expected.run_id && observed.run_attempt === expected.run_attempt;
}

export async function history(sha, target, api = github) {
  const { prefix, checks } = targets[target];
  const deployed = deployment(api, target, sha);
  const source = coordinates(deployed);
  if (!Number.isFinite(Date.parse(deployed.created_at))) throw Error('预发运行缺创建时间');
  const filter = 'event=workflow_run&created=' + encodeURIComponent('>=' + deployed.created_at);
  const title = `Staging ${source.run_id}/${source.run_attempt}`;
  const triggers = runs(api, verification, filter).filter(r => r.display_title === title);
  const [run] = triggers;
  if (triggers.length !== 1 || !trusted(run) || run.head_branch !== 'main' || !fullSha(run.head_sha) ||
      run.path !== '.github/workflows/' + verification || run.event !== 'workflow_run' ||
      run.run_attempt !== 1 || run.status !== 'completed' || run.conclusion !== 'success') throw Error('缺可信自动验收运行');

  if (run.head_sha !== sha && (api(`compare/${sha}...${run.head_sha}`).status !== 'ahead' ||
      !['ahead', 'identical'].includes(api(`compare/${run.head_sha}...main`).status))) throw Error('验收执行版本不在 main 后继历史');

  const { artifacts, total_count } = api(`actions/runs/${run.id}/artifacts?per_page=100`);
  const items = artifacts.filter(a => a.name === `${prefix}-verification-${run.id}-${run.run_attempt}`);
  const [item] = items;
  const owner = item?.workflow_run;
  if (total_count !== artifacts.length || items.length !== 1 || !positive(item.id) || item.expired !== false ||
      owner?.id !== run.id || owner.head_sha !== run.head_sha || owner.head_branch !== 'main' ||
      owner.repository_id !== run.repository.id || owner.head_repository_id !== run.repository.id) throw Error('缺可信业务工件');
  const bytes = api(`actions/artifacts/${item.id}/zip`);
  if (item.digest !== 'sha256:' + createHash('sha256').update(bytes).digest('hex')) throw Error('工件摘要不符');
  const record = readRecord(bytes, prefix + '-business-verification.json');
  if (![1, 2].includes(record?.schema) || record.target !== target || record.origin !== 'https://staging-autopilot.zenjoymedia.media' ||
      !matches(record.staging?.[target], source) || !checks.every(key => record.checks?.[key] === true) ||
      Object.keys(record.checks).length !== checks.length) throw Error('业务工件版本、尝试或检查不符');

  const staging = { [target]: source };
  if (target === 'dashboard') {
    const backend = record.staging.api;
    if (backend?.sha !== sha && runs(api, targets.api.workflow, 'head_sha=' + sha).length) throw Error('Dashboard 未使用配套 API');
    staging.api = coordinates(deployment(api, 'api', backend?.sha));
    if (backend.sha !== sha && api(`compare/${backend.sha}...${sha}`).status !== 'ahead') throw Error('Dashboard 后端不是合并版本的祖先');
    if (!matches(backend, staging.api)) throw Error('Dashboard 后端部署不符');
  }
  const report = { schema: record.schema, staging, verification: coordinates(run),
    artifact_id: item.id, digest: item.digest, checks: record.checks };
  if (record.schema === 1) return { ...report, missing_observations: ['business_observations'] };
  const observations = validateObservations(record);
  return { ...report, observations, missing_observations: observations.topics.total ? [] : ['topic_list_detail'] };
}
