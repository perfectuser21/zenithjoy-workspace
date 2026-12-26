import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import Ajv from 'ajv';
import {parse} from 'yaml';

const root = new URL('../../../', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');
const contract = parse(read('product-map/contracts/douyin_video_processing.yaml'));
const schema = JSON.parse(read(contract.input_schema.$ref));
const check = {
  method: 'HEAD',
  entry_hosts: ['v.douyin.com'],
  redirect_hosts: ['v.douyin.com', 'www.douyin.com', 'www.iesdouyin.com'],
  max_hops: 2,
};
const video = '7711111111111111111';
const scope = {video_ids: [video], qualification_input: {}};
const tenant = {
  source_mode: 'tenant_record',
  comment_limit: 1,
  scope: {...scope, video_url: 'https://www.douyin.com/video/' + video},
};
const producer = {
  producer_key: 'fixture',
  comment_limit: 1,
  scope: {...scope, upstream: {[video]: {run: 'fixture'}}},
};

for (const [name, input] of Object.entries({published: schema, runtime: contract.runtime.input_schema})) {
  const validate = new Ajv({strict: true}).compile(input);
  const accepts = business => validate({binding_key: 'fixture', business});
  test('102 ' + name + ' 独立单可冻结三域两跳，原输入不继承核验请求', () => {
    const original = structuredClone(tenant);
    assert.ok(accepts(original));
    assert.deepEqual(original, tenant);
    assert.ok(accepts(producer));
    assert.ok(accepts({...tenant, link_check: check}), JSON.stringify(validate.errors));
  });

  test('102 ' + name + ' 拒绝错模式、范围旁路、自报授权和超额核验', () => {
    assert.ok(!accepts({...producer, link_check: check}));
    assert.ok(!accepts({...tenant, scope: {...tenant.scope, link_check: check}}));
    assert.ok(!accepts({...tenant, link_check: check, comment_limit: 2}));
    for (const override of [
      {method: 'GET'}, {max_hops: 3}, {entry_hosts: ['www.douyin.com']},
      {redirect_hosts: [...check.redirect_hosts, 'other.example']},
      {authorized: true}, {headers: {cookie: 'fixture'}}, {redirect: 'follow'},
    ]) assert.ok(!accepts({...tenant, link_check: {...check, ...override}}), JSON.stringify(override));
    assert.ok(!accepts({...tenant, link_check: {}}));
  });
}
