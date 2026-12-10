import { collectionQualification, qualificationOperations } from './native-collection-qualification.mjs';
import { isDeepStrictEqual } from 'node:util';
import queue from './leadgen-queue.js';
import company from './company-config-lib.js';
import { checkCompany } from './registered-activity/business-scope.mjs';
import { verifyReleasedCollectionTask, requireBusiness as need } from './native-business-task.mjs';

const operations = new Set(['inspect_videos','claim_videos','collect_partial','certify_collected_comment_readback','release_video',...qualificationOperations]);

// 每个原有业务操作仍使用同一真实连接与原事务语义。在最外层持有授权行锁，
// 原助手内部的 BEGIN/COMMIT 转成 savepoint，不能提前释放视频与公司锁。
function inTransaction(client) {
  let sequence=0;
  return {
    query:(sql,args)=>client.query(sql,args),
    connect:async()=>{
      const point='native_business_'+(++sequence);
      return {release(){},query:(sql,args)=>{
        const mapped={BEGIN:'SAVEPOINT '+point,COMMIT:'RELEASE SAVEPOINT '+point,ROLLBACK:'ROLLBACK TO SAVEPOINT '+point};
        return client.query(Object.hasOwn(mapped,sql)?mapped[sql]:sql,args);
      }};
    }
  };
}

