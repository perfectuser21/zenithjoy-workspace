import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {verifyUpstreamRecord} from '../registered-activity/upstream-record.mjs';

const root = new URL('../../../', import.meta.url);
const read = name => readFileSync(new URL(name,root),'utf8');
const contract = read('product-map/contracts/douyin_video_processing.yaml');
const runtime = JSON.parse(contract.match(/^runtime: (.+)$/m)[1]);
const declaration = JSON.parse(contract.match(/^        upstream: (\{.+\})$/m)[1]);
const published = JSON.parse(read('services/phone-adb-controller/registered-activity/schemas/douyin_video_processing.json'));
const pattern = schema => new RegExp(schema.properties.business.properties.scope.properties.video_url.pattern);
const video = '7711111111111111111', source = '74e4ac42-fc5a-4131-acca-cc08c9c0b788';

function fixture() {
  const context = {line:'yuesheng',company_id:'company',tenant_id:'tenant',verification:{policy_version:2}};
  const binding = {run_id:'f938bfd5-fe8f-47ea-bfb8-c644ae063131',resource:{context}};
  const row = {video_id:video,line_key:context.line,discovery_metrics:{run_id:source,digest:'a'.repeat(64),
    evidence:{sha256:'b'.repeat(64)},company_binding:{company_id:context.company_id,tenant_id:context.tenant_id,
      version:2,run_id:source}}};
  return {binding,row};
}

test('102 发布副本和源合同的地址在无依赖环境下行为一致', () => {
  assert.deepEqual(runtime.input_schema,published);
  for(const schema of [runtime.input_schema,published]){
    const accepts = pattern(schema);
    for(const url of ['https://v.douyin.com/Ab-c_1/', 'https://www.iesdouyin.com/share/video/'+video+'/',
      'https://www.douyin.com/video/'+video]) assert.ok(accepts.test(url),url);
    for(const url of ['https://v.douyin.com.evil/Ab/', 'https://www.douyin.com/note/'+video,
      'https://www.iesdouyin.com/share/user/'+video+'/']) assert.ok(!accepts.test(url),url);
  }
});

test('102 以当前判重合同接收分享原址，原行变更、跨企业、错片或缺原件均拒绝', async () => {
  for (const link of ['https://v.douyin.com/Test_A1-b/', 'https://www.iesdouyin.com/share/video/' + video + '/']) {
    const {binding, row} = fixture();
    row.video_url = link;
    binding.business = {source_mode:'tenant_record', comment_limit:1,
      scope:{video_ids:[video], video_url:link, qualification_input:{}}};
    const input = {binding_key:'fixture', business:binding.business};
    const original = structuredClone(input);
    assert.equal(pattern(published).test(link), true);
    const verify = actual => verifyUpstreamRecord({binding, resolveLink: async original => {assert.equal(original, link);return {content_type:"video",content_id:video,resolved_url:"https://www.douyin.com/video/"+video};}, row:actual, recordKey:{video_id:video},
      declaration, readTask:async () => assert.fail('独立库存不得回查整单')});
    assert.deepEqual(await verify(row), {source_mode:'tenant_record',run_id:source});
    assert.deepEqual(input, original);
    await assert.rejects(verify({...row, video_url:'https://v.douyin.com/Other/'}), /upstream_direct_record/);
    await assert.rejects(verify({...row, video_id:'7722222222222222222'}), /upstream_scope/);
    for (const key of ['tenant_id','company_id']) {
      const foreign = structuredClone(row);
      foreign.discovery_metrics.company_binding[key] = source;
      await assert.rejects(verify(foreign), /upstream_scope/);
    }
    const unsealed = structuredClone(row);
    delete unsealed.discovery_metrics.evidence.sha256;
    await assert.rejects(verify(unsealed), /upstream_direct_record/);
  }
});

test('102 判重只接受独立解析到同一视频的短链，输入自报、错误跳转和不可核实均不得放行', async () => {
  const {binding,row} = fixture();
  const original = row.video_url = 'https://v.douyin.com/Test_A1-b/';
  const proof = {content_type:'video',content_id:video,resolved_url:'https://www.douyin.com/video/'+video};
  binding.business = {source_mode:'tenant_record',comment_limit:1,
    scope:{video_ids:[video],video_url:original,qualification_input:{},...proof}};
  const verify = resolveLink => verifyUpstreamRecord({binding,row,recordKey:{video_id:video},declaration,resolveLink});
  for (const result of [undefined,{}, {...proof,content_type:'note'}, {...proof,content_id:'7722222222222222222'},
    {...proof,resolved_url:'https://www.douyin.com/video/7722222222222222222'}]) {
    await assert.rejects(verify(async () => result), /upstream_link/);
  }
  await assert.rejects(verify(async () => {throw Error('offline');}), /offline/);
  assert.deepEqual(await verify(async url => {assert.equal(url,original);return proof;}),
    {source_mode:'tenant_record',run_id:source});
  for(const url of ['https://www.douyin.com/video/7722222222222222222','https://v.douyin.com.evil/Test/']){
    row.video_url = binding.business.scope.video_url = url;
    await assert.rejects(verify(async () => assert.fail('不得解析非法地址')), /upstream_link/);
  }
});
