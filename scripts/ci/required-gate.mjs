#!/usr/bin/env node
// The same selection contract drives all three required aggregate checks.
const epochJobs = ['epoch-resume-darwin-test', 'epoch-continuation-darwin-test', 'epoch-private-recovery-darwin-test'];
const darwinJobs = [
  'collection-phone-darwin-test', 'public-code-phone-darwin-test',
  ...epochJobs,
  'native-103-darwin-test',
];
const codeFullJobs = ['phone-workflow-test', ...darwinJobs];

export const gates = {
  wechat: {
    routes: ['cs_backend', 'android_cs'],
    conditional: { 'middleware-chain': 'cs_backend', 'android-cs': 'android_cs' },
    always: [], manual: true,
  },
  lead: { routes: ['lead', 'lead_windows'], conditional: { e2e: 'lead', 'e2e-windows': 'lead_windows' }, always: [], manual: true },
  orphan: { routes: ['orphan'], conditional: { 'playwright-orphan-consolidation': 'orphan' }, always: [], manual: true },
  android: { routes: ['android'], conditional: { 'test-and-build': 'android' }, always: [] },
  code: {
    routes: ['dashboard', 'api', 'ci', 'agent_modules', 'docs_only', 'darwin_unrelated', 'epoch_unrelated', 'staging_only'],
    conditional: {
      'dashboard-build': 'dashboard',
      'api-lint': 'api', 'line-module-build': 'agent_modules',
    },
    always: ['security', 'api-scripts-test', ...codeFullJobs],
  },
  runtime: {
    routes: ['dashboard', 'api', 'agent', 'ci', 'staff_hub', 'staff_eval'],
    conditional: { 'dashboard-test': 'dashboard', 'api-test': 'api', 'agent-test': 'agent', 'staff-hub-test': 'staff_hub' },
    always: [],
  },
  integration: {
    routes: ['api'],
    conditional: { 'api-integration-test': 'api' },
    always: [],
  },
};

export function checkGate(profile, needs, eventName = process.env.GITHUB_EVENT_NAME) {
  const contract = gates[profile];
  if (!contract) throw new Error(`Unknown gate profile: ${profile}`);
  if (needs?.changes?.result !== 'success') throw new Error('Detect Changes must succeed');
  const outputs = needs.changes.outputs;
  for (const route of contract.routes) {
    if (outputs?.[route] !== 'true' && outputs?.[route] !== 'false') throw new Error(`Invalid or missing change output: ${route}`);
  }
  if (profile === 'runtime' && outputs.staff_eval === 'false' &&
    (outputs.staff_hub === 'true' || outputs.ci === 'true' || (outputs.api === 'true' && eventName !== 'pull_request'))) {
    throw new Error('Invalid Staff Skill Evaluation selection');
  }
  const mainPush = eventName === 'push' && process.env.GITHUB_REF === 'refs/heads/main';
  const docsOnly = profile === 'code' && outputs.docs_only === 'true';
  if (docsOnly && ((eventName !== 'pull_request' && !mainPush) || contract.routes.some(route => route !== 'docs_only' && outputs[route] === 'true'))) {
    throw new Error('Invalid docs-only change selection');
  }
  const darwinUnrelated = profile === 'code' && outputs.darwin_unrelated === 'true';
  const epochUnrelated = profile === 'code' && outputs.epoch_unrelated === 'true';
  const operationsPush = mainPush && darwinUnrelated && outputs.dashboard === 'false';
  if ((darwinUnrelated || epochUnrelated) && ((eventName !== 'pull_request' && !operationsPush) || (darwinUnrelated && epochUnrelated) ||
    ['api', 'ci', 'agent_modules', 'docs_only'].some(route => outputs[route] === 'true'))) {
    throw new Error('Invalid Darwin-unrelated change selection');
  }
  const stagingOnly = profile === 'code' && outputs.staging_only === 'true';
  if (stagingOnly && (!darwinUnrelated || outputs.dashboard !== 'false')) {
    throw new Error('Invalid staging-only change selection');
  }
  const required = [...contract.always, ...Object.entries(contract.conditional)
    .filter(([, route]) => outputs[route] === 'true' || outputs.ci === 'true')
    .map(([job]) => job)];
  const failed = required.filter(job => {
    const result = needs[job]?.result;
    const maySkip = (stagingOnly && job === 'phone-workflow-test') ||
      (docsOnly && codeFullJobs.includes(job)) ||
      (darwinUnrelated && darwinJobs.includes(job)) || (epochUnrelated && epochJobs.includes(job));
    return result !== 'success' && !(maySkip && result === 'skipped');
  });
  for (const [job, state] of Object.entries(needs)) {
    if (['failure', 'cancelled'].includes(state?.result) && !failed.includes(job)) failed.push(job);
  }
  if (failed.length) throw new Error(`Required jobs did not succeed: ${failed.map(job => `${job}=${needs[job]?.result ?? 'missing'}`).join(', ')}`);
}

if (process.argv[1] && import.meta.url === new URL(process.argv[1], 'file:').href) {
  try {
    checkGate(process.argv[2], JSON.parse(process.env.GATE_NEEDS));
    console.log(`${process.argv[2]} gate PASSED`);
  } catch (error) {
    console.error(`Gate FAILED: ${error.message}`);
    process.exitCode = 1;
  }
}
