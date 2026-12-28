import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { verifyTargetRelease } from '../services/phone-adb-controller/deployment-targets.mjs';
import { verifyBusinessAdmission } from '../services/phone-adb-controller/deployment-business-admission.mjs';
import { DEPLOY_HOSTS, WORKFLOWS, brainRequest, readDeploymentToken } from '../services/phone-adb-controller/deployment-preflight.mjs';
import { hasBilibiliPilotSource, readArchivedDeploymentSource } from '../services/phone-adb-controller/deployment-fixed-source.mjs';
import { BILIBILI_WORKFLOW } from '../services/phone-adb-controller/bilibili-verify-release.mjs';
import { usesTaskContract, readTask, verifyOrigin, stagingTaskEvidence, readStagingHistory, missingAdjudication, verifyStagingOrigin } from './release-gate/staging-task.mjs';
import { collectPhoneEvidence } from './release-gate/phone-evidence.mjs';
import { history } from './release-gate/replay-history.mjs';
import { REPO, validateAcceptance } from './release-gate/acceptance-record.mjs';
import { hzApiStagingEvidence } from './release-gate/hz-api-staging-evidence.mjs';
import { dashboardStagingEvidence } from './release-gate/dashboard-staging-evidence.mjs';

export const criterion = '读回本次 main 合并版本的预发部署与真实业务验收';
const sharedBuildInput = /^(package(-lock)?\.json|tsconfig\.base\.json|apps\/[^/]+\/package\.json|scripts\/security\/picomatch-remediation\/packages\/[^/]*\.patched\.tgz)$/;
const routes = {
  phone: /^(services\/phone-adb-controller\/|product-map\/workflow-skill-sources\.json$|\.skills-source\.json$)/,
  api: /^(\.github\/workflows\/(deploy-staging-hk\.yml|scripts\/(payment-public-check\.mjs|smoke\/payment-smoke\.sh))$|apps\/api\/|deploy\/docker-compose\.staging-api\.yml$|scripts\/deploy\/(hk-api-staging\.sh|staging-ci-migration-proof\.sh|staging-image-identity\.py|staging-measure-archive\.py|video-tools-release\.mjs|staging-cos-delivery\.py|hz-api-candidate\.py)$)/,
  dashboard: /^(\.github\/workflows\/(deploy-dashboard-staging\.yml|scripts\/smoke\/staging-smoke\.sh)$|apps\/dashboard\/|deploy\/(nginx\.staging\.conf|docker-compose\.staging\.yml)$|scripts\/deploy\/hk-dashboard-staging\.sh$)/,
};
export function affected(paths, { push = false, legacyApi = false } = {}) {
  const shared = paths.some(path => sharedBuildInput.test(path));
  const runtime = paths.filter(path => (push && /^apps\/(api|dashboard)\//.test(path)) ||
    /^services\/phone-adb-controller\/((commander\/)?skills\/|commander\/AGENTS\.md$|config\/native-phone-reviews\/)/.test(path) ||
    !/(^|\/)(__tests__|tests|docs|__fixtures__)\/|\.(test|spec)\.[^/]+$|\.(md|rst)$/i.test(path));
  return Object.keys(routes).filter(name => (legacyApi && name === 'api') || (shared && name !== 'phone') || runtime.some(path => routes[name].test(path)));
}

function need(ok, message) {
  if (!ok) throw Error(message);
}

async function phone(sha, refs, request, evidence, root, origin) {
  const candidate = refs.release_ids ? refs : json(join(homedir(), '.config/zenithjoy/candidate-observations', sha, 'candidate.json'));
  if (candidate.source_commit || candidate.environment) {
    need(candidate.source_commit === sha && candidate.environment === 'staging:' + sha, '候选版本或环境不符');
  }
  const targets = {};
  evidence.deployments = {};
  for (const host of DEPLOY_HOSTS) {
    const id = candidate.release_ids?.[host];
    need(/^[a-f0-9-]{36}$/.test(id), host + ' 缺候选 release ID');
    const path = '/api/brain/releases/' + id;
    const { release } = await request(path);
    need(release?.id === id, 'release 身份不符');
    verifyTargetRelease(release, host, sha, null, 'staging:' + sha, root);
    const rows = release.payload.workflows;
    need(WORKFLOWS.every(w => rows.filter(row => row.workflow_id === w).length === 1), '流程覆盖不全');
    if (host === 'xian-m4') {
      need(rows.some(w => w.payload.key === BILIBILI_WORKFLOW) === hasBilibiliPilotSource(root, sha), 'B站闭包不符');
    }
    evidence.stage = 'candidate';
    const gate = await request(path + '/gate');
    need(gate.release_id === id && gate.manifest_sha256 === release.manifest_sha256 && gate.deployed === true && gate.actual_matches === true &&
      gate.current_observation_id && gate.current_observation_id === candidate.observation_ids?.[host], host + ' 部署观测不符');
    evidence.deployments[host] = { id, observation: gate.current_observation_id };
    targets[host] = { definitions: release.payload };
  }
  evidence.stage = 'deployed';
  let runIds = refs.business_run_ids, acceptanceTaskIds = refs.business_acceptance_task_ids;
  const collected = new Map();
  if (origin && runIds === undefined && acceptanceTaskIds === undefined) {
    evidence.collection = {};
    ({ runIds, acceptanceTaskIds } = await collectPhoneEvidence({
      task: origin, sha, deployments: evidence.deployments, targets, collection: evidence.collection,
      request(path) {
        if (!collected.has(path)) collected.set(path, request(path));
        return collected.get(path);
      },
    }));
  }
  evidence.business = await verifyBusinessAdmission({
    root, sha, targets,
    request: async path => {
      // 归集和准入使用同一份任务、运行与对账原件。部署 gate 仍实时复查。
      const data = await (collected.get(path) ?? request(path));
      if (path.endsWith('/gate')) {
        need(Object.values(evidence.deployments).some(d => d.id === data.release_id && d.observation === data.current_observation_id),
          '业务验收期间部署观测发生变化');
      }
      return data;
    },
    runIds, acceptanceTaskIds,
    readFile: path => readArchivedDeploymentSource(root, sha, path),
  });
  need(evidence.business.runs.every(run => run.release_id === evidence.deployments[run.target].id), '运行不属于本次安装');
}

export async function inspect(sha, names, refs, request, staging = { api: hzApiStagingEvidence, dashboard: dashboardStagingEvidence }, root = process.cwd(), { task, origin, discover = history, phoneRequest = request, phoneOrigin } = {}) {
  const result = { merge_sha: sha, targets: {}, pending: [] };
  for (const name of names) {
    const evidence = result.targets[name] = { stage: 'merged' };
    try {
      if (name === 'phone') {
        await phone(sha, refs, phoneRequest, evidence, root, phoneOrigin);
      } else if (task) {
        await stagingTaskEvidence({ task, names, target: name, sha, id: refs.staging_acceptance_task_ids?.[name],
          request, deploy: staging[name], discover, evidence });
      } else {
        const key = refs[name];
        if (typeof key !== 'string' || !/^[\w.:-]{1,180}$/.test(key) || /^\.+$/.test(key)) {
          evidence.formal = missingAdjudication(origin, names, name, key);
          try {
            evidence.deployment = await staging[name]({ sha });
            evidence.stage = 'deployed';
          } finally {
            await readStagingHistory(evidence, sha, name, discover);
          }
          throw Error(evidence.history.pending || evidence.formal.reason);
        }
        const deployment = evidence.deployment = await staging[name]({ sha });
        evidence.stage = 'deployed';
        const record = await request('/api/brain/acceptance/runs/' + key);
        evidence.business = validateAcceptance(record, {
          sha, targets: [name], runKey: key,
          apiStaging: name === 'api' ? { runId: deployment.run_id, attempt: deployment.run_attempt } : undefined,
        });
        if (name === 'dashboard') {
          const observed = record.run.detail.version_sources;
          const frontend = observed?.frontends?.find(item => item.target === name)?.deployment;
          for (const item of [frontend, observed?.backend]) {
            const live = deployment[item?.target];
            need(live && item.sha === live.sha && item.run_id === live.run_id && item.run_attempt === live.run_attempt, 'Dashboard 验收部署不符');
          }
          need(frontend.target === name && observed.backend.target === 'api', 'Dashboard 目标不符');
        }
      }
      evidence.stage = 'business_verified';
    } catch (error) {
      result.pending.push(name);
      evidence.pending = error.message;
    }
  }
  return result;
}

const run = (program, ...args) => execFileSync(program, args, { encoding: 'utf8', timeout: 30000, maxBuffer: 16 << 20 });
const shaPattern = /^[a-f0-9]{40}$/;
const json = path => JSON.parse(readFileSync(path, 'utf8'));
const brain = process.env.BRAIN_API_URL || 'http://localhost:5221';

async function get(path) {
  need(/^http:\/\/(localhost|127\.0\.0\.1):[0-9]+\/?$/.test(brain), '需要本机 Brain 端口');
  if (new URL(brain).port === '5221' && !path.startsWith('/api/brain/tasks/')) {
    const token = readDeploymentToken(join(homedir(), '.credentials/cecelia-internal.env'));
    return brainRequest(brain, token)(path);
  }
  const response = await fetch(new URL(path, brain), { redirect: 'error', signal: AbortSignal.timeout(20000) });
  need(response.ok, 'Brain HTTP ' + response.status);
  return response.json();
}

const offlineCommands = [
  'product-map:validate', 'product-map:generate', 'product-map:check', 'product-map:gp-smoke-ratchet',
  'leadgen:methods:check', 'leadgen:methods:write', 'test:product-map',
  'acceptance-spec:validate', 'acceptance-spec:generate', 'test:acceptance-spec',
];

function manifest(sha) {
  const entry = run('git', 'ls-tree', sha, '--', 'package.json');
  need(entry.startsWith('100644 blob '), '缺普通 package.json');
  const raw = run('git', 'cat-file', 'blob', sha + ':package.json');
  const value = JSON.parse(raw);
  const compact = raw.replace(/"(?:[^"\\]|\\.)*"|\s+/g, token => token.startsWith('"') ? token : '');
  need(!raw.includes('\uFFFD') && JSON.stringify(value) === compact, '清单不能无损往返');
  need(value?.scripts && typeof value.scripts === 'object' && !Array.isArray(value.scripts) &&
    Object.values(value.scripts).every(command => typeof command === 'string'), '无效 scripts');
  return value;
}

