import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readTopics } from '../business-observations.mjs';

const topic = { id: '13638e2a-accb-42d5-ba25-fd3c43bd864e', title: '内部选题', status: '已通过' };

test('从首项 ID 独立获取详情，只保留单次运行内可关联的指纹', async () => {
  const requests = [];
  const get = async path => {
    requests.push(path);
    return path.includes('?') ? { total: 9, items: [topic] } : { ...topic, notes: '私密' };
  };
  const result = await readTopics(get);
  assert.deepEqual(requests, ['/api/content-factory/topics?limit=1', '/api/content-factory/topics/' + topic.id]);
  assert.match(result.list, /^[0-9a-f]{64}$/);
  assert.deepEqual(result, { total: 9, list: result.list, detail: result.list });
  assert.notEqual((await readTopics(get)).list, result.list);
  assert.deepEqual(await readTopics(async () => ({ total: 0, items: [] })), { total: 0 });
});

test('拒绝空页与总数矛盾、非 UUID、详情串项或内容漂移', async () => {
  for (const list of [{ total: 3, items: [] }, { total: 1, items: [{ ...topic, id: '../path' }] }]) {
    await assert.rejects(readTopics(async () => list), /不完整/);
  }
  for (const mismatch of [{ id: 'b' + topic.id.slice(1) }, { title: '其他' }, { status: '待研究' }]) {
    await assert.rejects(readTopics(async path => path.includes('?')
      ? { total: 1, items: [topic] } : { ...topic, ...mismatch }), /不一致/);
  }
});
