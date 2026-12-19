// 仅供一次性回环测试库。使用正式登录签发器，Cookie 从私有管道交给 curl，不写日志。
const [origin, openId] = process.argv.slice(2);
const env = process.env;
const hosted = env.GITHUB_ACTIONS === 'true' && env.CI === 'true' && env.DATABASE_NAME === 'cecelia';
const scratch = env.NODE_ENV === 'test' && env.DATABASE_NAME === 'cecelia_scratch';
if (process.stdout.isTTY || (!hosted && !scratch) || env.NODE_ENV === 'production' ||
    !['localhost', '127.0.0.1'].includes(env.DATABASE_HOST) ||
    !/^http:\/\/(?:localhost|127\.0\.0\.1):\d+$/.test(origin) ||
    !/^(?:ci-cross-[ab]-\d+|user-(?:admin|member)-A|ou_(?:burner_smoke_\d+|smoke_no_tenant_xyz|smoke_p2b1arch|pipeline_smoke_001|alice_tu_001|bob_tu_002|carol_tu_003|dave_tu_004|admin_smoke_999|credits_smoke_user_001|fields_smoke_\d+|worker_activity_smoke_\d+|competitor_research_smoke_001|crm_smoke_admin_[AB]_\d+|perop_owner_\d+|intperson_owner_\d+|idmark_[AB]_\d+))$/.test(openId)) {
  throw new Error('需要隔离测试数据库、回环服务和已登记测试身份');
}
const { issueStaffSession } = require('../dist/staff-session');
const pool = require('../dist/db/connection').default;
async function run() {
  if (openId.startsWith('ou_burner_smoke_')) {
    const tenant = process.argv[4];
    if (!tenant || !/^[0-9a-f-]{36}$/.test(tenant)) throw Error('需要测试企业');
    const member = await pool.query(
      `INSERT INTO zenithjoy.tenant_members (tenant_id, feishu_user_id, role)
       SELECT id, $2, 'owner' FROM zenithjoy.tenants WHERE id = $1
       AND (name LIKE 'smoke-b1-%' OR name LIKE 'smoke-dm-%' OR name LIKE 'p2-smoke-panel-other-%'
         OR name LIKE 'invalidate-smoke-%' OR name LIKE 'acq-config-eval-%' OR name IN ('IdentityDedup-A', 'smoke-device-type-tenant')) RETURNING tenant_id`,
      [tenant, openId]);
    if (member.rowCount !== 1) throw Error('未找到本次隔离测试企业');
  }
  if (openId === 'ou_pipeline_smoke_001') {
    if (env.SMOKE_SCRATCH_API !== '1') throw new Error('需要明确的一次性测试接口');
    const key = 'ZJ-PIPELINE-SMOKE-ONLY';
    await pool.query(`WITH fixture AS (
      INSERT INTO zenithjoy.tenants (name, license_key, plan)
      VALUES ('pipeline-smoke', $1, 'matrix')
      ON CONFLICT (license_key) DO UPDATE SET name=EXCLUDED.name RETURNING id
    ), member AS (
      INSERT INTO zenithjoy.tenant_members (tenant_id, feishu_user_id, role)
      SELECT id, $2, 'owner' FROM fixture ON CONFLICT DO NOTHING
    )
    INSERT INTO zenithjoy.licenses (license_key, tier, max_machines, customer_id, expires_at, tenant_id, status)
    SELECT $1, 'matrix', 1, $2, now() + interval '1 hour', id, 'active' FROM fixture
    ON CONFLICT (license_key) DO UPDATE SET expires_at=EXCLUDED.expires_at`, [key, openId]);
  }
  let cookie;
  await issueStaffSession({ append(name, value) {
    if (name === 'Set-Cookie') cookie = value.split(';', 1)[0];
  } }, { openId, name: openId, email: '' });
  if (!cookie || /[\r\n]/.test(cookie)) throw Error('无有效测试会话');
  process.stdout.write('Cookie: ' + cookie + '\n');
}
run().catch(() => { console.error('未能创建测试会话'); process.exitCode = 1; }).finally(() => pool.end());