function offlineOnly(before, sha) {
  try {
    const previous = manifest(before);
    const current = manifest(sha);
    const changed = offlineCommands.filter(name => previous.scripts[name] !== current.scripts[name]);
    if (!changed.length) return false;
    for (const name of changed) {
      delete previous.scripts[name];
      delete current.scripts[name];
    }
    if (!isDeepStrictEqual(previous, current)) return false;
    if (Object.values(current.scripts).some(command => changed.some(name => command.includes(name)))) return false;
    const references = spawnSync('git', ['grep', '-F', '-q', ...changed.flatMap(name => ['-e', name]), before, sha, '--',
      'apps/*/package.json', 'apps/api/', 'apps/dashboard/', 'scripts/deploy/', 'deploy/',
      ...stagingWorkflows.keys(), '.github/workflows/scripts/smoke/', '.github/workflows/scripts/payment-public-check.mjs'], { timeout: 30000 });
    return references.status === 1;
  } catch {
    return false;
  }
}

const stagingWorkflows = new Map([
  ['.github/workflows/deploy-staging-hk.yml', 'api'],
  ['.github/workflows/deploy-dashboard-staging.yml', 'dashboard'],
]);

function deploymentSource(sha, path, target) {
  need(run('git', 'ls-tree', sha, '--', path).startsWith('100644 blob '), '预发工作流不是普通文件');
  const source = run('git', 'cat-file', 'blob', sha + ':' + path);
  need(!source.includes('\uFFFD'), '预发工作流编码不明');
  if (!target) return source;
  const plan = `  staging-impact:
    if: github.ref == 'refs/heads/main'
    permissions:
      contents: read
    runs-on: ubuntu-latest
    outputs:
      deploy: \${{ steps.plan.outputs.deploy }}
    steps:
      - uses: actions/checkout@v4
        with:
          ref: \${{ github.sha }}
          fetch-depth: 0
          persist-credentials: false
      - id: plan
        run: node scripts/release-gate/staging-trigger.mjs plan ${target}
`;
  const main = "    if: github.ref == 'refs/heads/main'";
  const conditional = "    needs: staging-impact\n" + main + " && needs.staging-impact.outputs.deploy != 'false'";
  const queue = '  cancel-in-progress: false\n  queue: max\n';
  if (!source.includes(queue) || !source.includes('jobs:\n' + plan) || !source.includes(conditional)) return source;
  return source.replace(queue, '  cancel-in-progress: false\n').replace('jobs:\n' + plan, 'jobs:\n').replace(conditional, main);
}

