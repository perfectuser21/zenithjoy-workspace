import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { changes } from '../pstack-delivery.mjs';
import { REPO } from './acceptance-record.mjs';
import { validateStagingRun, latestStagingRuns, deploymentJobSucceeded, stagingQuery } from './staging-evidence.mjs';

const sources = { api: 'deploy-staging-hk.yml', dashboard: 'deploy-dashboard-staging.yml' };
function api(path) {
  return JSON.parse(execFileSync('gh', stagingQuery(path), { encoding: 'utf8', timeout: 30_000 }));
}
const actions = `repos/${REPO}/actions`;

function requireSource(run, target, sha) {
  if (!Object.hasOwn(sources, target) || run.head_repository?.full_name !== REPO ||
      ![run.id, run.run_attempt].every(n => Number.isSafeInteger(n) && n > 0)) {
    throw new Error('Invalid staging job source');
  }
  validateStagingRun(run, { sha, workflow: sources[target] });
}

export function sourceTarget({ action, repository, workflow_run: run }) {
  if (action !== 'completed' || repository?.full_name !== REPO) throw new Error('Invalid staging completion event');
  const target = Object.keys(sources).find(key => run?.path === `.github/workflows/${sources[key]}`);
  requireSource(run, target, run?.head_sha);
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

function pushTargets(event, target) {
  const env = process.env;
  const ref = 'refs/heads/main';
  if (!Object.hasOwn(sources, target)) throw new Error('Unknown staging target');
  if (env.GITHUB_EVENT_NAME !== 'push' || env.GITHUB_REF !== ref || event?.ref !== ref ||
      env.GITHUB_REPOSITORY !== REPO || event.repository?.full_name !== REPO ||
      env.GITHUB_WORKFLOW_REF !== `${REPO}/.github/workflows/${sources[target]}@${ref}` ||
      env.GITHUB_WORKFLOW_SHA !== env.GITHUB_SHA || event.forced || event.deleted || event.created ||
      !validRange(event.before, event.after, env.GITHUB_SHA)) return null;
  try {
    if (execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() !== event.after) return null;
    return changes(event.after, event.before, { push: true });
  } catch (error) {
    console.error('Cannot determine staging impact', error.message);
    return null;
  }
}

function recordImpact(event) {
  const { GITHUB_RUN_ID: id, GITHUB_RUN_ATTEMPT: attempt, GITHUB_OUTPUT } = process.env;
  if (![id, attempt].every(n => /^[1-9]\d*$/.test(n))) throw new Error('Invalid Dashboard push impact coordinates');
  const targets = pushTargets(event, 'dashboard');
  const range = targets ? `${event.before}-${event.after}-${targets.includes('api') ? 'api' : 'solo'}` : 'unknown';
  appendFileSync(GITHUB_OUTPUT, `name=staging-impact-${id}-${attempt}-${range}\n`);
}

function deployed(run, target, request, sha = run.head_sha) {
  requireSource(run, target, sha);
  return deploymentJobSucceeded(run, target, request);
}

function pairedDeployment(peer, sha, required, request) {
  if (peer && deployed(peer, 'api', request, sha)) return true;
  if (required) throw new Error('Missing paired API deployment');
  return false;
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
  const [source] = latestStagingRuns({ sha: run.head_sha, targets: target, api: request });
  requireAttempt(run, { sha: source.run.head_sha, run_id: source.run.id, run_attempt: source.run.run_attempt });
  if (source.run.event !== run.event) throw new Error('Staging event changed');
  if (!deployed(run, target, request)) return false;
  if (target === 'dashboard') {
    const required = expectsApi(run, request);
    let peer = pairedApi(run.head_sha, request);
    if (!peer && !required) return true;
    for (let polls = 0; peer?.status !== 'completed'; polls++) {
      if (polls >= 90) throw new Error('Timed out waiting for paired API deployment');
      await sleep(30_000);
      peer = pairedApi(run.head_sha, request);
    }
    pairedDeployment(peer, run.head_sha, required, request);
  }
  return true;
}

export function matchEvidence(run, target, evidence, runId, request = api) {
  requireAttempt(run, target === 'api' ? evidence : evidence.dashboard);
  if (!deployed(run, target, request)) throw new Error('Skipped deployment has no evidence');
  if (target === 'dashboard') {
    const required = expectsApi(run, request);
    const peer = pairedApi(run.head_sha, request);
    if (pairedDeployment(peer, run.head_sha, required, request)) requireAttempt(peer, evidence.api);
    else if (peer && evidence.api?.run_id === peer.id) throw new Error('Skipped API cannot supply deployment evidence');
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
  if (['plan', 'impact'].includes(process.argv[2])) {
    let event;
    try {
      event = read(process.env.GITHUB_EVENT_PATH);
    } catch (error) {
      console.error('Cannot read staging event', error.message);
    }
    if (process.argv[2] === 'impact') return recordImpact(event);
    const target = process.argv[3];
    const deploy = pushTargets(event, target)?.includes(target) ?? true;
    return appendFileSync(process.env.GITHUB_OUTPUT, `deploy=${deploy}\n`);
  }
  const event = read(process.env.GITHUB_EVENT_PATH);
  const target = sourceTarget(event);
  const run = event.workflow_run;
  if (process.env.GITHUB_RUN_ATTEMPT !== '1') throw new Error('Use manual verification to retry');
  if (process.argv[2]) {
    if (process.argv[2] !== target) throw new Error('Incorrect verification target');
    matchEvidence(run, target, read(process.argv[3]), Number(process.env.GITHUB_RUN_ID));
  } else {
    if (!await route(run, target)) return;
    appendFileSync(process.env.GITHUB_OUTPUT, `target=${target}\n`);
  }
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${target} ${run.head_sha} deployment ${run.id}/${run.run_attempt}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
