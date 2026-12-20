import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import app from '../../../apps/api/src/app';
import { cleanupMultiOrg, seedMultiOrg, switchOrg, type MultiOrgSeed } from './_org-fixture';

describe('创作和发布按已选企业隔离', () => {
  let s: MultiOrgSeed;
  const path = '/api/works';
  const draft = { title: '组织隔离草稿', content_type: 'article' };
  beforeAll(async () => { s = await seedMultiOrg('org-create'); });
  afterAll(async () => {
    await s.client.query('DELETE FROM zenithjoy.works WHERE owner_id=$1', [s.daveOpenId]);
    await cleanupMultiOrg(s);
  });

  it('未选择组织不能写入作品', async () => {
    await request(app).post(path).set('Cookie', s.daveCookie).send(draft).expect(409);
  });
  it('无会话不能访问作品', async () => {
    await request(app).get(path).set('X-Feishu-User-Id', s.daveOpenId).expect(401);
  });
  it('企业切换后原标签页不能提交到新企业', async () => {
    await switchOrg(s.daveCookie, s.orgBTenantId);
    const response = await request(app).post(path).set('Cookie', s.daveCookie)
      .set('If-Org-Match', s.orgATenantId).send(draft).expect(409);
    expect(response.body.error.code).toBe('ORG_CONTEXT_CHANGED');
  });
  it('选定的企业决定新作品归属，切换后读改删、发布及日志均不可见', async () => {
    const { daveCookie, orgATenantId: a, orgBTenantId: b, client } = s;
    await switchOrg(daveCookie, b);
    const created = await request(app).post(path).set('Cookie', daveCookie).send(draft).expect(201);
    expect(created.body.tenant_id).toBe(b);
    const url = path + '/' + created.body.id;
    await request(app).get(url).set('Cookie', daveCookie).expect(200);
    await switchOrg(daveCookie, a);
    await request(app).get(url).set('Cookie', daveCookie).expect(404);
    await request(app).put(url).set('Cookie', daveCookie).send({title:'不可修改'}).expect(404);
    await request(app).delete(url).set('Cookie', daveCookie).expect(404);
    await request(app).get(url+'/publish-logs').set('Cookie', daveCookie).expect(404);
    await request(app).post(url+'/publish').set('Cookie', daveCookie).expect(404);
    expect((await client.query('SELECT title,tenant_id,archived_at FROM zenithjoy.works WHERE id=$1',
      [created.body.id])).rows).toEqual([{title:draft.title,tenant_id:b,archived_at:null}]);
    await switchOrg(daveCookie, b);
    await request(app).post(url+'/publish').set('Cookie', daveCookie).expect(422);
    const agent = await client.query("INSERT INTO zenithjoy.agents(tenant_id,agent_id,status,last_heartbeat_at) VALUES ($1,$2,'online',now()) RETURNING id", [b,'local-'+s.sfx]);
    try {
      const queued = await request(app).post(url+'/publish').set('Cookie', daveCookie).expect(201);
      const task = await client.query('SELECT agent_id,status FROM zenithjoy.publish_tasks WHERE id=$1',[queued.body.task_id]);
      expect(task.rows).toEqual([{agent_id:agent.rows[0].id,status:'queued'}]);
    } finally {
      await client.query('DELETE FROM zenithjoy.publish_tasks WHERE agent_id=$1',[agent.rows[0].id]);
      await client.query('DELETE FROM zenithjoy.agents WHERE id=$1',[agent.rows[0].id]);
    }
  });
  it('双组织用户切换后文档读写和导出均按当前会话隔离', async () => {
    const {daveCookie,orgATenantId:a,orgBTenantId:b,client} = s;
    const docs = '/api/workbench/documents';
    await switchOrg(daveCookie,a);
    const created = await request(app).post(docs).set('Cookie',daveCookie)
      .send({title:'私有文档',org_id:b}).expect(201);
    expect(created.body.data.org_id).toBe(a);
    const id = created.body.data.id;
    const url = docs + '/' + id;
    try {
      await switchOrg(daveCookie,b);
      await request(app).get(url).set('Cookie',daveCookie).expect(404);
      await request(app).get(url+'/export').set('Cookie',daveCookie).expect(404);
      await request(app).patch(url).set('Cookie',daveCookie).send({title:'越权'}).expect(404);
      await request(app).delete(url).set('Cookie',daveCookie).expect(404);
      await request(app).post(docs).set('Cookie',daveCookie)
        .set('If-Org-Match',a).send({title:'过期标签页'}).expect(409);
      await switchOrg(daveCookie,a);
      const original = await request(app).get(url).set('Cookie',daveCookie).expect(200);
      expect(original.body.data.title).toBe('私有文档');
    } finally {
      await client.query('DELETE FROM zenithjoy.documents WHERE org_id=$1 AND id=$2',[a,id]);
    }
  });
  it('当前会话不能读取另一企业的许可，也不能混用该许可请求发布数据', async () => {
    const {daveCookie,daveOpenId,orgATenantId:a,orgBTenantId:b,client} = s;
    const key = 'fixture-key-' + s.sfx;
    await client.query(`INSERT INTO zenithjoy.licenses(customer_id,tenant_id,license_key,status,expires_at,tier,max_machines)
      VALUES ($1,$2,$3,'active',now()+interval '1 day','free',1)`,[daveOpenId,b,key]);
    try {
      await switchOrg(daveCookie,a);
      const other = await request(app).get('/api/account/me').set('Cookie',daveCookie).expect(200);
      expect(other.body.license).toBeNull();
      await request(app).get('/api/contents').set('Cookie',daveCookie).set('X-Upload-Token',key).expect(403);
      await switchOrg(daveCookie,b);
      const own = await request(app).get('/api/account/me').set('Cookie',daveCookie).expect(200);
      expect(own.body.license.license_key).toBe(key);
    } finally {
      await client.query('DELETE FROM zenithjoy.licenses WHERE license_key=$1 AND tenant_id=$2',[key,b]);
    }
  });
});
