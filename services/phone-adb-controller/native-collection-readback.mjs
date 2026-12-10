import committed from './leadgen-committed-partial.js';
import { checkCompany } from './registered-activity/business-scope.mjs';
import { requireBusiness as need } from './native-business-task.mjs';

// 宿主 verifier 使用独立连接，只读重查业务事实。调用方由宿主核对冻结单与 run。
export async function readCommittedCollection(pool,ctx,frozen,owner) {
  need(ctx.tenant_id===owner.tenant_id && frozen.scope.video_ids.length>0);
  const client=await pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await checkCompany(client,ctx);
    const urls=frozen.scope.video_ids.map(id=>'https://www.douyin.com/video/'+id);
    const {rows}=await client.query('SELECT id,source_video_url FROM zenithjoy.leadgen_comments WHERE line_key=$1 AND harvest_batch=$2 ORDER BY id LIMIT $3',
      [ctx.line,owner.run_id,frozen.commentLimit+1]);
    need(rows.length>0 && rows.length<=frozen.commentLimit,'BUSINESS_CERTIFIED_COUNT');
    const entries=[];
    for (const row of rows) {
      const position=urls.indexOf(row.source_video_url);
      need(position!==-1,'BUSINESS_COMMENT_OUTSIDE_SCOPE');
      const video=frozen.scope.video_ids[position];
      const verified=await committed.certificationReadback(client,{video_id:video,run:owner.run_id,comment_id:row.id,source_run:null},{lineKey:ctx.line});
      need(verified.verified===true && verified.id===row.id,'BUSINESS_CERTIFICATION_FAILED');
      entries.push({video_id:video,comment_id:row.id});
    }
    await client.query('COMMIT');
    return {task_id:owner.task_id,run_id:owner.run_id,verified:true,comments:entries};
  } catch(error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}
