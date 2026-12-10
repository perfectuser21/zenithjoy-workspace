import {isDeepStrictEqual} from 'node:util';
import {createHash} from 'node:crypto';
import {checkCompany,exact,need,uuid} from './registered-activity/business-scope.mjs';
import company from './company-config-lib.js';
import keywords from './next-keywords.js';
import discovery from './discovery-metrics-queue.js';
import {discoveryDirectory,discoveryOriginals,discoverySample} from './native-discovery-evidence.mjs';

export {discoverySample};
function digest(value) {
  const json=JSON.stringify(value,(_,v)=>v&&typeof v==='object'&&!Array.isArray(v)
    ?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
  return createHash('sha256').update(json).digest('hex');
}
function scope(ctx,frozen,owner) {
  need([owner.task_id,owner.run_id,owner.tenant_id].every(s=>typeof s==='string'&&uuid.test(s))&&ctx.tenant_id===owner.tenant_id,'IDENTITY');
  need(typeof frozen.business?.keyword==='string'&&frozen.business.keyword.trim()&&/^[a-f0-9]{40}$/.test(ctx.source_commit),'DISCOVERY_SCOPE');
}
function closeoutRows(client,ctx,owner) {
  return client.query(`SELECT line_key,video_id,video_url,title,keyword,comment_count,harvest_batch,process_status,discovery_metrics,
    encode(sha256(convert_to(discovery_metrics::text,'UTF8')),'hex') AS pg_jsonb_sha256
    FROM zenithjoy.leadgen_videos WHERE line_key=$1 AND discovery_metrics->>'run'=$2 ORDER BY video_id LIMIT 101`,[ctx.line,owner.run_id]);
}
async function checkAccount(client,ctx,owner) {
  const run=owner.run_id;
  const account=await company.readCollectionAccountBinding(client,{lineKey:ctx.line,run,sourceRun:null});
  need(account.company_id===ctx.company_id&&account.tenant_id===ctx.tenant_id&&account.version===ctx.verification.policy_version&&account.profile===ctx.profile&&account.device_serial===ctx.serial&&account.douyin_id===ctx.account,'DISCOVERY_ACCOUNT');
}

async function readBatch(client,ctx,frozen,owner,allowPartial) {
  const run=owner.run_id;
  await checkAccount(client,ctx,owner);
  const {rows:[record]}=await client.query('SELECT task_inputs FROM zenithjoy.company_config_runs WHERE company_id=$1 AND tenant_id=$2 AND run_id=$3',[ctx.company_id,ctx.tenant_id,run]);
  const batch=record?.task_inputs?.discovery;
  need(batch&&batch.task===owner.task_id&&batch.machine===owner.machine_id&&isDeepStrictEqual(batch.business,frozen.business),'DISCOVERY_BATCH');
  const limit=frozen.business.max_attempts??frozen.business.max_candidates;
  need(batch.screen_count>=1&&batch.screen_count<=100&&batch.entries.length===Math.min(limit,batch.screen_count),'SAMPLE_INCOMPLETE');
  const retained=new Map();
  for(const [index,entry] of batch.entries.entries()){
    if(!retained.has(entry.id))retained.set(entry.id,{entry,slot:index+1});
  }
  const {rows}=await closeoutRows(client,ctx,owner);
  const verified=rows.length===retained.size&&rows.length>0;
  need(allowPartial||verified,'DISCOVERY_COUNT');
  const videos=[];
  for(const row of rows){
    const candidate=retained.get(row.video_id),e=candidate?.entry,m=row.discovery_metrics,b=m?.company_binding;
    need(e&&m.evidence_id===run+'-candidate'+candidate.slot+'-link-t1','DISCOVERY_EVIDENCE_ID');
    need(row.line_key===ctx.line&&m.video_id===row.video_id&&row.video_url==='https://www.douyin.com/video/'+e.id&&m.video_url===row.video_url&&m.evidence?.sha256===e.detail&&m.digest===e.digest&&m.run_id===run&&m.source_commit===ctx.source_commit&&m.profile===ctx.profile&&m.line_key===ctx.line&&b?.run_id===run&&b.line_key===ctx.line&&b.company_id===ctx.company_id&&b.tenant_id===ctx.tenant_id&&b.version===ctx.verification.policy_version,'DISCOVERY_READBACK');
    need(digest(row.title)===e.title_hash&&(row.harvest_batch===run?row.keyword===frozen.business.keyword:row.process_status==='评论已采'),'DISCOVERY_ROW_OWNER');
    const {company_binding,...actual}=m;
    need(digest(actual)===e.metric_sha256,'DISCOVERY_METRICS_CHANGED');
    videos.push({
      line_key:row.line_key,video_id:row.video_id,video_url:row.video_url,title:row.title,keyword:row.keyword,
      comment_count:row.comment_count,harvest_batch:row.harvest_batch,metrics_digest:m.digest,
      discovery_metrics:{
        version:m.version,run_id:m.run_id,source_commit:m.source_commit,observed_at:m.observed_at,
        likes:m.likes,comment_total:m.comment_total,comment_tier:m.comment_tier,digest:m.digest,
        company_binding:{company_id:b.company_id,tenant_id:b.tenant_id,version:b.version,run_id:b.run_id,line_key:b.line_key},
        evidence_id:m.evidence_id,evidence:{kind:m.evidence.kind,sha256:m.evidence.sha256},pg_jsonb_sha256:row.pg_jsonb_sha256
      }
    });
  }
  const observed=new Set(videos.map(video=>video.video_id));
  return {task_id:owner.task_id,run_id:run,verified,
    ...(!verified?{pending_video_ids:[...retained.keys()].filter(id=>!observed.has(id))}:{}),first_screen_sha256:batch.first,attempt_count:batch.entries.length,all_results_scanned:false,videos};
}
async function readReceipt(pool,ctx,frozen,owner,allowPartial) {
  scope(ctx,frozen,owner);
  const client=await pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await checkCompany(client,ctx);
    const result=await readBatch(client,ctx,frozen,owner,allowPartial);
    await client.query('COMMIT');
    return result;
  }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
}
export function readDiscovery(pool,ctx,frozen,owner) {
  return readReceipt(pool,ctx,frozen,owner,false);
}
function freezeOnConnection(client,input) {
  const bound={connect:async()=>({query:(sql,args)=>client.query(({BEGIN:'SAVEPOINT discovery_config',COMMIT:'RELEASE SAVEPOINT discovery_config',ROLLBACK:'ROLLBACK TO SAVEPOINT discovery_config'})[sql]||sql,args),release(){}})};
  return company.freezeCompanyConfig(bound,input);
}
export async function performDiscovery(pool,ctx,frozen,owner,request,{revalidate=async()=>{}}={}) {
  scope(ctx,frozen,owner);exact(request,['operation','input']);
  if(request.operation==='discovery_context'){
    exact(request.input,[]);
    need(Date.now()<frozen.deadline,'DISCOVERY_DEADLINE');
    await revalidate();
    return {original_directory:discoveryDirectory(ctx,owner,true),business:frozen.business};
  }
  if(request.operation==='discover_readback'){exact(request.input,[]);return readReceipt(pool,ctx,frozen,owner,true);}
  need(request.operation==='discover'&&Date.now()<frozen.deadline,'DISCOVERY_OPERATION');
  const sample=await discoveryOriginals(ctx,frozen,owner,request.input);
  const run=owner.run_id;
  const entries=sample.rows.map(({video,detail,share})=>({id:video.videoId,title_hash:digest(video.title),digest:video.metrics.digest,detail,share,metric_sha256:digest(video.metrics)}));
  const batch={task:owner.task_id,machine:owner.machine_id,business:frozen.business,first:sample.first,screen_count:request.input.titles.length,titles_sha256:digest(request.input.titles),entries};
  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[ctx.tenant_id+'/'+run]);
    await checkCompany(client,ctx);
    const snapshot=await freezeOnConnection(client,{lineHint:ctx.line,runId:run,step:'101',sourceRun:null,taskInputs:{device_binding:{profile:ctx.profile,device_serial:ctx.serial},discovery:batch}});
    need(keywords.selectCompanyKeywords(snapshot,12).includes(frozen.business.keyword),'DISCOVERY_KEYWORD');
    await checkAccount(client,ctx,owner);
    await revalidate();
    need(Date.now()<frozen.deadline,'DISCOVERY_DEADLINE');
    await client.query('COMMIT');
  }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
  const visited=new Set();
  for(const {video} of sample.rows){
    if(visited.has(video.videoId))continue;
    visited.add(video.videoId);
    const accepted=await writeVideo(pool,ctx,frozen,owner,video,revalidate);
    if(!accepted){
      const partial=await readReceipt(pool,ctx,frozen,owner,true);
      return partial.verified?partial:{...partial,blocked_video_id:video.videoId,reason:'VIDEO_BUSY'};
    }
  }
  return readDiscovery(pool,ctx,frozen,owner);
}

