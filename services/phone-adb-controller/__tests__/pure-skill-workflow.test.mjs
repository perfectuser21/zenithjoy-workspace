import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import test from 'node:test';
import {parse} from 'yaml';
import { archivedRecordContract } from './fixtures/historical-leadgen-contract.mjs';

const contractFor = key => parse(fs.readFileSync(new URL('../../../product-map/contracts/'+key+'.yaml', import.meta.url), 'utf8'));
const policyFor = key => contractFor(key).implementation.data_policy?.activities;

const nativeWorkflowKeys = [
  'douyin_video_discovery',
  'douyin_video_processing',
  'douyin_comment_scoring',
  'douyin_lead_outreach',
];

test('the four workflows freeze only central Skill files and data contracts', () => {
  const lock = JSON.parse(fs.readFileSync(new URL('../../../.skills-source.json', import.meta.url)));
  for (const key of nativeWorkflowKeys) {
    const profileUrl = new URL('../registered-activity/profiles/' + key + '.json', import.meta.url);
    const { profile } = JSON.parse(fs.readFileSync(profileUrl, 'utf8'));
    assert.equal(profile.skill_source.repository, lock.repository, key);
    assert.equal(profile.skill_source.revision, lock.revision, key);
    assert.equal(profile.workflow_agent.result_verifier, undefined, key);
    assert.equal(profile.workflow_agent.resource_provider, undefined, key);
    assert.equal(profile.registered_activity, undefined, key);
    assert.ok(Object.hasOwn(profile.files, profile.workflow_agent.workflow_skill), key);
    const methods = profile.workflow_agent.workflow_skill.replace(/SKILL\.md$/, 'references/activity-methods.json');
    assert.deepEqual(profile.workflow_agent.support_files, [methods], key);
    const expected = [methods, profile.workflow_agent.workflow_skill,
      ...Object.values(profile.skill_runtime.activities).map(activity => activity.skill)];
    assert.deepEqual(Object.keys(profile.files).sort(), [...new Set(expected)].sort(), key);
    assert.ok(Object.keys(profile.files).every(file => /\.(?:md|json)$/.test(file)), key);
    assert.ok(Object.values(profile.skill_runtime.activities).every(
      activity => typeof activity.skill === 'string'
        && activity.skill.endsWith('/SKILL.md')
        && Object.hasOwn(profile.files, activity.skill),
    ), key);
  }
});

test('101 records real video evidence without a dedicated executor', () => {
  const workflow = 'douyin_video_discovery';
  const activity = contractFor(workflow).activities.find(item => item.key === 'collect_videos');
  assert.ok(policyFor(workflow).collect_videos.operations.includes('insert'));
  assert.ok(activity.postconditions.some(item => ["按本轮原生 PG 客户端参数化写入的原始回执"].some(prefix => item.asserts.startsWith(prefix))));
});

test('102 retains source and record policies without per-Activity tool lists', () => {
  const policy = policyFor('douyin_video_processing');
  for (const key of ['dedup','qualification','collection','cleanup']) {
    assert.equal(policy[key].upstream.activity,'collect_videos');
    assert.ok(policy[key].operations.includes('read'));
  }
});

test('102 的资格合同允许纯音频，不能再把录屏或专用转写程序设为前置', () => {
  const activity = contractFor('douyin_video_processing').activities.find(item => item.key === 'qualification');
  const checks = activity.postconditions.map(condition => condition.asserts).join('\n');
  assert.match(checks, /原生 1\.5 倍速纯音频/);
  assert.match(checks, /不录视频轨/);
  assert.match(checks, /计费前.*排除首尾跨轮/);
  assert.match(checks, /百炼原始响应/);
  assert.doesNotMatch(JSON.stringify(activity), /transcribe-qwen-audio|witness_audio_original|capture_audio_original/);
});

function replay102(activity, marker, cases) {
  const read = path => fs.readFileSync(new URL('../../../' + path, import.meta.url));
  const digest = bytes => createHash('sha256').update(bytes).digest('hex');
  const ref = contractFor('douyin_video_processing').runtime.profile_ref;
  const archive = read(ref.path);
  assert.equal('sha256:' + digest(archive), ref.digest);
  const {profile} = JSON.parse(archive);
  const path = profile.skill_runtime.activities[activity].skill;
  const bytes = read(path);
  assert.equal(digest(bytes), profile.files[path]);
  const blocks = [...bytes.toString().matchAll(/^```python\n# ([\w-]+)\n([\s\S]*?)^```$/gm)]
    .filter(match => match[1] === marker);
  assert.equal(blocks.length, 1, marker);
  const output = execFileSync('python3', ['-I', '-'], {
    input: blocks[0][2] + '\n' + cases + '\nprint("ok")\n',
    encoding: 'utf8', timeout: 10000, env: {PATH: process.env.PATH},
  });
  assert.equal(output.trim(), 'ok');
}

