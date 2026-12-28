#!/usr/bin/env node
import { appendFileSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { gates } from './required-gate.mjs';
import { AUTHORING_FILES, greaterVersion } from './authoring-source-version.mjs';

// This document is linked from the controller README and has no runtime readers.
const standaloneDocs = new Set(['docs/android-rpa-execution-modes.md']);
const deliveryAudit = new Set([
  'scripts/delivery-audit.mjs',
  'scripts/delivery-audit.test.mjs',
  'scripts/delivery-checks.md',
]);
const sessionHealth = new Set([
  '.github/workflows/session-health-check.yml',
  '.github/workflows/scripts/__tests__/session-health.test.mjs',
  'scripts/sessions/check-health.js',
  'scripts/sessions/check-health.test.mjs',
  'scripts/sessions/report-path.test.mjs',
]);
const qrNotification = new Set([
  '.github/workflows/qr-feishu-notify-verify.yml',
  'scripts/sessions/validate-qr-notification.mjs',
  'scripts/sessions/qr-notification.test.mjs',
]);
// Release Admission Regression runs the evidence tests and their deployment consumers.
const stagingEvidence = new Set([
  'scripts/release-gate/staging-task.mjs',
  'scripts/release-gate/staging-evidence.mjs',
  ...['replay-history', 'dashboard-staging-evidence', 'hz-api-staging-evidence', 'phone-evidence', 'staging-trigger'].flatMap(name => [
    `scripts/release-gate/${name}.mjs`,
    `scripts/release-gate/__tests__/${name}.test.mjs`,
  ]),
]);
const stagingTools = new Set([
  ...stagingEvidence,
  'scripts/pstack-delivery.mjs',
  'scripts/release-gate/__tests__/pstack-delivery.test.mjs',
  'scripts/release-gate/staging-task.md',
  ...['business-observations', 'dashboard-business-smoke', 'hz-api-business-smoke'].flatMap(name => [
    `scripts/release-gate/${name}.mjs`,
    `scripts/release-gate/__tests__/${name}.test.mjs`,
  ]),
]);
const operations = [stagingTools, deliveryAudit, sessionHealth, qrNotification];
// The Linux workflow shard exercises the original-task contract.
const originalTask = new Set([
  '.github/workflows/pstack-original-task.yml',
  '.github/workflows/scripts/pstack-original-task.mjs',
  '.github/workflows/scripts/__tests__/pstack-original-task.test.mjs',
  'scripts/ci/pstack-original-task.md',
]);
const codeOperations = [...operations, originalTask];
// Neither group supplies the Dashboard, API or PostgreSQL fixtures used by Orphan.
const orphanUnrelated = [
  originalTask,
  new Set([
    '.github/workflows/ci-l3-code.yml',
    '.github/workflows/scripts/__tests__/phone-workflow-ci-sharding.test.mjs',
  ]),
];
const registrations = [
  ['pstack-original-task', '.github/workflows/scripts/__tests__/pstack-original-task.test.mjs', 'contract', 'L3', 'CI治理'],
  ['release-business-observations', 'scripts/release-gate/__tests__/business-observations.test.mjs', 'contract', 'L1', 'CI治理'],
  ['phone-origin-evidence', 'scripts/release-gate/__tests__/phone-evidence.test.mjs', 'contract', 'L1', 'CI治理'],
  ['session-health-report-path', 'scripts/sessions/report-path.test.mjs', 'unit', 'L3', '基础设施'],
];
const videoOnly = new Set([
  'apps/api/src/services/ali-video-provider.ts',
  'apps/api/src/services/wan-remake-workflow.ts',
  'apps/api/src/services/__tests__/ali-video-provider.test.ts',
  'apps/api/src/services/__tests__/ali-video-provider-boundaries.test.ts',
  'apps/api/src/services/__tests__/wan-remake-workflow.test.ts',
]);
const authoring = new Set(AUTHORING_FILES);
const dashboardSource = /^apps\/dashboard\/src\/(?:[a-zA-Z0-9_.-]+\/)*[a-zA-Z0-9_.-]+\.(?:css|ts|tsx)$/;
const dodMetadata = /^\.dod-cp-[a-zA-Z0-9_.-]+\.md$/;
const versionHeader = /^(  "version": ")([0-9.]+)(",\r?)$/m;

const githubConsumers = new Map([
  ['.github/pull_request_template.md', []],
  ['.github/dependabot.yml', []],
  ['.github/workflows/skills-source-check.yml', []],
  ['.github/workflows/skill-source-ownership.yml', []],
  ['.github/workflows/ci-l3-code.yml', ['code']],
  ['.github/workflows/ci-l4-runtime.yml', ['runtime']],
  ['.github/workflows/ci-l4-integration.yml', ['integration']],
  ['.github/workflows/wechat-cs-e2e.yml', ['wechat', 'integration']],
  ['.github/workflows/android-agent-ci.yml', ['android']],
  ['.github/workflows/e2e-line02-lead-human-handoff-windows.yml', ['lead']],
  ['.github/workflows/e2e-orphan-consolidation-windows.yml', ['orphan']],
  ['.github/workflows/e2e-dashboard-operations-windows.yml', ['runtime.dashboard']],
  ['.github/workflows/e2e-staff-skill-eval.yml', ['runtime.staff_hub']],
  ['.github/workflows/agent-installpack.yml', []],
  ['.github/workflows/agent-qr-windows-verify.yml', []],
  ['.github/workflows/scripts/manual/agent-client-encapsulation-smoke.sh', []],
  ['.github/workflows/scripts/manual/agent-core-self-upgrade-smoke.sh', []],
  ['.github/workflows/scripts/manual/agent-form-smoke.sh', []],
  ['.github/workflows/scripts/manual/installer-env-reset-smoke.sh', []],
  ['.github/workflows/scripts/line02-process-job.cs', []],
  ['.github/workflows/scripts/__tests__/line02-process-job.test.ps1', []],
  ['.github/workflows/scripts/prepare-api-media-tools.sh', ['runtime.api']],
  ['.github/workflows/scripts/prepare-agent-media-tools.sh', ['runtime.agent']],
  ['.github/workflows/scripts/line04-package-sync.py', ['runtime.agent']],
  ['.github/workflows/scripts/android-agent-contracts.sh', ['android']],
  ['.github/workflows/scripts/smoke/helpers/android-agent-contracts.py', ['android']],
  ['.github/workflows/scripts/smoke/wechat-cs-hardening-smoke.sh', ['wechat']],
  ['.github/workflows/scripts/smoke/wechat-cs-android-smoke.sh', ['wechat']],
  ['.github/workflows/scripts/lint-orphan-gate-alwayson.sh', ['orphan']],
]);

const skillPin = '.skills-source.json';
const leadgenMetadata = new Set([
  'product-map/contracts/leadgen-activity-methods.lock.json',
  'product-map/generated/contracts.json',
  'product-map/workflow-skill-sources.json',
  'services/phone-adb-controller/__tests__/douyin-inbox-review.test.mjs',
  ...['comment_scoring', 'inbox_review', 'lead_outreach', 'video_discovery', 'video_processing'].flatMap(name => [
    `product-map/contracts/douyin_${name}.yaml`,
    `services/phone-adb-controller/registered-activity/profiles/douyin_${name}.json`,
  ]),
]);

const zero = '0'.repeat(40);
function gitBuffer(...args) { return execFileSync('git', args, { maxBuffer: 64 * 1024 * 1024 }); }
function git(...args) { return gitBuffer(...args).toString('utf8'); }
function commit(sha, label) {
  if (typeof sha !== 'string' || !/^[a-fA-F0-9]{40}$/.test(sha) || sha === zero) throw new Error(`Invalid ${label} SHA`);
  git('cat-file', '-e', `${sha}^{commit}`);
  return sha;
}

function isVersionHeaderBump(oldBlob, newBlob) {
  const oldBytes = gitBuffer('cat-file', 'blob', oldBlob);
  const newBytes = gitBuffer('cat-file', 'blob', newBlob);
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
    const before = decoder.decode(oldBytes);
    const after = decoder.decode(newBytes);
    const oldHeader = versionHeader.exec(before);
    const newHeader = versionHeader.exec(after);
    if (!oldHeader || !newHeader) return false;
    const oldVersion = oldHeader[2];
    const newVersion = newHeader[2];
    return JSON.parse(before).version === oldVersion && JSON.parse(after).version === newVersion &&
      greaterVersion(newVersion, oldVersion) &&
      Buffer.from(before.replace(versionHeader, (_, prefix, _version, suffix) => prefix + newVersion + suffix)).equals(newBytes);
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof TypeError || error.message === 'AUTHORING_SOURCE_VERSION_INVALID') return false;
    throw error;
  }
}

