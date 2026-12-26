import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { affected } from '../pstack-delivery.mjs';
import { REPO } from './acceptance-record.mjs';
import { validateStagingRun, verifyStaging } from './staging-evidence.mjs';

const sources = { api: 'deploy-staging-hk.yml', dashboard: 'deploy-dashboard-staging.yml' };
function api(path) {
  return JSON.parse(execFileSync('gh', ['api', path], { encoding: 'utf8', timeout: 30_000 }));
}
const actions = `repos/${REPO}/actions`;

export function sourceTarget({ action, repository, workflow_run: run }) {
  const target = Object.keys(sources).find(key => run?.path === `.github/workflows/${sources[key]}`);
  if (!target || action !== 'completed' || repository?.full_name !== REPO || run.head_repository?.full_name !== REPO
      || ![run.id, run.run_attempt].every(n => Number.isSafeInteger(n) && n > 0)) {
    throw new Error('Invalid staging completion event');
  }
  validateStagingRun(run, { sha: run.head_sha, workflow: sources[target] });
  return target;
}

function requireAttempt(run, observed) {
  if (observed?.sha !== run.head_sha || observed.run_id !== run.id || observed.run_attempt !== run.run_attempt) {
    throw new Error('Staging deployment changed since the completion event');
  }
}

function pairedApi(sha, request) {
  const { workflow_runs } = request(`${actions}/workflows/${sources.api}/runs?head_sha=${sha}&branch=main&per_page=100`);
  return workflow_runs.sort((a, b) => b.id - a.id)[0];
}

function validRange(before, after, sha) {
  return after === sha && before !== after &&
    [before, after].every(value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value) && value !== '0'.repeat(40));
}

function recordImpact({ ref, before, after }) {
  const { GITHUB_RUN_ID: id, GITHUB_RUN_ATTEMPT: attempt, GITHUB_SHA, GITHUB_OUTPUT } = process.env;
  if (process.env.GITHUB_EVENT_NAME !== 'push' || ref !== 'refs/heads/main' ||
      !validRange(before, after, GITHUB_SHA) || ![id, attempt].every(n => /^[1-9]\d*$/.test(n))) {
    throw new Error('Invalid Dashboard push impact coordinates');
  }
  const paths = execFileSync('git', ['diff', '--no-renames', '--name-only', '-z', before, after, '--'],
    { encoding: 'utf8' }).split('\0');
  const shared = affected(paths).includes('api') || paths.some(path =>
    path.startsWith('apps/api/') || path.startsWith('product-map/generated/') ||
    path === '.github/workflows/deploy-staging-hk.yml' ||
    path === '.github/workflows/scripts/payment-public-check.mjs' ||
    path === '.github/workflows/scripts/smoke/payment-smoke.sh');
  appendFileSync(GITHUB_OUTPUT, `name=staging-impact-${id}-${attempt}-${before}-${after}-${shared ? 'api' : 'solo'}\n`);
}

function expectsApi(run, request) {
  if (run.event !== 'push') return false;
  const { artifacts, total_count } = request(`${actions}/runs/${run.id}/artifacts?per_page=100`);
  const prefix = `staging-impact-${run.id}-${run.run_attempt}-`;
  const matches = artifacts?.filter(item => item.name?.startsWith(prefix));
  if (matches?.length !== 1 || total_count !== artifacts.length) {
    throw new Error('Missing or ambiguous Dashboard push impact');
  }
  const [artifact] = matches;
  const [before, after, impact, extra] = artifact.name.slice(prefix.length).split('-');
  if (artifact.expired !== false || artifact.workflow_run?.id !== run.id ||
      artifact.workflow_run.head_sha !== run.head_sha || !validRange(before, after, run.head_sha) ||
      !['api', 'solo'].includes(impact) || extra !== undefined) {
    throw new Error('Invalid Dashboard push impact');
  }
  return impact === 'api';
}

export async function route(run, target, request = api, sleep = wait) {
  const [source] = verifyStaging({ sha: run.head_sha, targets: target, api: request });
  requireAttempt(run, source);
  if (target === 'dashboard') {
    const required = expectsApi(run, request);
    let peer = pairedApi(run.head_sha, request);
    if (!peer && !required) return;
    for (let polls = 0; peer?.status !== 'completed'; polls++) {
      if (polls >= 90) throw new Error('Timed out waiting for paired API deployment');
      await sleep(30_000);
      peer = pairedApi(run.head_sha, request);
    }
    validateStagingRun(peer, { sha: run.head_sha, workflow: sources.api });
  }
}

export function matchEvidence(run, target, evidence, runId, request = api) {
  requireAttempt(run, target === 'api' ? evidence : evidence.dashboard);
  if (target === 'dashboard') {
    const required = expectsApi(run, request);
    const peer = pairedApi(run.head_sha, request);
    if (!peer && required) throw new Error('Missing paired API deployment');
    if (peer) {
      validateStagingRun(peer, { sha: run.head_sha, workflow: sources.api });
      requireAttempt(peer, evidence.api);
    }
  }
  const title = `Staging ${run.id}/${run.run_attempt}`;
  const endpoint = `${actions}/workflows/staging-business-verification.yml/runs?event=workflow_run&per_page=100`;
  for (let page = 1; page <= 10; page++) {
    const { workflow_runs } = request(`${endpoint}&page=${page}`);
    if (workflow_runs.some(item => item.id < runId && item.display_title === title)) {
      throw new Error(`Duplicate automatic verification of ${title}`);
    }
    if (workflow_runs.length < 100 || workflow_runs.some(item => item.id < run.id)) return;
  }
  throw new Error('Cannot exclude duplicate staging events');
}

async function main() {
  const read = path => JSON.parse(readFileSync(path, 'utf8'));
  const event = read(process.env.GITHUB_EVENT_PATH);
  if (process.argv[2] === 'impact') return recordImpact(event);
  const target = sourceTarget(event);
  const run = event.workflow_run;
  if (process.env.GITHUB_RUN_ATTEMPT !== '1') throw new Error('Use manual verification to retry');
  if (process.argv[2]) {
    if (process.argv[2] !== target) throw new Error('Incorrect verification target');
    matchEvidence(run, target, read(process.argv[3]), Number(process.env.GITHUB_RUN_ID));
  } else {
    await route(run, target);
    appendFileSync(process.env.GITHUB_OUTPUT, `target=${target}\n`);
  }
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${target} ${run.head_sha} deployment ${run.id}/${run.run_attempt}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