async function writeVideo(pool,ctx,frozen,owner,video,revalidate) {
  const client=await pool.connect(),run=owner.run_id;
  try{
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[ctx.line+'/discovery/'+video.videoId]);
    await checkCompany(client,ctx);
    await checkAccount(client,ctx,owner);
    await revalidate();need(Date.now()<frozen.deadline,'DISCOVERY_DEADLINE');
    const prior=(await client.query("SELECT process_status,discovery_metrics->>'run' AS observed_run FROM zenithjoy.leadgen_videos WHERE line_key=$1 AND video_id=$2 FOR UPDATE",[ctx.line,video.videoId])).rows[0];
    const alreadyWritten=prior?.observed_run===run;
    if(!alreadyWritten&&prior?.process_status?.startsWith('处理中:')){
      await client.query('ROLLBACK');
      return false;
    }
    const options={sourceCommit:ctx.source_commit,execution:{run,run_id:run,line:ctx.line,profile:ctx.profile}};
    if(video.metrics.version===2)options.validateRegisteredObservation=(m,s)=>{
      need(m===video.metrics&&Object.entries(s).every(([k,v])=>m[k]===v),'VISUAL_METRICS_SCOPE');
      return m;
    };
    const args={line:ctx.line,run,video,include_handoff:true};
    if(!alreadyWritten)await discovery.discoverMetricsRequest(client,{...args,op:'discover'},options);
    const stored=await discovery.discoverMetricsRequest(client,{...args,op:'discover_readback'},options);
    const row=stored?.handoff;
    need(stored?.metrics_verified&&row?.title===video.title&&row.video_url===video.videoUrl,'DISCOVERY_METRICS_CHANGED');
    need(row.harvest_batch===run?row.keyword===frozen.business.keyword:prior?.process_status==='评论已采','DISCOVERY_ROW_OWNER');
    await revalidate();need(Date.now()<frozen.deadline,'DISCOVERY_DEADLINE');
    await client.query('COMMIT');
    return true;
  }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
}