function matchesCheckout(base, head) {
  // L2 compares against the current PR base and tests run on the checkout tree.
  return git('merge-base', base, head).trim() === base &&
    git('rev-parse', 'HEAD^{tree}') === git('rev-parse', `${head}^{tree}`);
}

function diffRows(range) {
  const records = git('diff', '--raw', '--abbrev=40', '-z', '--no-renames', '--ignore-submodules=none', ...range, '--').split('\0');
  if (records.pop() !== '' || records.length % 2) throw new Error('Invalid raw diff');
  const pattern = /^:(?<oldMode>[0-7]{6}) (?<newMode>[0-7]{6}) (?<oldBlob>[a-f0-9]{40}) (?<newBlob>[a-f0-9]{40}) (?<status>[AMDT])$/;
  const rows = [];
  for (let i = 0; i < records.length; i += 2) {
    const fields = pattern.exec(records[i])?.groups;
    if (!fields || !records[i + 1]) throw new Error('Invalid raw diff entry');
    rows.push({ path: records[i + 1], ...fields });
  }
  return rows;
}

function revisionOnly({ oldMode, newMode, oldBlob, newBlob }) {
  if (oldMode !== '100644' || newMode !== '100644') return false;
  const before = git('cat-file', 'blob', oldBlob);
  const after = git('cat-file', 'blob', newBlob);
  try {
    const lock = JSON.parse(before);
    const next = JSON.parse(after);
    const validRevision = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value) && value !== zero;
    return lock?.version === 1 && lock.repository === 'perfectuser21/zenithjoy-skills' &&
      lock.profile === 'zenithjoy' && typeof lock.loader_sha256 === 'string' && /^[a-f0-9]{64}$/.test(lock.loader_sha256) &&
      Object.keys(lock).length === 5 && JSON.stringify(lock) === before.replace(/\s/g, '') &&
      validRevision(lock.revision) && validRevision(next?.revision) && lock.revision !== next.revision &&
      before.replace(/("revision"\s*:\s*")[a-f0-9]{40}"/, (_, prefix) => prefix + next.revision + '"') === after;
  } catch (error) {
    if (error instanceof SyntaxError) return false;
    throw error;
  }
}

