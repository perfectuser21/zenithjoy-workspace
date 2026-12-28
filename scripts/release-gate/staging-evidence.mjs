import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { REPO, parseTargets } from './acceptance-record.mjs';
const workflows = {api:'deploy-staging-hk.yml',dashboard:'deploy-dashboard-staging.yml','staff-hub':'deploy-staff-hub-staging.yml'};
function need(ok, message) { if (!ok) throw new Error(message); }
export function validateStagingRun(run, {sha, workflow}) {
  need(/^[a-f0-9]{40}$/.test(sha), '必须指定完整候选SHA');
  need(run?.repository?.full_name === REPO && run.head_sha === sha && run.head_branch === 'main', 'staging来源/版本不符');
  need(['push','workflow_dispatch'].includes(run.event) && run.path === `.github/workflows/${workflow}`, 'staging不是批准的部署入口');
  need(run.status === 'completed' && run.conclusion === 'success', 'staging部署未通过');
  return run.id;
}
const jobs = { api: '部署候选到 HK 常驻 staging :5201（不碰生产 :5200）', dashboard: 'deploy-staging-dashboard' };

export function deploymentJobSucceeded(run, target, request) {
  need([run.id, run.run_attempt].every(n => Number.isSafeInteger(n) && n > 0), 'Missing exact GitHub run and attempt');
  const page = request(`repos/${REPO}/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`);
  const matches = page.jobs.filter(job => job.name === jobs[target]);
  const [job] = matches;
  if (page.total_count !== page.jobs.length || matches.length !== 1 || job.run_id !== run.id ||
      job.run_attempt !== run.run_attempt || job.head_sha !== run.head_sha || job.head_branch !== 'main' ||
      job.status !== 'completed') throw new Error('Missing, ambiguous or mismatched deployment job');
  if (job.conclusion === 'skipped' && run.event === 'push') return false;
  if (job.conclusion !== 'success') throw new Error('Unsuccessful deployment job');
  return true;
}

export function stagingQuery(path) {
  return path.startsWith(`repos/${REPO}/compare/`) ? ['api', path, '--jq', '{status}'] : ['api', path];
}

const github = path => JSON.parse(execFileSync('gh',stagingQuery(path),{encoding:'utf8',stdio:['ignore','pipe','pipe']}));

export function latestStagingRuns({sha, targets, api}) {
  need(/^[a-f0-9]{40}$/.test(sha), '必须指定完整候选SHA');
  targets = parseTargets(targets);
  const comparison = api(`repos/${REPO}/compare/${sha}...main`);
  need(['ahead','identical'].includes(comparison.status), '候选不是main已合并版本');
  return targets.map(target => {
    const workflow = workflows[target];
    const page = api(`repos/${REPO}/actions/workflows/${workflow}/runs?head_sha=${sha}&branch=main&per_page=100`);
    // 最近同SHA的运行必须通过；旧绿不能掩盖其后的失败/进行中运行。
    const run = [...(page.workflow_runs || [])].sort((a,b) => b.id-a.id)[0];
    validateStagingRun(run,{sha,workflow});
    return {target,run};
  });
}

export function verifyStaging({sha, targets, api = github}) {
  return latestStagingRuns({sha, targets, api}).map(({target, run}) => {
    if (Object.hasOwn(jobs, target)) need(deploymentJobSucceeded(run, target, api), 'Skipped staging deployment');
    return {target,run_id:run.id,run_attempt:run.run_attempt,sha};
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const sha = process.argv[2], evidence = verifyStaging({sha,targets:process.argv[3]});
    console.log(JSON.stringify({sha,staging:evidence}));
    if (process.env.GITHUB_OUTPUT) {
      let outputs = `sha=${sha}\n`;
      const api = evidence.find(stage => stage.target === 'api');
      if (Number.isSafeInteger(api?.run_id) && api.run_id > 0
          && Number.isSafeInteger(api?.run_attempt) && api.run_attempt > 0) {
        outputs += `api_run_id=${api.run_id}\napi_run_attempt=${api.run_attempt}\n`;
      }
      appendFileSync(process.env.GITHUB_OUTPUT, outputs);
    }
  } catch(error) { console.error(error.message); process.exitCode=1; }
}
