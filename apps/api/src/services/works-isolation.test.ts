import { beforeEach, expect, it, vi } from 'vitest';
import { WorksService } from './works.service';
import { ackPublishTask, dispatchPublishTask, TaskForbiddenError } from './walking-skeleton.service';
import pool from '../db/connection';

vi.mock('../db/connection', () => ({ default: { query: vi.fn(), connect: vi.fn() } }));
const works = new WorksService();
const query = vi.mocked(pool.query);
const tx = vi.fn();
const ctx = { tenantId: 'A', bypassTenant: true };
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(pool.connect).mockResolvedValue({ query: tx, release: vi.fn() } as never);
});
it('作品详情以当前组织查询，旧绕过标志不能扩大权限', async () => {
  query.mockResolvedValue({ rows: [{ id: 'foreign', tenant_id: 'B' }] } as never);
  await expect(works.getWorkById('foreign', ctx)).rejects.toMatchObject({statusCode:404});
  expect(query).toHaveBeenCalledWith(expect.stringMatching(/tenant_id = \$2/), ['foreign','A']);
});
it('列表只允许约定的排序列和方向，缺少组织拒绝', async () => {
  query.mockResolvedValue({ rows: [{ total: '0' }] } as never);
  await expect(works.getWorks({sort:'unrecognized'},ctx)).rejects.toMatchObject({statusCode:400});
  await expect(works.getWorks({order:'unexpected' as 'asc'},ctx)).rejects.toMatchObject({statusCode:400});
  await expect(works.getWorks({},{ tenantId:'' })).rejects.toMatchObject({statusCode:403});
});
it.each(['修改','删除'])('预读后组织改变时禁止%s', async action => {
  query.mockResolvedValueOnce({rows:[{id:'w',tenant_id:'A'}]} as never)
    .mockResolvedValueOnce({rows:[],rowCount:0} as never);
  const op = action==='修改' ? works.updateWork('w',{title:'新标题'},ctx) : works.deleteWork('w',ctx);
  await expect(op).rejects.toMatchObject({statusCode:404});
  expect(query.mock.calls[1][0]).toMatch(/WHERE id = \$\d+ AND tenant_id = \$\d+/);
  expect(query.mock.calls[1][1]).toContain('A');
});
it('无法锁定同组织作品时派发回滚，不创建任务', async () => {
  query.mockResolvedValue({rows:[{id:'agent',tenant_id:'A'}]} as never);
  tx.mockResolvedValue({rows:[],rowCount:0});
  await expect(dispatchPublishTask({workId:'foreign', tenantId:'A'})).rejects.toMatchObject({statusCode:404});
  expect(tx).toHaveBeenCalledWith('ROLLBACK');
  expect(tx.mock.calls.some(([sql]) => sql.includes('INSERT INTO'))).toBe(false);
});
it('拒绝工作机与作品分属不同组织的回执，事务回滚', async () => {
  query.mockResolvedValueOnce({rows:[{agent_id:'agent',platform:'douyin',result:{payload:{work_id:'w'}}}]} as never)
    .mockResolvedValueOnce({rows:[{license_id:'lic'}]} as never);
  tx.mockResolvedValue({rows:[],rowCount:0});
  await expect(ackPublishTask({taskId:'task',licenseId:'lic',result:'success'})).rejects.toBeInstanceOf(TaskForbiddenError);
  expect(tx).toHaveBeenCalledWith('ROLLBACK');
  expect(tx).not.toHaveBeenCalledWith('COMMIT');
});