function versionHeadersOnly(rows) {
  const versions = rows.filter(({ path }) => authoring.has(path));
  return versions.length === 0 || (
    versions.length === AUTHORING_FILES.length && versions.every(({ oldMode, newMode, status, oldBlob, newBlob }) =>
      oldMode === '100644' && newMode === '100644' && status === 'M' && isVersionHeaderBump(oldBlob, newBlob))
  );
}

function isDocsOnlyPr(base, head, paths, rows) {
  if (!paths.some(path => standaloneDocs.has(path)) || paths.some(path => !standaloneDocs.has(path) && !authoring.has(path))) return false;
  if (!matchesCheckout(base, head)) return false;
  return rows.every(({ path, oldMode, newMode, status }) => authoring.has(path) ||
    (oldMode === '100644' && newMode === '100644' && status === 'M')) && versionHeadersOnly(rows);
}

function ordinaryFile({ path, oldMode, newMode }) {
  const modes = path.startsWith('.github/workflows/scripts/') ? ['000000', '100644', '100755'] : ['000000', '100644'];
  return modes.includes(oldMode) && modes.includes(newMode);
}

function registrationOnly({ oldBlob, newBlob, status }, files) {
  if (status !== 'M') return false;
  const before = gitBuffer('cat-file', 'blob', oldBlob);
  if (before.at(-1) !== 10) return false;
  const after = gitBuffer('cat-file', 'blob', newBlob);
  return registrations.some(([id, path, type, ci, product]) => {
    if (!files.some(file => file.path === path && file.status === 'A') || before.includes(id) || before.includes(path)) return false;
    const entry = `  - id: ${id}
    path: ${path}
    type: ${type}
    ci: ${ci}
    status: active
    product: ${product}
`;
    return after.equals(Buffer.concat([before, Buffer.from(entry)]));
  });
}

