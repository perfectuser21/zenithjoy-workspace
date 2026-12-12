import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {parse} from 'yaml';

const contractFor = key => parse(fs.readFileSync(new URL('../../../product-map/contracts/'+key+'.yaml', import.meta.url), 'utf8'));
const registrationFor = key => contractFor(key).implementation.foundation_registration;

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

test('101 records real video evidence without a dedicated executor', () => {
  const workflow = 'douyin_video_discovery';
  const activity = contractFor(workflow).activities.find(item => item.key === 'collect_videos');
  assert.ok(registrationFor(workflow).record_stores.collect_videos.operations.includes('insert'));
  assert.ok(activity.postconditions.some(item => ["按本轮通用记录的写入回执"].some(prefix => item.asserts.startsWith(prefix))));
});

test('102 retains source and record policies without per-Activity tool lists', () => {
  const registration = registrationFor('douyin_video_processing');
  for (const key of ['dedup','qualification','collection','cleanup']) {
    assert.equal(registration.record_stores[key].upstream.activity,'collect_videos');
    assert.ok(registration.record_stores[key].operations.includes('read'));
  }
});

test('103 retains scoped comments and lead records', () => {
  const registration = registrationFor('douyin_comment_scoring');
  assert.ok(registration.record_stores.scoring.operations.includes('read'));
  assert.ok(registration.record_stores.mark_leads.operations.includes('insert'));
});

test('104 directs the child Agent to operate the phone after a generic reservation', () => {
  const workflow = contractFor('douyin_lead_outreach');
  const send = workflow.activities.find(activity => activity.key === 'send_dm');
  assert.match(send.execution.via, /通用原子登记/);
  assert.match(send.execution.via, /子 Agent.*直接操作/);
  assert.ok(send.postconditions.some(condition => ["本轮保留 sender、"].some(prefix => condition.asserts.startsWith(prefix))));
});

test('四条原生 Agent Workflow 的 Activity 不指定工具白名单', () => {
  for (const workflow of nativeWorkflowKeys) {
    for (const activity of contractFor(workflow).activities) {
      assert.equal(activity.required_host_tools, undefined, `${workflow}.${activity.key}`);
      assert.equal(activity.allowed_tools, undefined, `${workflow}.${activity.key}`);
    }
  }
});
