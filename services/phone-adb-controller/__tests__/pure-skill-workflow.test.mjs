import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {parse} from 'yaml';

const contractFor = key => parse(fs.readFileSync(new URL('../../../product-map/contracts/'+key+'.yaml', import.meta.url), 'utf8'));
const registrationFor = key => contractFor(key).implementation.foundation_registration;
const toolsFor = (key, activity) => contractFor(key).activities.find(item => item.key === activity).required_host_tools;

const nativeWorkflowKeys = [
  'douyin_video_discovery',
  'douyin_video_processing',
  'douyin_comment_scoring',
  'douyin_lead_outreach',
];

test('the four workflows freeze only central Skill files and data contracts', () => {
  const lock = JSON.parse(fs.readFileSync(new URL('../../../.skills-source.json', import.meta.url)));
  const resourceDigests = new Set();
  for (const key of nativeWorkflowKeys) {
    const profileUrl = new URL('../registered-activity/profiles/' + key + '.json', import.meta.url);
    const { profile } = JSON.parse(fs.readFileSync(profileUrl, 'utf8'));
    assert.equal(profile.skill_source.repository, lock.repository, key);
    assert.equal(profile.skill_source.revision, lock.revision, key);
    assert.equal(profile.workflow_agent.result_verifier, undefined, key);
    assert.equal(profile.workflow_agent.resource_provider, undefined, key);
    assert.equal(profile.registered_activity, undefined, key);
    assert.ok(Object.hasOwn(profile.files, profile.workflow_agent.workflow_skill), key);
    const guide = profile.workflow_agent.workflow_skill.replace(/SKILL\.md$/, 'references/foundation-managed-resources.md');
    assert.ok(profile.workflow_agent.support_files.includes(guide), key);
    assert.match(profile.files[guide], /^[a-f0-9]{64}$/, key);
    resourceDigests.add(profile.files[guide]);
    assert.ok(Object.keys(profile.files).every(file => /\.(?:md|json)$/.test(file)), key);
    assert.ok(Object.values(profile.skill_runtime.activities).every(
      activity => typeof activity.skill === 'string'
        && activity.skill.endsWith('/SKILL.md')
        && Object.hasOwn(profile.files, activity.skill),
    ), key);
  }
  assert.equal(resourceDigests.size, 1);
});

test('101 collection keeps its database evidence requirement in the contract', () => {
  const key = 'douyin_video_discovery';
  assert.equal(toolsFor(key,'collect_videos').includes('video_read'), false);
  assert.ok(registrationFor(key).activities.collect_videos.evidence_kinds.includes('pg.rows'));
});

test('102 uses scoped record tools for access and lease transitions', () => {
  const workflow = 'douyin_video_processing';
  const registration = registrationFor(workflow);
  const declared = contractFor(workflow).activities.flatMap(activity => activity.required_host_tools ?? []);
  assert.deepEqual(declared.filter(kind => /^(video_(read|claim|release)|qualification_commit|comment_commit)$/.test(kind)), []);
  for (const key of ['dedup','qualification','collection','cleanup']) {
    const grant = registration.record_stores[key];
    assert.equal(grant.upstream.activity,'collect_videos');
    assert.ok(toolsFor(workflow,key).includes('record_read'));
    if (key === 'dedup' || key === 'cleanup') {
      assert.ok(toolsFor(workflow,key).includes('record_update'));
    }
  }
});

test('103 uses registered record and outbox operations without the old execution provider', () => {
  const workflow = 'douyin_comment_scoring';
  const registration = registrationFor(workflow);
  const declared = contractFor(workflow).activities.flatMap(activity => activity.required_host_tools ?? []);
  assert.deepEqual(declared.filter(kind => /^(score_input|score_submit|lead_mark|lead_dispatch)$/.test(kind)), []);
  assert.ok(registration.activities.mark_leads.evidence_kinds.includes('dispatch.receipt'));
  assert.ok(toolsFor(workflow,'mark_leads').includes('outbox_deliver'));
});

test('104 由 Agent 现场导航，发送仅保留原单单次提交协议', () => {
  const tools = toolsFor('douyin_lead_outreach','send_dm');
  assert.ok(!tools.includes('dm_phone_step'));
  assert.ok(tools.includes('dm_commit_once'));
  assert.equal(tools.includes('outward_send_once'),false);
  assert.equal(tools.includes('phone_tap'),false);
});
