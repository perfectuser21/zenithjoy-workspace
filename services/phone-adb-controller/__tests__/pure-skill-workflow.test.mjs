import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import Ajv from 'ajv';
import {parse} from 'yaml';
import {createScopedRecordStore} from '../registered-activity/scoped-record-store.mjs';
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
  const pins = JSON.parse(fs.readFileSync(new URL('../../../product-map/workflow-skill-sources.json', import.meta.url)));
  for (const key of nativeWorkflowKeys) {
    const profileUrl = new URL('../registered-activity/profiles/' + key + '.json', import.meta.url);
    const { profile } = JSON.parse(fs.readFileSync(profileUrl, 'utf8'));
    assert.equal(profile.skill_source.repository, lock.repository, key);
    assert.match(pins[key], /^[a-f0-9]{40}$/);
    assert.equal(profile.skill_source.revision, pins[key], key);
    assert.equal(profile.workflow_agent.result_verifier, undefined, key);
    assert.equal(profile.workflow_agent.resource_provider, undefined, key);
    assert.equal(profile.registered_activity, undefined, key);
    assert.ok(Object.hasOwn(profile.files, profile.workflow_agent.workflow_skill), key);
    const methods = profile.workflow_agent.workflow_skill.replace(/SKILL\.md$/, 'references/activity-methods.json');
    const roles = {
      douyin_video_discovery: ['authorization', 'exceptions', 'cleanup', 'verification'],
      douyin_video_processing: ['inputs', 'leases', 'verification', 'qualification', 'handoff', 'receipt'],
      douyin_comment_scoring: ['inputs', 'sources', 'receipt', 'verification', 'handoff'],
      douyin_lead_outreach: [],
    };
    const support = [methods, ...roles[key].map(role => methods.replace('activity-methods.json', role + '.md'))];
    assert.deepEqual(profile.workflow_agent.support_files, support, key);
    assert.deepEqual(contractFor(key).implementation.foundation_registration.workflow_agent.support_files, support, key);
    const expected = [...support, profile.workflow_agent.workflow_skill,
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

test('102 retains the locked source URL in comments, including verified share links', async () => {
  const {policy} = policyFor('douyin_video_processing').collection.per_operation.insert;
  const vid = '7770000000000000001';
  const context = {line:'test', run_id:'sample', comment_limit:1, scope:{video_ids:[vid]}};
  for (const url of ['https://www.douyin.com/video/' + vid,
    'https://www.iesdouyin.com/share/video/' + vid + '/', 'https://v.douyin.com/short1/']) {
    let locked, inserted;
    const connection = {
      release() {},
      async query(sql, params) {
        if (sql.endsWith('FOR SHARE')) {
          const match = /"video_url" IS NOT DISTINCT FROM \$(\d+)/.exec(sql);
          locked = match && params[Number(match[1])-1];
          return {rows:[{}]};
        }
        if (sql.startsWith('SELECT count')) return {rows:[{count:0}]};
        if (sql.startsWith('INSERT')) {
          const columns = sql.split('(')[1].split(')')[0].split(', ');
          inserted = params[columns.indexOf('"source_video_url"')];
          return {rows:[{id:'one'}]};
        }
        return {rows:[]};
      },
    };
    const store = createScopedRecordStore({connect:async () => connection}, policy, context);
    const record = {dedup_key:'nick|user1|example', nickname:'nick', douyin_id:'user1',
      profile_url:'https://www.douyin.com/user/profile1', source_video:'title', comment_body:'example',
      account_type:null, comment_time:null, profile_ip:null, region:null, recipient_evidence:{}};
    if (policy.fields.includes('source_video_url')) record.source_video_url = url;
    await store.insert(record);
    assert.equal(locked, url, 'the original source must be checked with the video lock');
    assert.equal(inserted, url, 'a comment must join its source by the persisted URL');
  }
});

test('102 的资格合同允许纯音频，不能再把录屏或专用转写程序设为前置', () => {
  const activity = contractFor('douyin_video_processing').activities.find(item => item.key === 'qualification');
  const checks = activity.postconditions.map(condition => condition.asserts).join('\n');
  assert.match(checks, /1\.5 倍速/);
  assert.match(checks, /只录播放音频/);
  assert.match(checks, /不需要视频轨/);
  assert.match(checks, /百炼原始响应/);
  assert.doesNotMatch(JSON.stringify(activity), /transcribe-qwen-audio|witness_audio_original|capture_audio_original/);
});

test('102 全部拒绝时只交真实视频判定和独立核销证据，不夹带评论', () => {
  const activity = contractFor('douyin_video_processing').activities.find(item => item.key === 'collection');
  const validate = new Ajv({strict:true}).compile(activity.delivery.schema);
  const rejected = {video_id:'7710934084105148379', judgment_status:'rejected'};
  const outputs = {Comment:[], Video:[rejected]};
  const run = {scope:'scope.json', qualification:'qualification.json', readback:'readback.json'};
  const evidence = {run};
  assert.ok(validate({outputs, evidence}), JSON.stringify(validate.errors));
  for (const key of Object.keys(run)) {
    const incomplete = {...run};
    delete incomplete[key];
    assert.equal(validate({outputs, evidence:{run:incomplete}}), false, '缺少 ' + key);
  }
  assert.equal(validate({outputs:{...outputs, Comment:[{video_id:rejected.video_id}]}, evidence}), false);
  assert.equal(validate({outputs:{...outputs, Video:[{judgment_status:'rejected'}]}, evidence}), false);
  assert.equal(validate({outputs:{...outputs, Video:[rejected, rejected]}, evidence}), false);
  for (const Video of [[], [{...rejected, video_id:'fake'}], [{...rejected, judgment_status:'unknown'}],
    [{...rejected, judgment_status:'pending'}], [rejected, {...rejected, judgment_status:'matched'}]]) {
    assert.equal(validate({outputs:{Comment:[], Video}, evidence}), false);
  }
  const matched = {...rejected, judgment_status:'matched', process_status:'partial'};
  for (const Comment of [[], [{id:'comment-1', video_id:matched.video_id}]]) {
    const collect = Video => validate({outputs:{Video, Comment}, evidence:{run:{coverage:'coverage.json'}}});
    assert.ok(collect([matched]), '明确合格时允许已核零新增评论或实际采集结果');
    assert.equal(collect([{video_id:matched.video_id, process_status:'partial'}]), false, '缺判定不能交采集结果');
    assert.equal(collect([{judgment_status:'matched'}]), false, '缺 VID 不能交采集结果');
    assert.equal(collect([{...matched, video_id:'fake'}]), false);
    assert.equal(collect([matched, {...matched, video_id:'7710934084105148380'}]), false, '单 VID 不能扩批');
  }
});

test('102 全历史排除须逐活动核销范围和原件，不伪造本轮拒绝', () => {
  const doc = contractFor('douyin_video_processing');
  const ids = new Ajv().compile(doc.runtime.input_schema.properties.business.properties.scope.properties.video_ids);
  const first = '7710934084105148379';
  assert.ok(ids([first]));
  assert.equal(ids([]), false);
  assert.equal(ids([first, '7710934084105148380']), false);
  for (const key of ['dedup', 'qualification', 'collection']) {
    assert.equal(doc.activities.find(item => item.key === key).compatibility, 'breaking');
    const activity = doc.activities.find(a => a.key === key);
    const validate = new Ajv({strict:true}).compile(activity.delivery.schema);
    const metrics = {excluded_count:1, eligible_count:0};
    const outputs = {Video:[], Run:{metrics}, ...(key === 'collection' ? {Comment:[]} : {})};
    const run = {scope:'scope.json', exclusions:'exclusions.json', readback:'readback.json'};
    const evidence = {run};
    assert.ok(validate({outputs,evidence}), JSON.stringify(validate.errors));
    assert.equal(validate({outputs:{...outputs,Run:{}},evidence}), false);
    for (const change of [{excluded_count:0}, {excluded_count:2}, {eligible_count:1}]) {
      assert.equal(validate({outputs:{...outputs,Run:{metrics:{...metrics,...change}}},evidence}), false);
    }
    for (const field of Object.keys(run)) {
      const incomplete = {...run};
      delete incomplete[field];
      assert.equal(validate({outputs,evidence:{run:incomplete}}), false);
    }
    assert.equal(validate({outputs:{...outputs,Video:[{video_id:'7710934084105148379',judgment_status:'rejected'}]},evidence}), false);
    if (key === 'collection') assert.equal(validate({outputs:{...outputs,Comment:[{}]},evidence}), false);
  }
});

test('103 retains scoped comments and lead records', () => {
  const policy = policyFor('douyin_comment_scoring');
  assert.ok(policy.scoring.operations.includes('read'));
  assert.ok(policy.mark_leads.operations.includes('insert'));
});

test('104 默认仅预检和清理且无设备占用', () => {
  const current = contractFor('douyin_lead_outreach');
  assert.deepEqual(current.activities.map(a => a.key), ['preflight', 'cleanup']);
  for (const activity of current.activities) assert.deepEqual(activity.resources.locks, []);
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
      const insert = expected.collection.per_operation.insert.policy;
      assert.deepEqual(insert.fixed_fields.source_video_url,
        {path:['scope', 'video_ids', '0'], prefix:'https://www.douyin.com/video/'});
      delete insert.fixed_fields.source_video_url;
      insert.fields.push('source_video_url');
      insert.prerequisite.match.video_url = {path:['proposed', 'source_video_url']};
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
  for (const token of ['search_filters.pool', 'max_screens', 'target_new', '不翻屏', '零评论不打开']) {
    assert.ok(scope.includes(token), token);
  }
  assert.ok(slot.postconditions.some(item => item.asserts.includes('综合单列')));
});
