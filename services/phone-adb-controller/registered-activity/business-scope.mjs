// 数据连接、租户与当前运行身份均由宿主提供。工具参数只描述业务对象。
import fs from 'node:fs';
import {privateFile} from './binding.mjs';
import {loadActivityHostPg} from '../managed-pg-loader.mjs';
import routes from '../line-routes.js';
export {privateFile};

export const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
export function need(value,reason) {
  if (!value) throw Error('BUSINESS_'+reason);
}
export function exact(input,keys) {
  need(input && Object.getPrototypeOf(input)===Object.prototype
    && Object.keys(input).length===keys.length && keys.every(key=>Object.hasOwn(input,key)), 'INPUT_FIELDS');
}
export function activeScope({binding,identity},cleanup=false,{managedCompany=false}={}) {
  need(binding && identity && uuid.test(binding.run_id) && uuid.test(binding.task_id)
    && binding.run_id===identity.run_id && binding.task_id===identity.task_id,'IDENTITY');
  const deadline=cleanup?(binding.cleanup_deadline_ms??binding.deadline_ms):binding.deadline_ms;
  need(Number.isSafeInteger(deadline) && deadline>Date.now(),'DEADLINE');
  const c=binding.resource?.context;
  const validLine = c && (managedCompany
    ? typeof c.line==='string' && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(c.line)
    : routes.routeOf(c.line).key===c.line);
  need(c && uuid.test(c.company_id) && uuid.test(c.tenant_id) && validLine
    && Number.isSafeInteger(c.verification?.policy_version) && c.verification.policy_version>0
    && typeof c.verification.policy_id==='string' && c.verification.policy_id.length>0,'COMPANY_BINDING');
  return c;
}
export async function loadPool(c) {
  const {Pool}=await loadActivityHostPg(c);
  const secret=JSON.parse(fs.readFileSync(privateFile(c.credentials.database),'utf8'));
  need(typeof secret.DATABASE_URL==='string' && secret.DATABASE_URL,'DATABASE_BINDING');
  return new Pool({connectionString:secret.DATABASE_URL,max:2,connectionTimeoutMillis:5000,statement_timeout:12000});
}
export async function checkCompany(pool,c,{managedCompany=false}={}) {
  const {rows}=await pool.query(`SELECT current_database() AS db, company_id, tenant_id,
    config_version AS version, runtime_config->>'policy_id' AS policy_id
    FROM zenithjoy.tenant_company_profiles WHERE runtime_config->'routing'->>'line_key'=$1 AND config_status='enabled'
    ${managedCompany?'AND company_id=$2 AND tenant_id=$3':''}`,
  managedCompany?[c.line,c.company_id,c.tenant_id]:[c.line]);
  const row=rows[0];
  need(rows.length===1 && row.db==='zenithjoy' && row.company_id===c.company_id && row.tenant_id===c.tenant_id
    && Number(row.version)===c.verification.policy_version && row.policy_id===c.verification.policy_id,'COMPANY_MISMATCH');
}
