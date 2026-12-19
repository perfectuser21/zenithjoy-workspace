import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { expect, test } from 'vitest';
import { upsertConfig } from '../../src/services/acquisition-dispatch';
import { requireDisposableDatabases } from '../pg-contracts/disposable-db';

test('配置写入断库时保留原始异常、回滚整行并允许同池重试', async () => {
  const pool = new Pool({ ...requireDisposableDatabases(), database: 'cecelia_scratch', max: 1 });
  const tenant = randomUUID();
  const read = async () => (await pool.query(
    'SELECT * FROM zenithjoy.acquisition_config WHERE tenant_id = $1', [tenant],
  )).rows[0];
  try {
    // 专用一次性库，触发器只终止自身事务的连接。
    await pool.query(`
      CREATE SCHEMA IF NOT EXISTS zenithjoy;
      CREATE TABLE zenithjoy.acquisition_config (
        tenant_id uuid PRIMARY KEY, collect_rounds_per_day int, keywords_per_round_min int,
        keywords_per_round_max int, collect_active_start text, collect_active_end text,
        burner_count int, dm_per_hour int, dm_per_day int, dm_interval_min_sec int,
        dm_interval_max_sec int, dm_active_start text, dm_active_end text,
        nurture_per_day_min int, nurture_per_day_max int, cookie_check_interval_hours int,
        dm_message text, updated_at timestamptz
      );
      CREATE FUNCTION zenithjoy.interrupt_config() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN PERFORM pg_terminate_backend(pg_backend_pid()); RETURN NEW; END $$;
      CREATE TRIGGER interrupt_config AFTER UPDATE ON zenithjoy.acquisition_config
        FOR EACH ROW EXECUTE FUNCTION zenithjoy.interrupt_config();
    `);
    await upsertConfig(pool, tenant, { keywords_per_round_min: 1, keywords_per_round_max: 10 });
    const before = await read();
    expect(before.keywords_per_round_min).toBe(1);
    const patch = { keywords_per_round_min: 2 };
    await expect(upsertConfig(pool, tenant, patch)).rejects.toMatchObject({ code: '57P01' });
    expect(await read()).toEqual(before);
    await pool.query('DROP TRIGGER interrupt_config ON zenithjoy.acquisition_config');
    await upsertConfig(pool, tenant, patch);
    expect(await read()).toMatchObject({ ...patch, keywords_per_round_max: 10 });
  } finally {
    await pool.end();
  }
});
