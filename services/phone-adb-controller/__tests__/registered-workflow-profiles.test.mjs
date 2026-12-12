import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, writeFileSync, mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync} from 'node:fs';
import {createHash, randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {parse} from 'yaml';
import Ajv from 'ajv';
import {freezeBinding, loadCapability} from '../registered-activity/binding.mjs';
import {createRecordTools} from '../registered-activity/record-store-tools.mjs';
import {createLinkResolutionTool} from '../registered-activity/link-resolution.mjs';

const root = new URL('../../../', import.meta.url);
// Preserve a release regression for installed workers rolling back to the last adapter-based definition.
const legacyRevision = 'b2bcc5971100644a1524a5c909453097fbf280cc';
const repoRoot = fileURLToPath(root);
const readLegacy = (p, revision = legacyRevision) => execFileSync('git',
  ['--no-replace-objects', '-C', repoRoot, 'show', revision + ':' + p]);
const legacyRuntimeFiles = profile => Object.entries(profile.files)
  .filter(([p]) => !p.startsWith('services/phone-adb-controller/skills/'));
const read = p => readLegacy(p).toString('utf8');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const names = ['douyin_video_discovery', 'douyin_video_processing', 'douyin_comment_scoring', 'douyin_lead_outreach'];
const counts = [3, 5, 2, 4];
const adapter = 'services/phone-adb-controller/registered-activity/adapter.mjs';
const documents = Object.fromEntries(names.map(name => [name, parse(read('product-map/contracts/' + name + '.yaml'))]));

test('101 正式入口可指定首屏单次尝试，旧首屏卡片上限仍独立生效', () => {
  const source = documents.douyin_video_discovery;
  const validate = new Ajv({strict: true, allErrors: false}).compile(source.runtime.input_schema);
  const dispatch = quota => ({binding_key: 'fixture', business: {
    keyword: '自动化测试', search_filters: {time_layer: 'one_week'}, observation_mode: 'tree_first', ...quota,
  }});
  assert.equal(validate(dispatch({max_candidates: 1})), true);
  assert.equal(validate(dispatch({max_attempts: 1})), true);
  for (const quota of [{}, {max_candidates: 1, max_attempts: 1}, {max_attempts: 0},
    {max_attempts: 101}, {max_attempts: 1.5}, {max_attempts: '1'}]) {
    assert.equal(validate(dispatch(quota)), false, JSON.stringify(quota));
  }

  const {contract, profile} = JSON.parse(read(source.runtime.profile_ref.path));
  const collect = profile.skill_runtime.activities.collect_videos;
  for (const field of ['keyword', 'search_filters', 'observation_mode', 'max_candidates', 'max_attempts']) {
    assert.ok(collect.context_keys.includes(field), field);
  }
  const acceptance = contract.activities.find(activity => activity.key === 'collect_videos').acceptance.document;
  const sampling = acceptance.preconditions.join('\n');
  assert.match(sampling, /context\.business\.max_attempts/);
  assert.match(sampling, /context\.business\.max_candidates/);
  assert.match(sampling, /前 N 个原槽位/);
});

test('四条工作流的授权把逐步观察和实际动作交给 Activity Agent', () => {
  const tools = (workflow, activity) => documents[workflow].activities
    .find(slot => slot.key === activity).required_host_tools;
  const discovery = tools('douyin_video_discovery', 'collect_videos');
  for (const tool of ['phone_tree', 'phone_screenshot', 'phone_tap', 'phone_input_focus',
    'phone_input_ime', 'phone_input_enable', 'phone_input_switch', 'phone_input_insert', 'phone_input_restore']) {
    assert.ok(discovery.includes(tool), `101 缺少独立能力 ${tool}`);
  }
  assert.equal(discovery.includes('phone_text'), false, '101 不能一次执行整套输入法切换和输入');

  for (const activity of ['dedup', 'qualification', 'collection']) {
    const processing = tools('douyin_video_processing', activity);
    for (const tool of ['phone_tree', 'phone_screenshot', 'phone_tap']) {
      assert.ok(processing.includes(tool), `102 ${activity} 缺少 ${tool}`);
    }
  }
  const {profile: processingProfile} = JSON.parse(read(documents.douyin_video_processing.runtime.profile_ref.path));
  assert.equal(processingProfile.skill_runtime.activities.dedup.native_adb.access, 'control',
    '102 判重需要单步进入同一视频的作者主页并返回');
  for (const activity of ['scoring', 'mark_leads']) {
    assert.ok(tools('douyin_comment_scoring', activity).every(tool => !tool.startsWith('phone_')),
      `103 ${activity} 不使用手机`);
  }
  const outreach = tools('douyin_lead_outreach', 'send_dm');
  assert.ok(outreach.includes('phone_tree') && outreach.includes('phone_screenshot'));
  assert.ok(outreach.includes('dm_commit_once'), '104 最终发送须有唯一提交保护');
  assert.ok(!outreach.includes('phone_tap') && !outreach.includes('phone_text') &&
    !outreach.includes('phone_input_insert'), '104 通用输入或点击不能成为另一个发送入口');
  for (const workflow of ['douyin_video_discovery', 'douyin_lead_outreach']) {
    const {profile} = JSON.parse(read(documents[workflow].runtime.profile_ref.path));
    assert.ok(Object.hasOwn(profile.files, 'services/phone-adb-controller/registered-phone-input.mjs'),
      `${workflow} 正式候选必须包含共享输入证据和恢复实现`);
    assert.ok(profile.skill_runtime.activities.cleanup.capability_kinds.includes('phone_input_restore'),
      `${workflow} 收尾必须能恢复本轮原输入法`);
    assert.equal(profile.skill_runtime.activities.cleanup.capability_kinds.includes('phone_input_insert'), false,
      `${workflow} 收尾不能再次提交文字`);
  }
});

test('四个正式包的每个 Activity 均可由严格的交付校验器编译，空交接与完整交接遵守原合同', () => {
  const ajv = new Ajv({strict: true, allErrors: false});
  const evidence = {identity: {original: 'registered-evidence/identity.json'}};
  const issues = [];
  for (const name of names) {
    const {contract} = JSON.parse(read(documents[name].runtime.profile_ref.path));
    for (const {key, acceptance} of contract.activities) {
      const schema = acceptance.document.delivery.schema;
      let validate;
      try { validate = ajv.compile(schema); } catch (error) {
        issues.push(name + '.' + key + ' ' + error.message);
        continue;
      }
      const alternative = schema.properties.outputs.anyOf?.find(branch => branch.required);
      if (!alternative) continue;
      const complete = Object.fromEntries(alternative.required.map(field => [field, {}]));
      assert.equal(validate({outputs: {}, evidence}), true, key);
      assert.equal(validate({outputs: complete, evidence}), true, key);
      for (const field of alternative.required) {
        assert.equal(validate({outputs: {...complete, [field]: false}, evidence}), false, key + '.' + field);
        const partial = {...complete, unknown: {}};
        delete partial[field];
        assert.equal(validate({outputs: partial, evidence}), false, key + '.' + field);
      }
      assert.equal(validate({outputs: complete, evidence: {}}), false, key);
    }
  }
  assert.deepEqual(issues, []);
});

test('共享预检只向后继传声明的设备状态，无法确认锁时保留未知归属', () => {
  const preflight = documents.douyin_video_processing.activities.find(slot => slot.key === 'preflight');
  const device = preflight.delivery.schema.properties.outputs.properties.Device;
  const validate = new Ajv({strict: true}).compile(device);
  const observed = {online: true, call_state: 'idle', lock_holder: 'current-task'};
  assert.equal(validate({...observed, evidence_gap: 'central lock was unavailable'}), false);
  assert.equal(validate(observed), true);
  assert.equal(validate({...observed, lock_holder: null}), true);
});

test('共享预检的冻结资源证据包含合同声明的设备字段', () => {
  for (const name of ['douyin_video_discovery', 'douyin_video_processing']) {
    const source = documents[name];
    const {contract, profile} = JSON.parse(read(source.runtime.profile_ref.path));
    const preflight = contract.activities.find(activity => activity.key === 'preflight').acceptance.document;
    const requiredFields = preflight.inputs.find(input => input.type === 'Device').fields;
    for (const field of requiredFields) {
      assert.deepEqual(profile.registered_activity.resource_identity_fields[field], [field], name + ' 缺少冻结设备字段 ' + field);
    }
  }
});

test('预检核验器独立从公司业务库核冻结业务线', () => {
  for (const name of ['douyin_video_discovery', 'douyin_video_processing']) {
    const {profile} = JSON.parse(read(documents[name].runtime.profile_ref.path));
    const {evidence_kinds, checker} = profile.skill_runtime.activities.preflight;
    assert.ok(evidence_kinds.includes('brain.task') && evidence_kinds.includes('pg.rows'), name);
    const usage = checker.evidence.provider.description;
    assert.match(usage, /Brain.*tenant_id.*binding_key/);
    assert.match(usage, /pg\.rows.*rows\.runtime_config\.routing\.line_key.*resource_assignment\.resource\.line/);
    assert.match(usage, /任一必需证据缺失或不一致.*未决/);
  }
});

test('设备双锁判据按当前授权分别查询宿主和 Brain 的同一台设备', () => {
  let reports = 0;
  for (const [key, document] of Object.entries(documents)) {
    const registration = document.implementation.foundation_registration;
    for (const slot of document.activities) {
      const [owner, activity] = slot.ref ? slot.ref.split('.') : [key, slot.key];
      const source = documents[owner].activities.find(candidate => candidate.key === activity);
      const facts = source.delivery.report.facts;
      if (!facts?.central) continue;
      assert.equal(facts.central.operation, 'brain.device_lock', key + '.' + activity);
      assert.deepEqual(facts.central.args, {});
      assert.ok(registration.activities[activity].evidence_kinds.includes('brain.device_lock'));
      if (facts.native) assert.equal(facts.native.operation, 'phone_lease');
      reports++;
    }
  }
  assert.equal(reports, 6);
});

test('评论与公司取证声明使用业务库返回的字段，单笔批准只开放给触达预检', () => {
  const processing = documents.douyin_video_processing;
  const outreach = documents.douyin_lead_outreach;
  const facts = (workflow, activity) => workflow.activities.find(slot => slot.key === activity).delivery.report.facts;
  for (const [workflow, key] of [[processing, 'dedup'], [outreach, 'preflight'], [outreach, 'send_dm']]) {
    const fields = facts(workflow, key).company.args.fields;
    assert.ok(fields.some(field => field.startsWith('rows.runtime_config.platform_accounts')), key);
    assert.ok(fields.every(field => !field.startsWith('rows.version_snapshot.')), key);
  }
  const commentFields = facts(processing, 'collection').comments.args.fields;
  for (const field of ['rows.comment_body', 'rows.source_video_url', 'rows.recipient_evidence']) {
    assert.ok(commentFields.includes(field), field);
  }
  assert.ok(!commentFields.includes('rows.body') && !commentFields.includes('rows.video_id'));
  const scoring = documents.douyin_comment_scoring;
  for (const key of ['scoring', 'mark_leads']) {
    const fields = facts(scoring, key).comments.args.fields;
    assert.ok(fields.includes('rows.intent_grade') && fields.includes('rows.recipient_evidence.sha256'));
    assert.ok(!fields.includes('rows.promoted'));
    assert.ok(scoring.activities.find(slot => slot.key === key).delivery.report.criteria.outputs_0.includes('outbox'));
  }
  for (const ref of [facts(scoring, 'mark_leads').leads, facts(outreach, 'write_back').leads]) {
    assert.ok(ref.args.fields.includes('rows.status') && !ref.args.fields.includes('rows.intent_grade'));
  }
  assert.ok(!facts(documents.douyin_video_discovery, 'collect_videos').persisted.args.fields.includes('rows.author'));
  for (const activity of outreach.activities) {
    const grant = outreach.implementation.foundation_registration.activities[activity.key];
    const preflight = activity.key === 'preflight';
    assert.equal(activity.required_host_tools.includes('outreach_preflight_read'), preflight);
    for (const fact of ['outreach.risk', 'outreach.approval']) {
      assert.equal(grant.evidence_kinds.includes(fact), preflight);
      if (preflight) assert.ok(Object.values(facts(outreach, 'preflight')).some(ref => ref.operation === fact));
    }
  }
});

test('102 判重 Actor 可从本轮冻结公司绑定加载既有公司名单能力', async t => {
  const workflow = 'douyin_video_processing';
  const {contract, profile} = JSON.parse(read(documents[workflow].runtime.profile_ref.path));
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'registered-dedup-company-')));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const task_id = randomUUID(), run_id = randomUUID();
  const cwd = path.join(dir, run_id, 'bundle');
  mkdirSync(path.join(cwd, 'registered-evidence'), {recursive:true, mode:0o700});
  // This rollback probe executes only Workspace modules. Current central Skill bytes are verified by the native release test.
  for (const [name, checksum] of legacyRuntimeFiles(profile)) {
    const source = readLegacy(name, documents[workflow].runtime.profile_ref.revision);
    assert.equal(sha(source), checksum, name);
    const destination = path.join(cwd, name);
    mkdirSync(path.dirname(destination), {recursive: true});
    writeFileSync(destination, source);
  }
  const context = {company_id:randomUUID(), tenant_id:randomUUID(), line:'yuesheng', host:'mmv',
    profile:'fixture', serial:'hardware', adb_serial:'127.0.0.1:15555', account:'fixture-account'};
  const config = JSON.stringify({machine_id:'fixture',
    bindings:{local:{allowed_workflows:['102'], context}}});
  const configPath = path.join(dir,'machine.json');
  writeFileSync(configPath, config, {mode:0o600});
  const run = {task_id, run_id, contract, deadline_ms:Date.now()+60000,
    input:{run_tag:run_id, binding_key:'local', business:{}}};
  const proof = freezeBinding({profile:{...profile,cwd}, run, environment:{
    LEADGEN_HOST_CONFIG:configPath, LEADGEN_HOST_CONFIG_SHA256:sha(config), LEADGEN_MACHINE_ID:'fixture',
  }});
  const identity = JSON.parse(readFileSync(path.join(cwd, proof.resource_identity_ref), 'utf8'));
  assert.equal(identity.host, context.host);
  assert.equal(identity.line, context.line);
  const probe = (activityKey, kind='company_snapshot') => ({cwd, context:proof, identity:{task_id,run_id,activity_key:activityKey},
    activityKey, kind, role:'tools'});
  const {handler,binding} = await loadCapability(probe('dedup'));
  assert.equal(typeof handler, 'function');
  assert.equal(profile.registered_activity.capabilities.company_snapshot,
    'services/phone-adb-controller/registered-activity/company-tools.mjs');
  assert.equal(binding.resource.context.company_id, context.company_id);
  assert.equal(binding.resource.context.tenant_id, context.tenant_id);
  assert.equal((await loadCapability(probe('collection'))).binding.resource.context.company_id, context.company_id);
  await assert.rejects(loadCapability(probe('collection','unknown_tool')), /capability_grant/);
  await assert.rejects(loadCapability({...probe('dedup'), activityKey:'collection'}), /activity_identity/);
  const linkResolver = await loadCapability(probe('dedup', 'link_resolve'));
  assert.equal(typeof linkResolver.handler, 'function');
  assert.deepEqual(linkResolver.binding.link_policies, profile.registered_activity.link_policies);
  assert.equal((await loadCapability(probe('cleanup','link_resolve'))).handler,linkResolver.handler);
  for (const kind of ['phone_close_app','phone_return_safe_desktop']) {
    const cleanup = await loadCapability(probe('cleanup', kind));
    assert.equal(typeof cleanup.handler, 'function');
    for (const step of ['preflight','dedup','qualification','collection']) {
      assert.equal((await loadCapability(probe(step, kind))).handler,cleanup.handler);
    }
    for (const name of names.filter(name => name !== workflow)) {
      const other = JSON.parse(read(documents[name].runtime.profile_ref.path)).profile;
      assert.equal(Object.hasOwn(other.registered_activity.capabilities, kind), false, name);
    }
  }
});