export async function performCollection(pool,ctx,frozen,owner,request,{check=checkCompany,revalidate=async()=>{},qualification={},readPrior}={}) {
  need(typeof request==='object' && request && Object.keys(request).length===2 && operations.has(request.operation));
  const {operation,input}=request;
  need(input && typeof input==='object' && !Array.isArray(input));
  const fields=operation==='collect_partial'?['video_id','comment']:operation==='qualification_submit'?['video_id','proposal','original_sha256']:['video_id'];
  need(Object.keys(input).length===fields.length && fields.every(k=>Object.hasOwn(input,k)));
  const id=input.video_id, source=frozen.scope.upstream[id]?.run, run=owner.run_id, line=ctx.line;
  need(frozen.scope.video_ids.includes(id) && source && ctx.tenant_id===owner.tenant_id);
  const url='https://www.douyin.com/video/'+id;
  const client=await pool.connect(), tx=inTransaction(client);
  const invoke=(op,details={})=>queue.queueRequest(tx,{op,run,line,...details});
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[owner.tenant_id+'/'+run]);
    await check(tx,ctx);
    const origin=await client.query(`SELECT 1 FROM zenithjoy.company_config_runs WHERE company_id=$1 AND tenant_id=$2
      AND run_id=$3 AND snapshot->'runtime_config'->'routing'->>'line_key'=$4 FOR SHARE`,[ctx.company_id,ctx.tenant_id,source,line]);
    need(origin.rows.length===1,'BUSINESS_SOURCE_MISMATCH');
    const videos=(await client.query(`SELECT video_id,video_url,title,keyword,updated_at,harvest_batch,process_status,judgment_status FROM zenithjoy.leadgen_videos
      WHERE line_key=$1 AND video_id=$2 FOR UPDATE`,[line,id])).rows;
    need(videos.length===1 && videos[0].video_url===url,'BUSINESS_VIDEO_MISMATCH');
    const v=videos[0], own=v.harvest_batch===run && v.process_status==='处理中:'+run;
    const released=v.harvest_batch===run && v.process_status==='待判定';
    let recoverable=false;
    if(v.harvest_batch!==source && !own && !released && v.process_status==='待判定' && v.judgment_status==='pending' &&
        ['inspect_videos','claim_videos'].includes(operation) && typeof readPrior==='function'){
      verifyReleasedCollectionTask(await readPrior(v.harvest_batch),v.harvest_batch,owner,frozen,id);
      const binding=await company.readCollectionAccountBinding(tx,{lineKey:line,run:v.harvest_batch,sourceRun:null});
      need(binding.company_id===ctx.company_id && binding.tenant_id===ctx.tenant_id && binding.profile===ctx.profile &&
        binding.device_serial===ctx.serial && binding.douyin_id===ctx.account,'BUSINESS_PREVIOUS_BINDING_MISMATCH');
      recoverable=true;
    }
    need(v.harvest_batch===source || own || released || recoverable,'BUSINESS_OWNER_MISMATCH');
    await revalidate();
    let reply;
    if(operation==='inspect_videos') {
      const inspected=await invoke(operation,{video_ids:[id],include_discovery_protection:true});
      need(inspected.length===1 && inspected[0].video_id===id);
      const {rows:profiles}=await client.query("SELECT runtime_config->'platform_accounts' AS accounts FROM zenithjoy.tenant_company_profiles WHERE company_id=$1 AND tenant_id=$2 AND config_status='enabled' AND config_version=$3 FOR SHARE",[ctx.company_id,ctx.tenant_id,ctx.verification.policy_version]);
      need(profiles.length===1 && Array.isArray(profiles[0].accounts),'BUSINESS_COMPANY_ACCOUNTS_UNKNOWN');
      const accounts=profiles[0].accounts.filter(a=>a.enabled===true && a.verification_status==='verified' && (a.platform===undefined || a.platform==='douyin'));
      need(accounts.length>0 && accounts.every(a=>a.tenant_id===ctx.tenant_id && a.company_id===ctx.company_id && typeof a.douyin_id==='string' && a.douyin_id.trim()),'BUSINESS_COMPANY_ACCOUNTS_UNKNOWN');
      reply=[{...inspected[0],video_url:v.video_url,title:v.title,keyword:v.keyword,updated_at:v.updated_at,source_run:source,
        excluded_douyin_ids:[...new Set(accounts.map(a=>a.douyin_id))]}];
    } else if(operation==='claim_videos') {
      if(!own){
        need((v.harvest_batch===source || recoverable) && ['待判定','待采评论'].includes(v.process_status),'BUSINESS_CLAIM_UNAVAILABLE');
        // 本次采集为独立运行，上游只证明该视频来源。
        await company.freezeCompanyConfig(tx,{lineHint:line,runId:run,sourceRun:null,step:'102',
          taskInputs:{device_binding:{profile:ctx.profile,device_serial:ctx.serial}}});
        const result=await invoke(operation,{video_ids:[id],limit:1,config_required:true});
        need(result.length===1 && result[0].video_id===id && result[0].harvest_batch===run,'BUSINESS_CLAIM_UNAVAILABLE');
      }
      reply={video_id:id,run_id:run,owned:true};
    } else if(qualificationOperations.has(operation)){
      need(own,'BUSINESS_NOT_OWNER');
      reply=await collectionQualification({client,ctx,frozen,owner,input,operation,revalidate,...qualification});
    } else if(operation==='release_video') {
      need(own || released,'BUSINESS_NOT_OWNER');
      if(own) await invoke(operation,{video_id:id});
      const read=await client.query('SELECT 1 FROM zenithjoy.leadgen_videos WHERE line_key=$1 AND video_id=$2 AND harvest_batch=$3 AND process_status=$4',[line,id,run,'待判定']);
      need(read.rows.length===1,'BUSINESS_RELEASE_UNCONFIRMED');
      reply={video_id:id,released:true};
    } else {
      need(own || (released && operation==='certify_collected_comment_readback'),'BUSINESS_NOT_OWNER');
      const rows=async()=> (await client.query('SELECT id,douyin_id,comment_body FROM zenithjoy.leadgen_comments WHERE line_key=$1 AND harvest_batch=$2 AND source_video_url=$3 ORDER BY id',[line,run,url])).rows;
      if(operation==='collect_partial'){
        const c=structuredClone(input.comment);
        need(c && c.sourceVideoUrl===url && c.recipientEvidence?.status==='verified' &&
          c.recipientEvidence.scope && [1,2].includes(c.recipientEvidence.version));
        const binding=await company.readCollectionAccountBinding(tx,{lineKey:line,run,sourceRun:null});
        need(c.recipientEvidence.company_binding===undefined || isDeepStrictEqual(c.recipientEvidence.company_binding,binding),'BUSINESS_RECIPIENT_BINDING_CONFLICT');
        c.recipientEvidence.company_binding=binding;
        for(const [key,value] of Object.entries({line_key:line,run,source_run:null,profile:ctx.profile,video_id:id,video_url:url})){
          need(!Object.hasOwn(c.recipientEvidence.scope,key) || c.recipientEvidence.scope[key]===value,'BUSINESS_RECIPIENT_SCOPE_CONFLICT');
          c.recipientEvidence.scope[key]=value;
        }
        need(
          c.recipientEvidence.scope?.video_id===id && c.recipientEvidence.scope?.run===run && c.recipientEvidence.scope?.source_run===null);
        const existing=(await rows()).filter(r=>r.douyin_id===c.douyinId && r.comment_body===c.commentBody);
        if(!existing.length){
          const total=await client.query('SELECT count(*)::int AS n FROM zenithjoy.leadgen_comments WHERE line_key=$1 AND harvest_batch=$2',[line,run]);
          need(total.rows[0].n<frozen.commentLimit,'BUSINESS_COMMENT_LIMIT');
          const outcome=await invoke(operation,{video_id:id,video_url:url,source_run:null,comments:[c],history:[]});
          need(outcome.inserted===1,'BUSINESS_COMMENT_NOT_INSERTED');
        }
      }
      const committed=await rows();
      need(committed.length>0 && committed.length<=frozen.commentLimit,'BUSINESS_NO_CERTIFIED_COMMENTS');
      const commentIds=[];
      for(const row of committed){
        const verified=await invoke('certify_collected_comment_readback',{video_id:id,comment_id:row.id,source_run:null});
        need(verified.verified===true && verified.id===row.id);
        commentIds.push(row.id);
      }
      reply={verified:true,video_id:id,run_id:run,comment_ids:commentIds};
    }
    await revalidate();
    await client.query('COMMIT');
    return reply;
  } catch(error){
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}
