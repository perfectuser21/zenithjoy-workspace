import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import Ajv from 'ajv';
import {parse} from 'yaml';
import {readArchivedDeploymentSource} from '../deployment-fixed-source.mjs';
import {skillAcceptanceDefinition} from '../deployment-skill-acceptance.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const cli = fileURLToPath(new URL('../leadgen-foundation/build.mjs', import.meta.url));
const workflow = 'douyin_lead_outreach';

test('104 只读包沿用原工作流，只收最早三单并仅交预检和清场', t => {
  const dir = mkdtempSync(join(tmpdir(), 'readonly-104-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const env = {...process.env, GIT_ALLOW_PROTOCOL:'file', GIT_NO_LAZY_FETCH:'1'};
  const repo = join(dir, 'workspace');
  const skills = join(dir, 'skills');
  const cache = process.env.SKILLS_SOURCE_DIR || join(root, '.skills-source');
  execFileSync('git', ['clone','--quiet','--shared','--sparse',root,repo], {env});
  execFileSync('git', ['-C',repo,'remote','set-url','origin','https://github.com/perfectuser21/zenithjoy-workspace.git']);
  const pins = JSON.parse(readFileSync(join(root,'product-map/workflow-skill-sources.json')));
  const lock = JSON.parse(readFileSync(join(root,'.skills-source.json')));
  execFileSync('git', ['init','--quiet',skills], {env});
  execFileSync('git', ['-C',skills,'remote','add','origin','https://github.com/perfectuser21/zenithjoy-skills.git']);
  execFileSync('git', ['-C',skills,'fetch','--quiet','--no-tags','--depth=1',cache,...new Set([lock.revision,pins[workflow]])], {env});
  const verifier = JSON.parse(execFileSync('git',['-C',skills,'show',pins[workflow]+':distribution/verification-source.json'],{env}));
  execFileSync('git', ['-C',skills,'fetch','--quiet','--no-tags','--depth=1',cache,verifier.revision], {env});
  const build = (name, ...args) => {
    const out = join(dir, name);
    execFileSync(process.execPath, [cli, repo, skills, out, ...args], {env});
    const {workflows, components, revision, source_origins} = JSON.parse(readFileSync(join(out, 'bundle.json')));
    assert.deepEqual(workflows.map(item => item.key), [workflow]);
    const {runtime, contract_source} = workflows[0];
    const ref = runtime.profile_ref;
    const {contract, profile} = JSON.parse(readFileSync(join(out,ref.repo,ref.revision,ref.path)));
    assert.deepEqual(contract.activities.map(a => a.key), Object.keys(profile.skill_runtime.activities));
    if (name !== 'exact') {
      for (const [file, hash] of Object.entries(verifier.files)) {
        assert.deepEqual(source_origins[ref.revision+':'+file], {
          repo:'perfectuser21/zenithjoy-skills', revision:verifier.revision, path:file, digest:'sha256:'+hash,
        }, file);
      }
      const method = 'services/phone-adb-controller/skills/douyin-leadgen-104-readonly/';
      assert.equal(profile.workflow_agent.workflow_skill, method + 'SKILL.md');
      const index = method + 'references/activity-methods.json';
      assert.deepEqual(profile.workflow_agent.support_files, [index]);
      const methods = JSON.parse(readFileSync(join(out,ref.repo,ref.revision,index)));
      assert.deepEqual(methods.activities.map(a => a.activity_ref), ['preflight','cleanup'].map(k => workflow + '.' + k));
    }
    for (const activity of contract.activities) assert.ok(Array.isArray(activity.failure.needs_human.cases));
    return {slots:contract.activities.map(a => a.key), validate:new Ajv().compile(runtime.input_schema),
      source:contract_source, components, revision};
  };
  const queue = build('queue', '--readonly-104');
  assert.equal(queue.source.path, 'product-map/contracts/douyin_lead_outreach.yaml');
  const read = name => JSON.parse(execFileSync('git', ['-C',repo,'show',name], {env}));
  const pin = read('HEAD:product-map/contracts/variants/douyin_lead_outreach.readonly.json');
  assert.match(pin.revision, /^[a-f0-9]{40}$/);
  assert.equal(queue.revision, pin.revision);
  assert.equal(queue.source.revision, pin.revision);
  const summary = read(pin.revision + ':product-map/generated/contracts.json').capabilities[workflow];
  assert.deepEqual(Object.keys(summary.activities), ['preflight','cleanup']);
  assert.deepEqual(queue.slots, ['preflight','cleanup']);
  assert.ok(!queue.components.some(item => /activity-104-(send-dm|write-back)/.test(item.path)));
  const current = build('current', '--workflow', workflow);
  assert.equal(current.source.revision, execFileSync('git', ['-C',repo,'rev-parse','HEAD'], {env,encoding:'utf8'}).trim());
  assert.equal(current.source.path, queue.source.path);
  assert.deepEqual(current.slots, ['preflight','cleanup']);
  assert.deepEqual(current.validate.schema, queue.validate.schema);
  assert.deepEqual(current.components.filter(c => c.path), queue.components.filter(c => c.path));
  assert.ok(queue.components.some(c => c.kind === 'code' && c.path === 'workflow-verification/scripts/local.mjs'));
  assert.ok(!current.components.some(item => /activity-104-(send-dm|write-back)/.test(item.path)));
  const {revision: rollback} = read('HEAD:product-map/contracts/variants/douyin_lead_outreach.rollback.json');
  assert.equal(rollback, '34a5b7d94f4ac69860277a54153269c9ce6b4df4');
  execFileSync('git', ['-C',repo,'merge-base','--is-ancestor',rollback,'HEAD'], {env});
  execFileSync('git', ['-C',repo,'checkout','--quiet','--detach',rollback], {env});
  const exact = build('exact', '--workflow', workflow);
  assert.equal(exact.source.revision, rollback);
  assert.deepEqual(exact.slots, ['preflight','send_dm','write_back','cleanup']);
  const scope = {input_mode:'company_queue',company_scope:'binding_key',check_limit:3,
    order:'oldest_first',handoff_limit:1,read_only:true};
  const input = scope => ({binding_key:'demo',business:{scope}});
  assert.equal(queue.validate(input(scope)), true);
  assert.equal(exact.validate(input(scope)), false);
  for (const change of [{read_only:false},{check_limit:4},{check_limit:2},{order:'newest_first'},{send:true}]) {
    assert.equal(queue.validate(input({...scope,...change})), false);
  }
  const order = {record_id:'a',comment_id:'b',lead_id:'c',target_douyin_id:'d',profile_url:'e',
    source_102_run:'f',source_103_run:'g'};
  assert.equal(queue.validate(input(order)), false);
  assert.equal(exact.validate(input(order)), true);
  symlinkSync(skills,join(repo,'.skills-source'),'dir');
  for (const variant of [current, exact]) {
    const readSource = path => readArchivedDeploymentSource(repo,variant.revision,path);
    const contract = parse(readSource(variant.source.path).toString());
    const {skill} = skillAcceptanceDefinition(workflow,readSource,contract,repo);
    assert.deepEqual(skill.activities.map(a => a.activity_ref),variant.slots.map(slot => workflow+'.'+slot));
  }
});
