import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test, vi } from 'vitest';
import { requireDisposableDatabases } from '../pg-contracts/disposable-db';

test('审计拒绝写入时表名、字段名不变，恢复后两次改名各记一条审计', async () => {
  requireDisposableDatabases();
  vi.stubEnv('DATABASE_NAME', 'cecelia_scratch');
  const { default: pool } = await import('../../src/db/connection');
  try {
    expect((await pool.query('SELECT current_database() AS db')).rows[0].db).toBe('cecelia_scratch');
    await pool.query(`
      CREATE SCHEMA IF NOT EXISTS zenithjoy;
      CREATE TABLE IF NOT EXISTS zenithjoy.tenants (id uuid PRIMARY KEY, created_at timestamptz);
      CREATE TABLE IF NOT EXISTS zenithjoy.field_definitions (id uuid PRIMARY KEY);
    `);
    for (const file of ['20260820_120000_structured_workbench.sql', '20260822_120000_workbench_relations.sql']) {
      await pool.query(await readFile('db/migrations/' + file, 'utf8'));
    }
    const { createTable, getTable, renameTable, renameField } = await import('../../src/services/workbench.service');
    const orgId = randomUUID(), memberId = randomUUID();
    const before = await createTable({
      orgId, memberId, name: '原表', visibility: 'private',
      fields: [{ name: '原字段', field_type: 'single_select', options: ['甲', '乙'], display_order: 0 }],
    });
    const id = before.table_id, field = before.fields[0].field_id;
    await pool.query(`ALTER TABLE zenithjoy.db_audit ADD CONSTRAINT reject_rename
      CHECK (action NOT IN ('rename_table','rename_field')) NOT VALID`);
    const rename = () => renameTable(orgId, memberId, id, '新表');
    const edit = () => renameField(orgId, memberId, id, field, '新字段');
    await expect(rename()).rejects.toMatchObject({ code: '23514', constraint: 'reject_rename' });
    await expect(edit()).rejects.toMatchObject({ code: '23514', constraint: 'reject_rename' });
    expect(await getTable(orgId, memberId, id)).toEqual(before);
    await pool.query('ALTER TABLE zenithjoy.db_audit DROP CONSTRAINT reject_rename');
    expect((await rename()).kind).toBe('renamed');
    expect((await edit()).kind).toBe('renamed');
    expect(await getTable(orgId, memberId, id)).toEqual({
      ...before, name: '新表', fields: [{ ...before.fields[0], name: '新字段' }],
    });
    const audit = await pool.query(`SELECT action FROM zenithjoy.db_audit
      WHERE org_id = $1 AND table_id = $2 AND member_id = $3 ORDER BY action`, [orgId, id, memberId]);
    expect(audit.rows.map(row => row.action)).toEqual(['create_table', 'rename_field', 'rename_table']);
  } finally {
    vi.unstubAllEnvs();
    await pool.end();
  }
});