test('102 判重按冻结 VID 和业务线认领，只交接持久行的关键词和评论数', async () => {
  const workflow = documents.douyin_video_processing;
  const {profile, contract} = JSON.parse(read(workflow.runtime.profile_ref.path));
  const record_stores = profile.registered_activity.record_stores;
  const dedup = contract.activities.find(slot => slot.key === 'dedup').acceptance.document;
  const task_id = randomUUID(), run_id = randomUUID(), sourceRun = randomUUID();
  const video_id = '7712345678901234567', otherId = '7798765432109876543';
  const context = {line:'yuesheng', company_id:randomUUID(), tenant_id:randomUUID(),
    verification:{policy_version:34, policy_id:'fixture'}};
  const producer_key = 'known-101';
  const producer = {run_id:sourceRun, run_tag:'upstream-101'};
  const upstream = {[video_id]:{run:producer.run_tag}};
  const binding = {run_id, task_id, deadline_ms:Date.now()+60000, record_stores,
    business:{producer_key, scope:{video_ids:[video_id], upstream}},
    resource:{context, producers:{[producer_key]:producer}}};
  const fixedRow = {video_id, line_key:context.line, keyword:'本地部署AI', comment_count:0,
    process_status:'待判定', harvest_batch:sourceRun, judgment_status:'pending',
    video_url:'https://www.douyin.com/video/'+video_id, updated_at:'2026-12-07T00:00:00Z',
    discovery_metrics:{run:producer.run_tag, run_id:sourceRun, keyword:'lmstudio本地部署教程',
      company_binding:{company_id:context.company_id, tenant_id:context.tenant_id, version:34}}};
  let row = {...fixedRow};
  let writes = 0;
  const expectedFields = ['video_url','discovery_metrics','process_status','harvest_batch','judgment_status'];
  const invoke = createRecordTools({loadPool:async () => ({
    end:async () => {},
    query:async (sql, values) => {
      if (sql.includes('tenant_company_profiles')) {
        assert.deepEqual(values, [context.line]);
        return {rows:[{db:'zenithjoy', company_id:context.company_id, tenant_id:context.tenant_id,
          version:34, policy_id:'fixture'}]};
      }
      assert.match(sql, /"line_key" = \$1 AND "video_id" = \$2/);
      assert.equal(values[0], context.line);
      const select = sql.match(/^SELECT (.+) FROM /);
      if (select) {
        const current = values[1] === video_id ? row : {...row, video_id:otherId};
        return {rows:[project(select[1], current)]};
      }
      assert.match(sql, /^UPDATE /);
      assert.deepEqual(values, [context.line, video_id, ...expectedFields.map(field => row[field]),
        '处理中:'+run_id, run_id]);
      assert.doesNotMatch(sql.split(' WHERE ')[0], /"keyword"/);
      writes += 1;
      row = {...row, process_status:'处理中:'+run_id, harvest_batch:run_id, updated_at:'2026-12-07T00:00:01Z'};
      return {rows:[project(sql.split(' RETURNING ')[1], row)]};
    },
  })});
  function project(columns, source) {
    return Object.fromEntries(Array.from(columns.matchAll(/"([a-z_]+)"/g), match => {
      const column = match[1];
      assert.ok(Object.hasOwn(source, column), column);
      return [column, source[column]];
    }));
  }
  const call = (kind, input, target=binding) => invoke({binding:target, identity:{run_id,task_id},
    activityKey:'dedup', kind, args:[JSON.stringify(input)]});
  const before = await call('record_read', {video_id});
  const expected = Object.fromEntries(expectedFields.map(field => [field,before[field]]));
  const claim = {key:{video_id}, expected, changes:{}};
  await assert.rejects(call('record_read', {video_id:otherId}), /upstream_input/);
  await assert.rejects(call('record_read', {video_id}, {...binding, business:{...binding.business,
    scope:{video_ids:[video_id], upstream:{[video_id]:{run:'wrong-source'}}}}}), /upstream_alias/);
  await assert.rejects(call('record_update', {...claim, source_run:sourceRun}), /record_fields/);
  await assert.rejects(call('record_update', {...claim, changes:{keyword:'推测'}}), /record_fields/);
  const stale = await call('record_update', {...claim, expected:{...expected, harvest_batch:'outdated'}});
  assert.equal(stale.updated, false);
  assert.equal(writes, 0);
  const updated = await call('record_update', claim);
  assert.equal(updated.updated, true);
  assert.equal(writes, 1);
  const after = await call('record_read', {video_id});
  for (const observed of [before, updated.row, after]) {
    assert.equal(observed.keyword, fixedRow.keyword);
    assert.notEqual(observed.keyword, observed.discovery_metrics.keyword);
    assert.equal(observed.comment_count, 0);
    assert.equal(Object.hasOwn(observed, 'author'), false);
  }
  assert.equal(after.harvest_batch, run_id);
  assert.equal(after.process_status, '处理中:'+run_id);
  assert.deepEqual(after, updated.row);
  for (const policy of [record_stores.cleanup.policy, record_stores.qualification.policy,
    record_stores.collection.policy ?? record_stores.collection.by_store.videos.policy]) {
    assert.ok(!policy.read_only_fields.includes('keyword'));
  }
  const report = dedup.delivery.report;
  assert.ok(report.files.claim.fields.includes('/response/output/result/updated'));
  assert.ok(report.files.claim_readback.fields.includes('/response/output/result/keyword'));
  assert.ok(report.facts.persisted.args.fields.includes('rows.keyword'));
  assert.ok(report.criteria.outputs_0.includes('author'));
  assert.doesNotMatch(dedup.failure.empty_ok.join(' '), /no_cards|词单/);
  assert.doesNotMatch(dedup.preconditions.join(' '), /source_run:null|producer_descriptor/);
});

