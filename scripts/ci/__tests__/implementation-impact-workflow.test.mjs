import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import YAML from 'yaml';

const path = new URL('../../../.github/workflows/implementation-impact.yml', import.meta.url);
const fixedWorkflowRevision = '095d81687079f975c65f14babc27364b4da3e374';
const fixedToolingRevision = '8dfe1b4af891879e0adbbc5d1256ae6e6da6e509';
function workflow() {
  assert.ok(existsSync(path), '必须存在真实跨仓 implementation-impact caller');
  return YAML.parse(readFileSync(path, 'utf8'));
}
test('implementation-impact 以固定提交调用受信工具，两个仓库身份不混淆', () => {
  const job = workflow().jobs.impact;
  assert.equal(job.uses, `perfectuser21/cecelia/.github/workflows/implementation-impact.yml@${fixedWorkflowRevision}`);
  assert.equal(job.with.tooling_revision, fixedToolingRevision);
  assert.equal(job.with.source_repo, 'perfectuser21/zenithjoy-workspace');
  assert.equal(job.with.scope, 'cecelia-device-patrol');
  assert.deepEqual(Object.keys(job.with).sort(), ['source_repo', 'scope', 'base_revision', 'head_revision', 'mode', 'tooling_revision'].sort());
});
test('PR 使用真实 base/head 而非合并伪提交，main 与手动运行输入明确', () => {
  const config = workflow(), job = config.jobs.impact;
  assert.deepEqual(config.on.pull_request.branches, ['main']);
  assert.deepEqual(config.on.push.branches, ['main']);
  assert.equal(config.on.workflow_dispatch.inputs.base_revision.required, true);
  assert.equal(config.on.workflow_dispatch.inputs.base_revision.type, 'string');
  assert.equal(job.with.base_revision, '${{ github.event.pull_request.base.sha || inputs.base_revision || github.event.before }}');
  assert.equal(job.with.head_revision, '${{ github.event.pull_request.head.sha || github.sha }}');
  assert.equal(job.with.mode, "${{ github.event_name == 'pull_request' && 'pr' || 'main' }}");
  assert.equal(config.on.pull_request_target, undefined);
});
test('只传约定认证和独立只读来源 token，artifact 来源校验路径和权限保持稳定', () => {
  const config = workflow(), job = config.jobs.impact;
  assert.deepEqual(config.permissions, { contents: 'read', actions: 'read' });
  assert.deepEqual(job.secrets, {
    TS_AUTHKEY: '${{ secrets.TS_AUTHKEY }}',
    CECELIA_INTERNAL_TOKEN: '${{ secrets.CECELIA_INTERNAL_TOKEN }}',
    BRAIN_DEPLOY_URL: '${{ secrets.BRAIN_DEPLOY_URL }}',
    CECELIA_ACTIONS_READ_TOKEN: '${{ secrets.CECELIA_ACTIONS_READ_TOKEN }}',
    SKILLS_SOURCE_SSH_KEY: '${{ secrets.SKILLS_SOURCE_SSH_KEY }}',
  });
  assert.equal(path.pathname.endsWith('/.github/workflows/implementation-impact.yml'), true);
  assert.equal(config.concurrency, undefined, '并发组仅由受信callee控制，防止嵌套调用自行取消');
});
test('caller协议检查永久在CI执行，不因触发路径或continue-on-error变绿', () => {
  const config = workflow(), job = config.jobs['caller-contract'];
  assert.ok(job.steps.some(step => step.run === 'node --test scripts/ci/__tests__/implementation-impact-workflow.test.mjs'));
  assert.deepEqual(config.jobs.impact.needs, ['caller-contract', 'scope-classification']);
  assert.equal(config.jobs.impact['continue-on-error'], undefined);
  assert.equal(config.on.pull_request.paths, undefined);
  assert.equal(config.on.push.paths, undefined);
});

test('Commander冻结回归固定真实Brain源码且CI不可缺席',()=>{
 const steps=workflow().jobs['caller-contract'].steps;
 const source=steps.find(s=>s.uses==='actions/checkout@v4'&&!s.with?.repository);
 assert.equal(source.with.ref,'${{ github.event.pull_request.head.sha || github.sha }}');
 const tooling=steps.find(s=>s.with?.repository==='perfectuser21/cecelia');
 const pilot=YAML.parse(readFileSync(new URL('pilot-release-verification.yml',path),'utf8'));
 assert.equal(tooling?.with.ref,pilot.jobs.verify.with.tooling_revision);
 assert.equal(tooling.with.path,'.ci-brain-tooling');assert.equal(tooling.with['persist-credentials'],false);
 const run=steps.find(s=>s.run==='node --test scripts/ci/__tests__/commander-skill-freeze.test.mjs');
 assert.equal(run?.env.COMMANDER_BRAIN_ROOT,'${{ github.workspace }}/.ci-brain-tooling');
 assert.equal(run.if,undefined);assert.equal(run['continue-on-error'],undefined);
 assert.ok(steps.some(s=>s['working-directory']==='.ci-brain-tooling'&&s.run==='npm ci --ignore-scripts --workspace packages/brain'));
});
test('固定Commander skill来源先还原，孤儿测试回归永久执行',()=>{
  const steps=workflow().jobs['caller-contract'].steps;
  const restore=steps.findIndex(step=>step.uses==='./.github/actions/skills-source');
  const freeze=steps.findIndex(step=>step.run==='node --test scripts/ci/__tests__/commander-skill-freeze.test.mjs');
  assert.ok(restore>=0&&restore<freeze,'真实冻结校验前必须还原中心固定来源');
  assert.equal(steps[restore].with['ssh-key'],'${{ secrets.SKILLS_SOURCE_SSH_KEY }}');
  assert.ok(steps.some(step=>step.run==='node --test scripts/ci/__tests__/orphan-test-workflow.test.mjs'));
});
