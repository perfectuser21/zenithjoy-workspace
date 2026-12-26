import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { REPO } from './acceptance-record.mjs';
import { validateStagingRun, verifyStaging } from './staging-evidence.mjs';

const sources = { api: 'deploy-staging-hk.yml', dashboard: 'deploy-dashboard-staging.yml' };
const api = path => JSON.parse(execFileSync('gh', ['api', path], { encoding: 'utf8', timeout: 30_000 }));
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

export async function route(run, target, request = api, sleep = wait) {
  const [source] = verifyStaging({ sha: run.head_sha, targets: target, api: request });
  requireAttempt(run, source);
  if (target === 'dashboard') {
    let peer = pairedApi(run.head_sha, request);
    while (peer && peer.status !== 'completed') {
      await sleep(30_000);
      peer = pairedApi(run.head_sha, request);
    }
    if (peer) validateStagingRun(peer, { sha: run.head_sha, workflow: sources.api });
  }
}

export function matchEvidence(run, target, evidence, runId, request = api) {
  requireAttempt(run, target === 'api' ? evidence : evidence.dashboard);
  if (target === 'dashboard') {
    const peer = pairedApi(run.head_sha, request);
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const read = path => JSON.parse(readFileSync(path, 'utf8'));
  const event = read(process.env.GITHUB_EVENT_PATH);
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