function workflowInput(path, before, sha) {
  const target = stagingWorkflows.get(path);
  if (!target) return true;
  try {
    return deploymentSource(before, path) !== deploymentSource(sha, path, target);
  } catch {
    return true;
  }
}

function checkCommit(sha) {
  need(typeof sha === 'string' && shaPattern.test(sha) && run('git', 'cat-file', '-t', sha).trim() === 'commit', '缺完整提交 SHA');
}

function candidateBase(base, sha) {
  checkCommit(base);
  checkCommit(sha);
  return run('git', 'merge-base', '--all', base, sha).trim();
}

export function changes(sha, base, { push = false } = {}) {
  checkCommit(sha);
  const before = base === undefined ? run('git', 'rev-parse', sha + '^1').trim() : base;
  checkCommit(before);
  need(before !== sha, '空提交范围');
  run('git', 'merge-base', '--is-ancestor', before, sha);
  const paths = run('git', 'diff', '--no-renames', '--name-only', '-z', before, sha, '--').split('\0');
  // 旧版预发按生成目录触发。回放时只读该提交的工作流，保留当时的验收范围。
  const legacyApi = paths.some(path => path.startsWith('product-map/generated/')) &&
    deploymentSource(sha, '.github/workflows/deploy-staging-hk.yml').split('\n').includes("      - 'product-map/generated/**'");
  return affected(paths.filter(path => path !== 'package.json' || !offlineOnly(before, sha))
    .filter(path => workflowInput(path, before, sha)), { push, legacyApi });
}