test('102 冻结采集方法仅交逐字核实的提交，下一条先预留复核和收尾时间', () => {
  replay102('collection', 'verified-subset-v1', `
rows = {'1':'甲', '2':'乙，乙，乙', '3':'丙', '4':'丁'}
originals = {**rows, '2':'乙,乙,乙', '5':'未提交'}
readback = {**rows, '5':'未提交'}
assert sorted(verified_subset(rows, readback, originals)) == ['1', '3', '4']
assert sorted(verified_subset(rows, readback, rows)) == sorted(rows)
del readback['4']
assert sorted(verified_subset(rows, readback, originals)) == ['1', '3']
assert remaining_margin(100, 200, 240, 250, 60, 30, 30) == 10
assert remaining_margin(110, 200, 240, 250, 60, 30, 30) == 0
assert remaining_margin(100, 200, 210, 250, 60, 30, 30) == -10
assert remaining_margin(100, 200, 240, 215, 60, 30, 30) == -5
assert remaining_margin(100, 200, 240, 215, 60, None, 30) is None
`);
});

test('102 冻结资格方法拒绝等长跨轮音频，未知提交只对账', () => {
  replay102('qualification', 'qualification-guard-v1', String.raw`
import tempfile, wave
from pathlib import Path
with tempfile.TemporaryDirectory() as root:
    def save(name, data):
        path = str(Path(root) / name)
        with wave.open(path, 'wb') as f:
            f.setparams((1, 2, 16000, 0, 'NONE', ''))
            f.writeframes(data)
        return path
    cycle = b'\x66\x01' * 549000 + b'\x33\x02' * 548920
    raw = save('raw.wav', cycle * 3)
    clip = save('clip.wav', cycle)
    shifted = save('shift.wav', cycle[12000:] + cycle[:12000])
    args = dict(duration_ms=None, display_seconds=102, loop_periods=[1097920, 1097980, 1098010],
                start=1097920, end=2195840, left=1097920, right=2195840, speed=1.5)
    assert check_slice(raw, clip, **args)
    assert not check_slice(raw, shifted, **dict(args, start=1103920, end=2201840))
    assert not check_slice(raw, shifted, **args)
    assert not check_slice(raw, clip, **dict(args, loop_periods=None))
    assert not check_slice(raw, clip, **dict(args, speed=1))
    long_clip = save('long.wav', (cycle * 2)[:3840000])
    assert check_slice(raw, long_clip, duration_ms=225000, start=0, end=1920000, left=0, right=1920000, speed=1.5)
from urllib.error import URLError
for error, kind in [(TimeoutError(), 'timeout'), (ConnectionResetError(), 'connection_reset'),
                    (URLError(TimeoutError()), 'url_timeout'), (URLError('private'), 'url_error'),
                    (ValueError('private'), 'other')]:
    assert transport_kind(error) == kind
for stage in ('prepare', 'connect', 'submit', 'response', 'decode', 'persist', 'readback'):
    assert classify(stage, 'unknown', 'ref', 1) == 'reconcile'
    assert classify(stage, 'sent', 'ref', 0) == ('resume_local' if stage in ('decode', 'persist', 'readback') else 'reconcile')
    assert classify(stage, 'not_sent', 'ref', 1) == ('recover' if stage in ('prepare', 'connect') else 'reconcile')
    assert classify(stage, 'not_sent', '', 1) != 'recover'
    assert classify(stage, 'not_sent', 'ref', 0) != 'recover'
`);
});

test('103 retains scoped comments and lead records', () => {
  const policy = policyFor('douyin_comment_scoring');
  assert.ok(policy.scoring.operations.includes('read'));
  assert.ok(policy.mark_leads.operations.includes('insert'));
});

test('104 directs the child Agent to operate the phone after a generic reservation', () => {
  const workflow = contractFor('douyin_lead_outreach');
  const send = workflow.activities.find(activity => activity.key === 'send_dm');
  const read = path => fs.readFileSync(new URL('../../../' + path, import.meta.url), 'utf8');
  const {profile} = JSON.parse(read(workflow.runtime.profile_ref.path));
  const method = profile.skill_runtime.activities.send_dm.skill;
  assert.ok(send.execution.via.includes(method));
  assert.match(read(profile.workflow_agent.workflow_skill), /获授权的子 Agent 执行业务写入/);
  assert.match(read(method), /原子登记一次尝试.*独立读回.*首次占有唯一尝试.*子 Agent.*直接执行一次/);
  assert.match(send.preconditions.join(' '), /无通用原子登记.*不点击发送/);
  const checks = send.postconditions.map(c => c.asserts).join(' ');
  assert.match(checks, /未授权.*零发送/);
  assert.match(checks, /仅实际发送路径保留 sender、baseline、draft、recipient、returned.*通用原子登记回执/);
  assert.match(checks, /结果未知.*不重发/);
});