test('102 判重和资格判定复用同一通用短链解析器核对 VID', async () => {
  const workflow = 'douyin_video_processing';
  const {profile} = JSON.parse(read(documents[workflow].runtime.profile_ref.path));
  const {profile: discovery} = JSON.parse(read(documents.douyin_video_discovery.runtime.profile_ref.path));
  const registration = profile.registered_activity;
  const expectedPolicy = discovery.registered_activity.link_policies.collect_videos;
  assert.deepEqual(registration.link_policies?.dedup, expectedPolicy);
  assert.deepEqual(registration.link_policies?.qualification, expectedPolicy);
  assert.deepEqual(Object.keys(registration.link_policies).sort(), ['dedup', 'qualification']);
  assert.equal(registration.capabilities.link_resolve, discovery.registered_activity.capabilities.link_resolve);
  for (const [activity, spec] of Object.entries(profile.skill_runtime.activities)) {
    assert.equal(spec.capability_kinds.includes('link_resolve'), ['dedup', 'qualification'].includes(activity), activity);
  }
  const short = 'https://v.douyin.com/SelfCopiedVideo/';
  const videoId = '7710000000000000001';
  const resolved = 'https://www.iesdouyin.com/share/video/' + videoId + '/';
  const requests = [];
  const binding = {link_policies:registration.link_policies, deadline_ms:Date.now()+60000};
  let destination = resolved;
  const invoke = createLinkResolutionTool({fetchHead:async (url, options) => {
    requests.push(url.href);
    assert.equal(options.method, 'HEAD');
    assert.equal(options.redirect, 'manual');
    return new Response(null, {status:302,headers:{location:destination}});
  }});
  const request = {kind:'link_resolve', activityKey:'dedup', binding, args:[short]};
  assert.deepEqual(await invoke(request), {input_url:short,resolved_url:resolved,hops:[resolved]});
  assert.deepEqual(requests, [short]);
  assert.deepEqual(await invoke({...request, activityKey:'qualification'}), {input_url:short,resolved_url:resolved,hops:[resolved]});
  assert.equal((await invoke({...request,activityKey:'collection'})).resolved_url, resolved);
  await assert.rejects(invoke({...request, args:[short,'fabricated']}), /link_scope/);
  await assert.rejects(invoke({...request, args:['https://example.com/irrelevant/']}), /link_host/);
  assert.deepEqual(requests, [short,short,short]);
  destination = 'https://example.com/share/video/' + videoId;
  await assert.rejects(invoke(request), /link_host/);
  assert.deepEqual(requests, [short,short,short,short]);
});

