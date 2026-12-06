import {exact,need,videoScope} from './business-scope.mjs';
import {createDataProvider} from './data-provider.mjs';
async function videoOperation(pool,binding,kind,input) {
  exact(input,[]);
  const c=binding.resource.context,run=binding.run_id;
  if(kind==='video_read' && !binding.business.producer_key){
    const result=await pool.query(`SELECT video_id,video_url,title,judgment_status,process_status,harvest_batch,discovery_metrics
      FROM zenithjoy.leadgen_videos WHERE line_key=$1 AND discovery_metrics->>'run'=$2 ORDER BY video_id LIMIT 51`,[c.line,run]);
    return {rows:result.rows};
  }
  const {videoId,origin,originId}=videoScope(binding);
  const source=`line_key=$1 AND video_id=$2 AND discovery_metrics->>'run'=$3
    AND discovery_metrics->>'run_id'=$4 AND discovery_metrics->'company_binding'->>'company_id'=$5
    AND discovery_metrics->'company_binding'->>'tenant_id'=$6`;
  const values=[c.line,videoId,origin,originId,c.company_id,c.tenant_id];
  if(kind==='video_read'){
    const {rows}=await pool.query(`SELECT * FROM zenithjoy.leadgen_videos WHERE ${source}`,values);
    return {rows};
  }
  let query;
  if(kind==='video_claim'){
    query=`UPDATE zenithjoy.leadgen_videos SET process_status='处理中:'||$7,harvest_batch=$7,updated_at=now() WHERE ${source}
      AND ((process_status IN ('待判定','待采评论') AND judgment_status IN ('pending','matched'))
        OR (process_status='处理中:'||$7 AND harvest_batch=$7)) RETURNING line_key,video_id,video_url,comment_count,updated_at,process_status,harvest_batch`;
  }else{
    query=`UPDATE zenithjoy.leadgen_videos SET process_status='待判定',updated_at=now() WHERE ${source}
      AND process_status='处理中:'||$7 AND harvest_batch=$7 RETURNING video_id,process_status,harvest_batch`;
  }
  const {rows}=await pool.query(query,[...values,run]);
  if(kind==='video_claim')need(rows.length===1,'VIDEO_UNAVAILABLE');
  return {rows};
}

export const createVideoRows=deps=>createDataProvider(['video_read','video_claim','video_release'],
  ({pool,binding,kind,input})=>videoOperation(pool,binding,kind,input),deps,['video_release']);
export const invokeCapability=createVideoRows();