function isolatedOperations(eventName, event, base, head, rows, groups) {
  // Only the root delivery instructions can accompany a P-Stack CLI change.
  const delivery = rows.some(row => row.path === 'scripts/pstack-delivery.mjs');
  const files = rows.filter(row => row.path !== 'test-registry.yaml' &&
    !(delivery && row.path === 'AGENTS.md' && row.status === 'M'));
  if (!files.length || !groups.some(group => files.every(row => group.has(row.path)))) return false;
  if (rows.some(row => row.newMode !== '100644' || !['000000', '100644'].includes(row.oldMode))) return false;
  if (eventName === 'push') {
    if (event.ref !== 'refs/heads/main' || event.forced || git('rev-parse', 'HEAD').trim() !== head) return false;
  } else if (eventName !== 'pull_request') return false;
  const registry = rows.find(row => row.path === 'test-registry.yaml');
  return matchesCheckout(base, head) && (!registry || registrationOnly(registry, files));
}

function isEpochUnrelatedPr(base, head, paths, rows) {
  const audited = path => dashboardSource.test(path) || path === skillPin || leadgenMetadata.has(path) || githubConsumers.has(path);
  if (!paths.some(audited) || paths.some(path => !audited(path) && !dodMetadata.test(path) && !authoring.has(path))) return false;
  if (!matchesCheckout(base, head)) return false;
  return rows.every(row => authoring.has(row.path) || ordinaryFile(row)) && versionHeadersOnly(rows);
}

