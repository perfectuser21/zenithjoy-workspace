import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

test('Workflow 101 registers no video-specific execution provider', () => {
  const profileUrl = new URL(
    '../registered-activity/profiles/douyin_video_discovery.json',
    import.meta.url,
  );
  const { profile } = JSON.parse(fs.readFileSync(profileUrl, 'utf8'));
  const capabilities = profile.registered_activity.capabilities;
  const videoProviders = [...new Set(Object.values(capabilities))]
    .filter((entry) => /\/(?:video-row-tools|video-commit-tools)\.mjs$/.test(entry));

  assert.deepEqual(videoProviders, [], '101 must use shared tools to read and persist Activity results');
});

test('101 collection leaves independent database reads to its checker', () => {
  const profileUrl = new URL(
    '../registered-activity/profiles/douyin_video_discovery.json', import.meta.url,
  );
  const {profile} = JSON.parse(fs.readFileSync(profileUrl, 'utf8'));
  const collection = profile.skill_runtime.activities.collect_videos;
  assert.equal(collection.capability_kinds.includes('video_read'), false);
  assert.ok(collection.evidence_kinds.includes('pg.rows'));
});

test('102 uses scoped record tools for access and lease transitions', () => {
  const profileUrl = new URL(
    '../registered-activity/profiles/douyin_video_processing.json', import.meta.url,
  );
  const {profile} = JSON.parse(fs.readFileSync(profileUrl, 'utf8'));
  const capabilities = Object.keys(profile.registered_activity.capabilities);
  assert.deepEqual(capabilities.filter(kind => /^(video_(read|claim|release)|qualification_commit|comment_commit)$/.test(kind)), []);
  for (const key of ['dedup','qualification','collection','cleanup']) {
    const grant = profile.registered_activity.record_stores[key];
    assert.equal(grant.upstream.activity,'collect_videos');
    assert.ok(profile.skill_runtime.activities[key].capability_kinds.includes('record_read'));
    if (key === 'dedup' || key === 'cleanup') {
      assert.ok(profile.skill_runtime.activities[key].capability_kinds.includes('record_update'));
    }
  }
});

test('103 uses registered record and outbox operations without the old execution provider', () => {
  const profileUrl = new URL(
    '../registered-activity/profiles/douyin_comment_scoring.json', import.meta.url,
  );
  const {profile} = JSON.parse(fs.readFileSync(profileUrl, 'utf8'));
  const capabilities = profile.registered_activity.capabilities;
  assert.deepEqual(Object.keys(capabilities).filter(kind => /^(score_input|score_submit|lead_mark|lead_dispatch)$/.test(kind)), []);
  assert.ok(capabilities['dispatch.receipt'].endsWith('/outbox-delivery-tools.mjs'));
  assert.ok(profile.skill_runtime.activities.mark_leads.capability_kinds.includes('outbox_deliver'));
});

test('104 的现场导航使用原生 ADB，原单最终提交有独立回执', () => {
  const profileUrl = new URL(
    '../registered-activity/profiles/douyin_lead_outreach.json', import.meta.url,
  );
  const {profile} = JSON.parse(fs.readFileSync(profileUrl, 'utf8'));
  const tools = profile.skill_runtime.activities.send_dm.capability_kinds;
  assert.equal(tools.includes('dm_phone_step'),false);
  assert.equal(profile.skill_runtime.activities.send_dm.native_adb.access,'control');
  assert.ok(tools.includes('dm_commit_once'));
  assert.equal(tools.includes('outward_send_once'),false);
  assert.ok(tools.includes('phone_tap'));
});
