import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  cleanupSeed, createTable, createView, fieldIdOf, patchView, seedTwoTenants, type TwoTenantSeed,
} from './_views-fixture';

describe('看板分组 API 与视图偏好持久化', () => {
  let seed: TwoTenantSeed;
  let tableId: string;
  let viewId: string;

  beforeAll(async () => {
    seed = await seedTwoTenants('WB-VGRP');
    const table = await createTable(seed.aliceCookie, '分组闸表-' + seed.sfx, 'org');
    tableId = table.body.data.table_id;
    const view = await createView(seed.aliceCookie, tableId, {
      name: '分组闸视图', view_type: 'grid', is_active: true,
    });
    viewId = view.body.data.view_id;
  });

  afterAll(async () => cleanupSeed(seed));

  async function persistedPrefs() {
    const state = await seed.client.query(
      'SELECT prefs::text AS prefs FROM zenithjoy.db_view_prefs WHERE id = $1', [viewId],
    );
    expect(state.rows).toHaveLength(1);
    return state.rows[0].prefs as string;
  }

  async function groupBy(fieldType: string) {
    const fieldId = await fieldIdOf(seed.aliceCookie, tableId, fieldType);
    expect(fieldId).toBeTruthy();
    const response = await patchView(seed.aliceCookie, viewId, {
      view_type: 'kanban', group_field_id: fieldId,
    });
    return { fieldId, response };
  }

  it.each(['text', 'long_text', 'number', 'date', 'multi_select', 'person', 'url'])(
    '拒绝按 %s 分组且不写入任何视图变更',
    async fieldType => {
      const before = await persistedPrefs();
      expect(before).toContain('grid');
      const { response } = await groupBy(fieldType);
      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe('GROUP_FIELD_TYPE_INVALID');
      expect(await persistedPrefs()).toBe(before);
    },
  );

  it('按单选字段分组后返回看板并保存字段 ID', async () => {
    const { fieldId, response } = await groupBy('single_select');
    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject({
      group_field_id: fieldId, view_type: 'kanban', degraded: false,
    });
    const prefs = await persistedPrefs();
    expect(prefs).toContain(fieldId);
    expect(prefs).toContain('kanban');
  });
});