function receipt(report, facts) {
  const directory = mkdtempSync(join(homedir(), '.pstack-delivery-'));
  const path = join(directory, 'readback.json');
  const bytes = JSON.stringify(report) + '\n';
  writeFileSync(path, bytes);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const file = join(directory, 'facts.json');
  writeFileSync(file, JSON.stringify({
    facts: [...(facts?.facts || []), criterion + ' ' + report.merge_sha],
    evidence: [...(facts?.evidence || []), { path, sha256, command: process.argv.slice(1).join(' '), result: 'PASS' }],
    dod_evidence: { ...facts?.dod_evidence, [criterion]: sha256 },
  }));
  return file;
}

export function reserve(task, names, facts, mode) {
  const selection = task.result.coding_pathway_selection;
  const reserved = selection.acceptance.includes(criterion);
  const taskContract = usesTaskContract(selection, names);
  need(!names.length || reserved, '缺冻结部署验收项，保留原单，禁止结单');
  need(!Object.hasOwn(facts?.dod_evidence || {}, criterion), '不得自行绑定预发证据');
  if (mode !== 'terminal' || taskContract) need(!Object.hasOwn(task.result.ship_candidate?.dod_evidence || {}, criterion), '后验项已被提前绑定');
  if (mode === 'replay') need(taskContract, '原单未选择 Brain tasks 合同');
  else need(!taskContract, '预发任务合同 v1 仅支持 replay 诊断，保留原单');
  return reserved;
}

export function isPhoneReadPath(path) {
  const release = /^\/api\/brain\/releases\/[a-f0-9-]{36}(\/gate)?$/;
  const run = /^\/api\/brain\/runs\/[A-Za-z0-9](?:[A-Za-z0-9_.-]|%3A){0,199}(\/definition|\/reconciliation|\?include=spans)$/;
  const task = /^\/api\/brain\/tasks\/[a-f0-9-]{36}(\/chain)?$/;
  return release.test(path) || run.test(path) || task.test(path);
}