test('102 判重验收把已授权的原始记录读回与现场分享原件分别核对', () => {
  const {contract} = JSON.parse(read(documents.douyin_video_processing.runtime.profile_ref.path));
  const dedup = contract.activities.find(slot => slot.key === 'dedup').acceptance.document;
  const {files, facts, criteria} = dedup.delivery.report;
  for (const field of ['/state','/binding_sha256','/response/exit_code','/response/stdout_sha256',
    '/response/output/result/video_id','/response/output/result/line_key',
    '/response/output/result/discovery_metrics/run_id','/response/output/result/discovery_metrics/digest',
    '/response/output/result/discovery_metrics/evidence/sha256']) {
    assert.ok(files.upstream.fields?.includes(field), field);
  }
  assert.equal(facts.source_task.operation, 'run.identity');
  assert.equal(facts.actions.operation, 'host.receipts');
  assert.equal(facts.persisted.operation, 'pg.rows');
  assert.match(dedup.inputs[0].source, /终态 record_read 原回执/);
  assert.match(dedup.preconditions[1], /record_read.*run.identity.*host.receipts.*独立 PG/);
  assert.match(dedup.preconditions[1], /缺失或不一致保持未决/);
  for (const field of ['/response/output/result/input_url','/response/output/result/resolved_url',
    '/response/output/result/hops']) {
    assert.ok(files.link.fields?.includes(field), field);
  }
  for (const role of ['video_detail','detail_return','share_panel','copy_confirmed','paste_before','paste_after']) {
    assert.equal(files[role].role, role);
    assert.ok(criteria.postconditions_1.includes(role), role);
  }
  const identity = dedup.postconditions.find(row => ["已实际取得并独立核验的 "].some(prefix => row.asserts.startsWith(prefix))).asserts;
  assert.match(identity, /不提交.*空.*聚焦.*输入框/);
  assert.match(identity, /复制确认.*粘贴/);
  assert.match(identity, /跳转.*冻结 VID.*不一致.*未决/);
});