export function detectChanges(profile, eventName, event) {
  const contract = gates[profile];
  if (!contract) throw new Error(`Unknown gate profile: ${profile}`);
  if (eventName === 'workflow_dispatch' && contract.manual) return Object.fromEntries(contract.routes.map(route => [route, 'true']));
  let base, head, range;
  if (eventName === 'push') {
    head = commit(event.after, 'push head');
    // A branch creation has no base commit; run every check rather than guess a diff.
    if (event.before === zero) return Object.fromEntries(contract.routes.map(route => [route, String(route !== 'docs_only' && route !== 'darwin_unrelated' && route !== 'epoch_unrelated' && route !== 'staging_only')]));
    base = commit(event.before, 'push base');
    range = [base, head];
  } else if (eventName === 'pull_request') {
    base = commit(event.pull_request?.base?.sha, 'pull request base');
    head = commit(event.pull_request?.head?.sha, 'pull request head');
    range = [`${base}...${head}`];
  } else if (eventName === 'merge_group') {
    base = commit(event.merge_group?.base_sha, 'merge group base');
    head = commit(event.merge_group?.head_sha, 'merge group head');
    range = [base, head];
  } else {
    throw new Error(`Unsupported change event: ${eventName}`);
  }
  // A missing merge base, unreadable object, or any diff error must fail this job.
  const rows = diffRows(range);
  const paths = rows.map(row => row.path);
  const has = pattern => paths.some(path => pattern.test(path));
  const onlyChanged = files => eventName === 'pull_request' && rows.length > 0 &&
    rows.every(row => files.has(row.path) && ordinaryFile(row)) && matchesCheckout(base, head);
  const isolatedOps = isolatedOperations(eventName, event, base, head, rows, profile === 'code' ? codeOperations : operations);
  const github = rows.filter(row => row.path.startsWith('.github/'));
  const unknownGithub = !isolatedOps && github.some(row => !ordinaryFile(row) || !githubConsumers.has(row.path));
  const consumers = new Set(github.flatMap(row => githubConsumers.get(row.path) ?? []));
  const ci = unknownGithub || consumers.has(profile) ||
    rows.some(row => row.path === skillPin && !revisionOnly(row)) ||
    (!isolatedOps && has(/^scripts\/ci\//)) ||
    has(/^(?:scripts\/(?:skills-source\.py|ensure-(?:coding-)?skills-source\.sh)$|tsconfig\.base\.json$|package\.json$|\.npmrc$)/);
  // Root workspace installs validate the shared lock and workspace manifests.
  const rootDependencies = has(/^(?:package-lock\.json$|apps\/[^/]+\/package\.json$)/);
  // Company freeze SQL lives in phone code but is executed by required API PG.
  const companyPostgres = profile === 'integration' && has(/^services\/phone-adb-controller\/(?:company-config-(?:lib\.js|readiness\.mjs|sync-lib\.js)|__tests__\/company-config(?:-postgres|-sync)?\.test\.mjs)$/);
  // Current customer-service producer is the standalone Android RPA service.
  // Its workflow JSON and backend adapter must exercise both service and API contracts.
  const wechatCs = ci || rootDependencies || has(/^(?:services\/wechat-cs-android\/|apps\/api\/)/);
  const skipOrphan = profile === 'orphan' && ci &&
    isolatedOperations(eventName, event, base, head, rows, orphanUnrelated);
  const apiOrDashboard = has(/^apps\/(?:api|dashboard)\//);
  const windowsEvaluator = profile === 'runtime' && has(
    /^sprints\/(?:07032332-line02-account-role-unify|07032333-line02-lead-human-handoff|07281207-staff-line-health-dashboard)\/e2e-verify\.ps1$/,
  );
  const skipEpoch = profile === 'code' && eventName === 'pull_request' && !ci && isEpochUnrelatedPr(base, head, paths, rows);
  const requiresPhoneDarwin = paths.some(path => path === skillPin || leadgenMetadata.has(path));
  const selected = {
    docs_only: profile === 'code' && eventName === 'pull_request' && isDocsOnlyPr(base, head, paths, rows),
    darwin_unrelated: (skipEpoch && !requiresPhoneDarwin) || (profile === 'code' && isolatedOps),
    staging_only: profile === 'code' && isolatedOps && paths.every(path => stagingEvidence.has(path)),
    epoch_unrelated: skipEpoch && requiresPhoneDarwin,
    dashboard: ci || rootDependencies || windowsEvaluator || has(/^apps\/dashboard\//),
    api: ci || rootDependencies || companyPostgres || has(/^apps\/api\//),
    agent: ci || has(/^services\/agent\//) || has(/^apps\/api\/src\/services\/walking-skeleton\.service\.ts$/),
    agent_modules: ci || has(/^services\/agent\//),
    staff_hub: ci || rootDependencies || has(/^apps\/staff-hub\//),
    cs_backend: wechatCs,
    android_cs: wechatCs,
    lead: ci || rootDependencies || apiOrDashboard || has(/^services\/agent\/src\/line02\/reply-poller\.ts$/) || has(/^sprints\/07032333-line02-lead-human-handoff\//),
    lead_windows: false, // The existing Windows evaluator is dispatch-only.
    orphan: (ci && !skipOrphan) || rootDependencies || apiOrDashboard,
    android: ci || has(/^services\/agent-android\//),
    ci,
  };
  const enabled = route => selected[route] || consumers.has(`${profile}.${route}`);
  if (profile === 'runtime') {
    selected.staff_eval = enabled('staff_hub') || (enabled('api') && !onlyChanged(videoOnly));
  }
  return Object.fromEntries(contract.routes.map(route => [route, String(enabled(route))]));
}

if (process.argv[1] && import.meta.url === new URL(process.argv[1], 'file:').href) {
  try {
    const outputs = detectChanges(process.argv[2], process.env.GITHUB_EVENT_NAME, JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')));
    appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(outputs).map(([key, value]) => `${key}=${value}\n`).join(''));
  } catch (error) {
    console.error(`Change detection FAILED: ${error.message}`);
    process.exitCode = 1;
  }
}