function localPhoneRead(path) {
  need(/^http:\/\/(localhost|127\.0\.0\.1):5221\/?$/.test(brain), '手机回放仅支持本机 Brain 5221');
  need(isPhoneReadPath(path), '超出手机回放读取范围');
  return get(path);
}

async function publicBrain(path) {
  need(/^http:\/\/(localhost|127\.0\.0\.1):[0-9]+\/?$/.test(brain), '需要本机 Brain 端口');
  const response = await fetch(new URL(path, brain), { redirect: 'error', signal: AbortSignal.timeout(20000) });
  if (response.status === 404 && (await response.text()).includes('Cannot GET ' + path)) {
    throw Error('Brain 端点不可用 (HTTP 404)');
  }
  need(response.ok, 'Brain HTTP ' + response.status);
  return response.json();
}

function readPr(number) {
  need(/^[1-9]\d*$/.test(number), 'PR 编号无效');
  return JSON.parse(run('gh', 'pr', 'view', String(number), '--repo', REPO, '--json',
    'number,state,headRefOid,headRefName,baseRefName,baseRefOid,mergeCommit,isCrossRepository'));
}

export async function replay(sha, names, refs, { request = publicBrain, localPhone = false, discover = history, fetchImpl = fetch, prReader = readPr, stagingApi } = {}) {
  const reads = new Map();
  function read(path) {
    if (!path.startsWith('/api/brain/acceptance/runs/')) return request(path);
    if (!reads.has(path)) reads.set(path, request(path));
    return reads.get(path);
  }
  const live = {};
  const staging = {};
  for (const [target, verify] of Object.entries({ api: hzApiStagingEvidence, dashboard: dashboardStagingEvidence })) {
    staging[target] = () => verify({ sha, api: stagingApi, fetchImpl: async (url, options) => {
      const response = await fetchImpl(url, options);
      if (response.ok && url.endsWith(target === 'api' ? '/api/version' : '/release-sha.json')) {
        const observed = (await response.clone().json()).sha;
        if (shaPattern.test(observed)) live[target] = observed;
      }
      return response;
    } });
  }
  let task, origin;
  if (refs.origin_task_id !== undefined) {
    need(refs.staging_task_id === undefined && refs.staging_acceptance_task_ids === undefined, '普通原单与历史验收任务不能混用');
    origin = await readTask(refs.origin_task_id, read);
    reserve(origin, names, null, 'terminal');
    verifyStagingOrigin(origin, await prReader(origin.result.ship_candidate?.pr_number), sha);
  } else if (refs.staging_task_id !== undefined || refs.staging_acceptance_task_ids !== undefined) {
    task = await readTask(refs.staging_task_id, read);
    reserve(task, names, null, 'replay');
    verifyOrigin(task, await prReader(task.result.ship_candidate?.pr_number), sha);
  }
  const report = await inspect(sha, names, refs, read, staging, process.cwd(), {
    task, origin, discover, phoneRequest: localPhone ? localPhoneRead : read, phoneOrigin: localPhone ? origin : undefined,
  });
  for (const [target, evidence] of Object.entries(report.targets)) {
    if (target === 'phone') {
      try {
        const candidate = json(join(homedir(), '.config/zenithjoy/candidate-observations', sha, 'candidate.json'));
        if (candidate.source_commit === sha && candidate.environment === 'staging:' + sha &&
            candidate.business_runtime_status === 'not_evaluated') evidence.pilot_business = 'not_evaluated';
      } catch {
        evidence.pilot_business = 'unknown';
      }
      continue;
    }
    const observed = live[target];
    if (observed) {
      const advanced = observed !== sha && spawnSync('git', ['merge-base', '--is-ancestor', sha, observed]).status === 0;
      evidence.live = { sha: observed, version: observed === sha ? 'same' : advanced ? 'advanced' : 'different' };
    }
    if (evidence.formal) continue;
    const formal = evidence.formal = { run_key: 'provided', verified: evidence.stage === 'business_verified' };
    try {
      await read('/api/brain/acceptance/runs/' + refs[target]);
      formal.original = 'received';
    } catch (error) {
      formal.original = 'unavailable';
      formal.reason = error.message;
    }
    await readStagingHistory(evidence, sha, target, discover);
  }
  return report;
}