for (const [index, name] of names.entries()) {
  test(name + ' 的正式入口按每个 Activity 的唯一 Skill 执行', async () => {
    const source = documents[name];
    assert.deepEqual(source.runtime.input_schema, JSON.parse(read(source.input_schema.$ref)));
    const profileDocument = JSON.parse(read(source.runtime.profile_ref.path));
    const {contract, profile} = profileDocument;
    assert.equal(profile.adapter, adapter);
    assert.equal(profile.leadgen, undefined);
    assert.equal(contract.activities.length, counts[index]);
    assert.equal(contract.workflow, name);
    for (const [i, slot] of source.activities.entries()) {
      const [owner, key] = slot.ref ? slot.ref.split('.') : [name, slot.key];
      const activity = documents[owner].activities.find(a => a.key === key);
      const spec = profile.skill_runtime.activities[key];
      const methods = activity.implementation_bindings.filter(b => !b.purpose);
      assert.equal(methods.length, 1, key);
      assert.equal(methods[0].kind, 'skill');
      assert.equal(methods[0].path, spec.skill);
      assert.ok(profile.files[spec.skill], key);
      assert.equal(contract.activities[i].runtime.entry, adapter);
      assert.equal(activity.runtime.entry, adapter);
      const excluded = source.implementation.foundation_registration.activities[key].omit_host_tools ?? [];
      assert.deepEqual(spec.capability_kinds, activity.required_host_tools.filter(tool => !excluded.includes(tool)));
    }
    assert.ok(!Object.keys(profile.files).some(path =>
      /leadgen-foundation\/(adapter|assembly|worker)\.mjs$|\/(activity-commander\.mjs|leadgen-queue\.js|leadgen-workflow\.mjs)$/.test(path)));
    const dir = mkdtempSync(path.join(tmpdir(), 'registered-profile-'));
    try {
      // Profile 验证必须使用该历史发行的真实 validator / capability 定义。
      // 新版能力表已退役旧视觉 provider，不能套用于旧发布。
      const revision=source.runtime.profile_ref.revision;
      const archive=execFileSync('git',['--no-replace-objects','-C',repoRoot,'archive',revision,'services/phone-adb-controller'],{maxBuffer:128*1024*1024});
      execFileSync('tar',['-xf','-','-C',dir],{input:archive});
      symlinkSync(path.join(repoRoot,'node_modules'),path.join(dir,'node_modules'),'dir');
      const historic=await import(pathToFileURL(path.join(dir,'services/phone-adb-controller/registered-activity/profile-definition.mjs')).href);
      assert.equal(historic.verifyRegisteredProfile(profileDocument,{documents,workflow:name}),true);
      for (const [name, digest] of legacyRuntimeFiles(profile)) {
        const bytes = readLegacy(name, source.runtime.profile_ref.revision);
        assert.equal(sha(bytes), digest, name);
        const filename = path.join(dir, name);
        mkdirSync(path.dirname(filename), {recursive: true});
        writeFileSync(filename, bytes);
      }
      const modules = [profile.adapter, ...new Set(Object.values(profile.registered_activity.capabilities))];
      const script = 'for(const file of process.argv.slice(1)) await import(file)';
      execFileSync(process.execPath, ['--input-type=module', '-e', script, ...modules.map(file => pathToFileURL(path.join(dir, file)).href)],
        {cwd: dir, env: {PATH: process.env.PATH}, stdio: 'pipe', timeout: 15000});
    } finally {
      rmSync(dir, {recursive: true, force: true});
    }
    if (index === 2) assert.ok(!profile.skill_runtime.host_tools.kinds.includes('phone'));
  });
}

test('历史发行的公共工具按各自固定源码读取并核对', async () => {
  for (const name of names) {
    const source=documents[name],revision=source.runtime.profile_ref.revision;
    const {profile}=JSON.parse(read(source.runtime.profile_ref.path));
    const dir=mkdtempSync(path.join(tmpdir(),'historical-capabilities-'));
    try {
      for (const file of ['binding.mjs','workflow-capabilities.mjs']) {
        const rel='services/phone-adb-controller/registered-activity/'+file;
        const bytes=readLegacy(rel,revision);
        assert.equal(sha(bytes),profile.files[rel],name+' '+rel);
        writeFileSync(path.join(dir,file),bytes);
      }
      const {capabilityKinds}=await import(pathToFileURL(path.join(dir,'workflow-capabilities.mjs')).href);
      for (const kind of capabilityKinds) {
        assert.ok(profile.skill_runtime.host_tools.kinds.includes(kind),name+' '+kind);
        assert.ok(profile.files[profile.registered_activity.capabilities[kind]],kind);
      }
    } finally {rmSync(dir,{recursive:true,force:true});}
  }
});