test('四条原生 Agent Workflow 的 Activity 不指定工具白名单', () => {
  for (const workflow of nativeWorkflowKeys) {
    for (const activity of contractFor(workflow).activities) {
      assert.equal(activity.required_host_tools, undefined, `${workflow}.${activity.key}`);
      assert.equal(activity.allowed_tools, undefined, `${workflow}.${activity.key}`);
    }
  }
});


test('新数据策略保留旧合同全部授权、原子条件、审计字段与证据摘要，核对来源名称、独立视频链接身份和已核实的原评分引用', () => {
  const sources = {
    record_read:'本单参数化 PG 查询原件',
    company_snapshot:'本单冻结的公司政策快照原件',
    asr_transcribe:'本次音频对应的百炼转写原始响应',
  };
  for (const key of nativeWorkflowKeys) {
    assert.equal(contractFor(key).implementation.foundation_registration.record_stores,undefined,key);
    const prior = parse(archivedRecordContract(key)).implementation.foundation_registration.record_stores;
    if (!prior) {
      assert.equal(policyFor(key),undefined,key);
      continue;
    }
    const expected = JSON.parse(JSON.stringify(prior, (_key, value) => {
      if (value?.kind && Object.hasOwn(sources,value.kind)) {
        const {kind,...rest}=value;
        return {source:sources[kind],...rest};
      }
      if (value==='phone_tree') return '本次原生控件树';
      if (value==='phone_screenshot') return '本次原生截图';
      return value;
    }));
    if (key === 'douyin_video_processing') {
      expected.dedup.upstream.direct_record.link_identity = {
        canonical_prefix:'https://www.douyin.com/video/',
        share_prefix:'https://www.iesdouyin.com/share/video/',
        short_pattern:'^https://v\\.douyin\\.com/[A-Za-z0-9_-]{1,64}/?(?![\\s\\S])',
        content_type:'video',
      };
    }
    if (key === 'douyin_comment_scoring') {
      const mark = expected.mark_leads;
      mark.scoring_run_id = "同轮评分取本次 run_id。仅对已评分待分拣且未建立线索及配送意图的相关评论，在原运行已终止、 本单明确授权恢复且已独立核实原评分回执时，取原 judgment_config.run_id。 按 scope.prior_scoring_task_id 回查原任务，逐一匹配同租户、公司、业务线、评论 ID、102 原批次、政策版本、原文、身份与 score_sha256。 本次恢复的外部授权按 scope.delivery_decision_id 独立查 Brain 主理人决定，须有效且与同公司、同评论、原表和允许次数一致。只凭编号不得配送。 缺证或冲突停写。禁止使用调用者自报的评分编号，不改分、不重评。 新配送仍以本轮 run_id 和独立动作登记。已存在配送意图只查原动作，不重建、不重发。";
      const {lead, outbox, finalize} = mark.by_store;
      for (const fields of [lead.policy.prerequisite.match, outbox.policy.prerequisite[0].match,
        finalize.policy.update.expected_context]) {
        assert.deepEqual(fields['judgment_config.run_id'], {context: 'run_id'});
        fields['judgment_config.run_id'] = {context: 'scoring_run_id'};
      }
      assert.deepEqual(outbox.metadata.context['payload.scoring_run'], ['run_id']);
      outbox.metadata.context['payload.scoring_run'] = ['scoring_run_id'];
    }
    assert.deepEqual(policyFor(key),expected,key);
  }
});

test('102 认领续期只绑定支持同单续期的判重方法，采集不更新视频', () => {
  const key = 'douyin_video_processing';
  const slot = contractFor(key).activities.find(item => item.key === 'dedup');
  const method = slot.implementation_bindings.find(item => item.name === 'douyin-leadgen-activity-102-dedup');
  const [major, minor, patch] = method.version.split('.').map(Number);
  assert.ok(major > 0 || minor > 10 || (minor === 10 && patch >= 1), '判重方法至少需要 0.10.1');
  assert.ok(slot.side_effects.some(item => item.description?.includes('本run续期仅刷新本owner记录的更新时间')));
  assert.deepEqual(policyFor(key).dedup.operations, ['read', 'update']);
  assert.deepEqual(policyFor(key).collection.operations, ['read', 'insert']);
});

test('101 补池须显式启用，旧单仍限首屏且零评论不打开', () => {
  const slot = contractFor('douyin_video_discovery').activities.find(item => item.key === 'collect_videos');
  const scope = slot.preconditions.join(' ');
  assert.match(scope, /未显式启用补池.*首屏.*不翻屏/);
  assert.match(scope, /显式提供.*search_filters\.pool.*多屏.*target_new.*max_screens/);
  assert.match(scope, /评论数为零不打开.*仅可靠正数进入详情/);
  assert.ok(slot.postconditions.some(item => item.asserts.includes('综合单列')));
});