async function main([mode, number, factsPath, refsPath]) {
  if (mode === 'replay') {
    const localPhone = number === '--local-phone';
    if (localPhone) [number, factsPath] = [factsPath, refsPath];
    const names = changes(number);
    const report = await replay(number, names, factsPath ? json(factsPath) : {}, { localPhone });
    console.log(JSON.stringify(report));
    process.exitCode = report.pending.length ? 1 : 0;
    return;
  }
  need(['candidate', 'terminal'].includes(mode) && /^[1-9]\d*$/.test(number), '需要 candidate 或 terminal 和 PR 号');
  const pr = readPr(number);
  const head = run('git', 'rev-parse', 'HEAD').trim();
  need(pr.number === Number(number) && pr.headRefOid === head && pr.baseRefName === 'main' &&
    pr.isCrossRepository === false && shaPattern.test(pr.baseRefOid), 'PR 身份不符');
  const candidate = mode === 'candidate';
  need(candidate ? pr.state === 'OPEN' : ['MERGED', 'CLOSED'].includes(pr.state), 'PR 阶段不符');
  const branch = run('git', 'branch', '--show-current').trim();
  const marker = resolve(process.env.DEV_MODE_FILE || '.dev-mode.' + branch);
  const id = readFileSync(marker, 'utf8').match(/^task_id:[ \t]*([a-f0-9-]{36})[ \t]*$/m)?.[1];
  need(id, '缺任务标记');
  const task = await get('/api/brain/tasks/' + id);
  need(task.id === id && task.payload.branch === branch, '原单身份不符');
  const selection = task.result.coding_pathway_selection;
  const names = candidate ? changes(head, candidateBase(pr.baseRefOid, head)) :
    pr.state === 'MERGED' ? changes(pr.mergeCommit.oid) : [];
  if (pr.state === 'MERGED') run('git', 'merge-base', '--is-ancestor', pr.mergeCommit.oid, 'origin/main');
  let file = factsPath && factsPath !== '-' ? resolve(factsPath) : null;
  const facts = file ? json(file) : null;
  const reserved = reserve(task, names, facts, mode);
  if (pr.state === 'MERGED' && reserved) {
    const saved = task.result.ship_candidate;
    need(saved?.head_sha === head && saved.pr_number === pr.number && saved.task_id === id && saved.repo === REPO, '原候选身份不符');
    const refs = refsPath ? json(refsPath) : {};
    if (names.some(name => name === 'api' || name === 'dashboard' || name === 'phone')) {
      need(refs.origin_task_id === undefined || refs.origin_task_id === id, '预发原单 UUID 不符');
      verifyStagingOrigin(task, pr, pr.mergeCommit.oid);
    }
    const report = await inspect(pr.mergeCommit.oid, names, refs, get, undefined, process.cwd(), { origin: task, phoneOrigin: task });
    Object.assign(report, { task: id, pr: pr.number, head });
    console.error(JSON.stringify(report));
    const prior = saved.dod_evidence[criterion];
    if (!report.pending.length) {
      if (prior) need(prior === createHash('sha256').update(JSON.stringify(report) + '\n').digest('hex'), '已有部署证据不符');
      else file = receipt(report, facts);
    } else need(!prior, '已绑定证据当前无法核实，保留原单');
  }
  const skill = resolve('.claude/skills', candidate ? 'engine-ship' : 'engine-pr-watchdog');
  const args = candidate ? ['--task-id', id, '--head', head, '--actor', selection.actor] :
    ['--worktree', process.cwd(), '--expected-head', head];
  if (file) args.push('--facts-file', file);
  const child = spawnSync('python3', [join(skill, 'scripts', 'record-' + mode + '.py'),
    '--loaded-skill', join(skill, 'SKILL.md'), '--repo', REPO, '--pr', number,
    '--brain-url', brain, '--dev-mode', marker, ...args], { stdio: 'inherit' });
  process.exitCode = child.status ?? 12;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 12; });
}
