import {need,uuid} from './business-scope.mjs';
const queries={
  videos:`SELECT v.* FROM zenithjoy.leadgen_videos v WHERE v.line_key=$1 AND
    (v.video_id=ANY($3::text[]) OR v.discovery_metrics->>'run'=$2 OR v.harvest_batch=$2 OR EXISTS
    (SELECT 1 FROM zenithjoy.leadgen_comments c WHERE c.line_key=$1 AND c.id=ANY($4::uuid[]) AND c.source_video_url=v.video_url))
    ORDER BY v.video_id LIMIT 501`,
  comments:'SELECT * FROM zenithjoy.leadgen_comments WHERE line_key=$1 AND (harvest_batch=$2 OR id=ANY($3::uuid[])) ORDER BY id LIMIT 501',
  outbox:'SELECT * FROM zenithjoy.leadgen_bridge_outbox WHERE line_key=$1 AND (run_tag=$2 OR comment_id=ANY($3::uuid[])) ORDER BY id LIMIT 501',
  leads:`SELECT l.* FROM zenithjoy.leadgen_leads l WHERE l.line_key=$1 AND EXISTS
    (SELECT 1 FROM zenithjoy.leadgen_bridge_outbox o WHERE o.line_key=$1 AND o.lead_id=l.id AND (o.run_tag=$2 OR o.comment_id=ANY($3::uuid[]))) ORDER BY l.id LIMIT 501`,
  policy:'SELECT company_id,tenant_id,version,run_id,source_run,snapshot FROM zenithjoy.company_config_runs WHERE company_id=$1 AND tenant_id=$2 AND run_id=ANY($3::text[]) ORDER BY run_id LIMIT 501',
  company:'SELECT company_id,tenant_id,config_version,config_status,runtime_config FROM zenithjoy.tenant_company_profiles WHERE company_id=$1 AND tenant_id=$2',
};
function project(value,parts) {
  if(!parts||!value||typeof value!=='object')return value;
  if(Array.isArray(value))return value.map(v=>project(v,parts));
  const fields=new Map();
  for(const [key,...rest] of parts) {
    if(!Object.hasOwn(value,key))continue;
    if(!fields.has(key))fields.set(key,[]);
    fields.get(key).push(rest);
  }
  return Object.fromEntries([...fields].map(([key,tails])=>[key,tails.some(p=>!p.length)?value[key]:project(value[key],tails)]));
}
export async function readBusinessRows(pool,binding,args) {
  need(args && Object.keys(args).every(k=>['relation','fields'].includes(k)) && Object.hasOwn(queries,args.relation),'FACT_ARGS');
  let parts;
  if(args.fields!==undefined){
    need(Array.isArray(args.fields) && args.fields.length>0 && args.fields.length<=32 && args.fields.every(s=>
      typeof s==='string' && s.length<=160 && s.split('.').every(k=>/^[A-Za-z_][A-Za-z0-9_-]*$/.test(k)
        && !['__proto__','prototype','constructor'].includes(k))),'FACT_FIELDS');
    parts=args.fields.map(s=>s.split('.'));
  }
  const c=binding.resource.context,s=binding.business?.scope??{},run=binding.run_id;
  const ids=[...(s.comment_ids??[]),...(s.comment_id?[s.comment_id]:[])],videos=s.video_ids??[];
  need(ids.length<=50 && ids.every(v=>uuid.test(v)) && Array.isArray(videos) && videos.length<=50 && videos.every(v=>/^\d{16,24}$/.test(v)),'FACT_SCOPE');
  const params={videos:[c.line,run,videos,ids],comments:[c.line,run,ids],outbox:[c.line,run,ids],leads:[c.line,run,ids],
    company:[c.company_id,c.tenant_id],policy:[c.company_id,c.tenant_id,[...new Set([run,...Object.values(s.sources??{}),s.source_102_run,s.source_103_run].filter(Boolean))]]};
  const client=await pool.connect();
  try{
    await client.query('BEGIN READ ONLY');
    const conn=(await client.query("SELECT current_database() AS database,current_user AS role,current_setting('transaction_read_only') AS transaction_read_only,transaction_timestamp() AS snapshot_at")).rows[0];
    need(conn?.database==='zenithjoy' && conn.transaction_read_only==='on','FACT_DATABASE');
    const {rows}=await client.query(queries[args.relation],params[args.relation]);
    return {status:'available',source:'postgres:zenithjoy.'+args.relation,
      facts:project({connection:conn,rows:rows.slice(0,500),truncated:rows.length>500,scope:{line:c.line,run}},parts)};
  }finally{try{await client.query('ROLLBACK');}finally{client.release();}}
}
