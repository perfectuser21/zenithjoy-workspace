import test from 'node:test';
import assert from 'node:assert/strict';
import {discoverySample} from '../native-discovery-business.mjs';

test('101 首屏原序和两种互斥的额度',()=>{
  const cards=['甲','乙','甲'];
  assert.deepEqual(discoverySample(cards,{max_attempts:2}),['甲','乙']);
  assert.throws(()=>discoverySample(cards,{max_candidates:2}),/LIMIT/);
  assert.throws(()=>discoverySample(cards,{max_attempts:2,max_candidates:3}),/LIMIT/);
  assert.deepEqual(discoverySample(cards,{max_candidates:3}),cards);
});

import {createHash,randomUUID} from 'node:crypto';
import {readFileSync,writeFileSync,utimesSync} from 'node:fs';
import path from 'node:path';
import {isolatedScoring} from './fixtures/native-scoring-business-pg.mjs';
import {verifyWorkflowDelivery} from '../registered-activity/business-readback-verifier.mjs';
import {runBusinessRequest} from '../native-business-dispatch.mjs';
import {performDiscovery,readDiscovery} from '../native-discovery-business.mjs';
test('101 原生取证在隔离 PG 入库、同单重试、独立读回',async t=>{
  const {dir,pool}=await isolatedScoring(t);
  const company=randomUUID(),tenant=randomUUID(),owner={task_id:randomUUID(),run_id:randomUUID(),tenant_id:tenant,machine_id:'test-mac'};
  const ctx={tenant_id:tenant,company_id:company,profile:'fixture',line:'jinuo',serial:'simulated',account:'fixture-account',source_commit:'a'.repeat(40),native_root:dir,verification:{policy_id:'policy1',policy_version:1}};
  const frozen={business:{keyword:'人工智能',max_attempts:1,search_filters:{}},deadline:Date.now()+300000};
  const policy={company_id:company,tenant_id:tenant,version:1,config_status:'enabled',runtime_config:{policy_id:'policy1',routing:{line_key:ctx.line,profiles:[ctx.profile]},search_strategy:{keywords:['人工智能']},platform_accounts:[{enabled:true,verification_status:'verified',platform:'douyin',company_id:company,tenant_id:tenant,profile:ctx.profile,device_serial:ctx.serial,douyin_id:ctx.account}]}};
  await pool.query('ALTER TABLE zenithjoy.leadgen_videos ADD COLUMN IF NOT EXISTS discovery_metrics jsonb');
  await pool.query("INSERT INTO zenithjoy.tenant_company_profiles VALUES($1,$2,1,'enabled',$3)",[company,tenant,policy.runtime_config]);
  await pool.query('INSERT INTO zenithjoy.company_config_versions VALUES($1,$2,1,$3)',[company,tenant,policy]);
  const {original_directory:root}=await performDiscovery(pool,ctx,frozen,owner,{operation:'discovery_context',input:{}});
  assert.ok(root.endsWith(path.join(owner.task_id,owner.run_id)));
  function file(name,contents) {
    writeFileSync(path.join(root,name),contents,{mode:0o600});
    return {name,sha256:createHash('sha256').update(contents).digest('hex')};
  }
  const grid=readFileSync(new URL('./fixtures/real-search-results-grid.xml',import.meta.url),'utf8');
  const titles=[...grid.matchAll(/text="([^"]+)" resource-id="com.ss.android.ugc.aweme:id\/desc"/g)].map(m=>m[1]);
  assert.equal(titles.length,4);
  const vid='7000000000000000001';
  const page=nodes=>'<hierarchy>'+nodes.map(props=>'<node package="com.ss.android.ugc.aweme" '+Object.entries(props).map(([k,v])=>k+'="'+v+'"').join(' ')+'/>').join('')+'</hierarchy>';
  const input={keyword:'人工智能',search_filters:{},first_screen:file('grid.xml',grid),titles,attempts:[{title:titles[0],url:'https://www.douyin.com/video/'+vid,likes_raw:'32',comment_total_raw:'14',detail:file('detail.xml',page([{text:titles[0]},{'content-desc':'评论14，按钮'},{'content-desc':'未点赞，喜欢32，按钮'}])),share:file('share.xml',page([{text:'https://www.douyin.com/video/'+vid}]))}]};
  const request={operation:'discover',input};
  const call=(f=frozen,r=request,o=owner)=>performDiscovery(pool,ctx,f,o,r);
  await assert.rejects(call(frozen,request,{...owner,tenant_id:randomUUID()}),/IDENTITY/);
  await assert.rejects(call({...frozen,business:{...frozen.business,max_candidates:1}}),/LIMIT/);
  await assert.rejects(call(frozen,{...request,input:{...input,titles:titles.slice(1)}}),/SLOT_OR_ORDER/);
  await assert.rejects(call(frozen,{...request,input:{...input,attempts:[]}}),/ATTEMPT/);
  await assert.rejects(performDiscovery(pool,ctx,frozen,owner,request,{revalidate:async()=>{throw Error('REVOKED');}}),/REVOKED/);
  assert.equal((await pool.query('SELECT * FROM zenithjoy.leadgen_videos WHERE video_id=$1',[vid])).rowCount,0);
  const result=await call();
  assert.equal(result.videos[0].video_id,vid);assert.equal(result.all_results_scanned,false);
  assert.deepEqual(await call(),result);assert.deepEqual(await readDiscovery(pool,ctx,frozen,owner),result);
  const route={...frozen,workflow:'douyin_video_discovery',resource:{context:ctx}};
  const receipt=await runBusinessRequest({principal:owner},{readOnly:true,readScope:async()=>route,
    connect:async()=>({connect:()=>pool.connect(),end:async()=>{}}),
    handlers:new Map([[route.workflow,{read:readDiscovery}]])});
  const run={run_id:owner.run_id,task_id:owner.task_id};
  assert.deepEqual(verifyWorkflowDelivery({run,result:{...run,status:'completed'},businessReadback:receipt}),{verified:true,evidence:receipt.evidence});
  const persisted=(await pool.query('SELECT line_key,keyword,harvest_batch,discovery_metrics,discovery_metrics::text AS db_text,comment_count FROM zenithjoy.leadgen_videos WHERE video_id=$1',[vid])).rows[0];
  assert.equal(persisted.harvest_batch,owner.run_id);assert.equal(persisted.discovery_metrics.comment_total.value,14);assert.equal(persisted.comment_count,0);
  const handed=result.videos[0], dbMetrics=persisted.discovery_metrics;
  assert.equal(handed.line_key,persisted.line_key);
  assert.equal(handed.keyword,persisted.keyword);
  assert.equal(handed.comment_count,persisted.comment_count);
  assert.deepEqual(handed.discovery_metrics,{
    version:dbMetrics.version,run_id:owner.run_id,source_commit:ctx.source_commit,observed_at:dbMetrics.observed_at,
    likes:dbMetrics.likes,comment_total:dbMetrics.comment_total,comment_tier:dbMetrics.comment_tier,
    evidence_id:owner.run_id+'-candidate1-link-t1',
    company_binding:{company_id:ctx.company_id,tenant_id:ctx.tenant_id,version:ctx.verification.policy_version,run_id:owner.run_id,line_key:persisted.line_key},
    digest:dbMetrics.digest,evidence:{kind:dbMetrics.evidence.kind,sha256:dbMetrics.evidence.sha256},
    pg_jsonb_sha256:createHash('sha256').update(persisted.db_text).digest('hex')
  });
  assert.equal(handed.discovery_metrics.evidence_id,dbMetrics.evidence_id);
  assert.deepEqual(handed.discovery_metrics.company_binding,dbMetrics.company_binding);
  await pool.query("UPDATE zenithjoy.leadgen_videos SET discovery_metrics=jsonb_set(discovery_metrics,'{company_binding,private_marker}','true') WHERE video_id=$1",[vid]);
  const privateRead=await readDiscovery(pool,ctx,frozen,owner);
  assert.deepEqual(privateRead.videos[0].discovery_metrics.company_binding,handed.discovery_metrics.company_binding);
  await pool.query("UPDATE zenithjoy.leadgen_videos SET discovery_metrics=jsonb_set(discovery_metrics,'{evidence_id}',to_jsonb($1::text)) WHERE video_id=$2",[owner.run_id+'-candidate2-link-t1',vid]);
  await assert.rejects(readDiscovery(pool,ctx,frozen,owner),/DISCOVERY_EVIDENCE_ID/);
  await pool.query('UPDATE zenithjoy.leadgen_videos SET discovery_metrics=$1::jsonb WHERE video_id=$2',[persisted.db_text,vid]);
  assert.equal('inserted' in handed,false);
  await assert.rejects(readDiscovery(pool,ctx,frozen,{...owner,task_id:randomUUID()}),/BATCH/);
  await pool.query("UPDATE zenithjoy.leadgen_videos SET discovery_metrics=jsonb_set(discovery_metrics,'{comment_total,value}','100') WHERE video_id=$1",[vid]);
  await assert.rejects(readDiscovery(pool,ctx,frozen,owner),/CHANGED/);
  const next={...owner,task_id:randomUUID(),run_id:randomUUID()};
  const f2={...frozen,business:{...frozen.business,max_attempts:2}};
  const second=await performDiscovery(pool,ctx,f2,next,{operation:'discovery_context',input:{}});
  const submit=(name,bytes)=>{
    writeFileSync(path.join(second.original_directory,name),bytes,{mode:0o600});
    return {name,sha256:createHash('sha256').update(bytes).digest('hex')};
  };
  // 图片语义来自测试操作者，事务只确认该次图片确实归档以及读数真实入库。
  const png=readFileSync(new URL('./fixtures/real-filter-panel-4row.png',import.meta.url));
  const screen=submit('grid.xml',grid), attempts=[];
  for(let i=0;i<2;i++){
    attempts.push({...input.attempts[0],detail:submit('detail'+i+'.png',png),
      share:submit('share'+i+'.xml',page([{text:'https://www.douyin.com/video/'+vid}]))});
  }
  const historic=randomUUID();
  await pool.query("UPDATE zenithjoy.leadgen_videos SET process_status='评论已采',harvest_batch=$1,keyword='历史词',comment_count=9 WHERE video_id=$2",[historic,vid]);
  const duplicate={operation:'discover',input:{...input,first_screen:screen,titles:[titles[0],titles[0]],attempts}};
  const repeated=await performDiscovery(pool,ctx,f2,next,duplicate);
  assert.equal(repeated.videos.length,1);assert.equal(repeated.attempt_count,2);
  assert.equal(repeated.videos[0].harvest_batch,historic);
  assert.equal(repeated.videos[0].line_key,ctx.line);
  assert.equal(repeated.videos[0].discovery_metrics.company_binding.run_id,next.run_id);
  assert.equal(repeated.videos[0].discovery_metrics.evidence_id,next.run_id+'-candidate1-link-t1');
  assert.equal(repeated.videos[0].keyword,'历史词');assert.equal(repeated.videos[0].comment_count,9);
  assert.equal(repeated.videos[0].discovery_metrics.comment_total.value,14);
  assert.equal(repeated.videos[0].discovery_metrics.run_id,next.run_id);
  assert.equal('inserted' in repeated.videos[0],false);
  assert.equal((await pool.query('SELECT keyword FROM zenithjoy.leadgen_videos WHERE video_id=$1',[vid])).rows[0].keyword,'历史词');
  assert.deepEqual(await readDiscovery(pool,ctx,f2,next),repeated);
  await assert.rejects(readDiscovery(pool,ctx,frozen,owner),/COUNT/);
  const many={...owner,task_id:randomUUID(),run_id:randomUUID()};
  const multi=await performDiscovery(pool,ctx,f2,many,{operation:'discovery_context',input:{}});
  const save=(name,contents)=>{
    writeFileSync(path.join(multi.original_directory,name),contents,{mode:0o600});
    return {name,sha256:createHash('sha256').update(contents).digest('hex')};
  };
  const ids=['7000000000000000002','7000000000000000003'];
  const multiInput={...input,first_screen:save('grid.xml',grid),titles:titles.slice(0,2),attempts:[]};
  for(const [i,id] of ids.entries()) {
    const url='https://www.douyin.com/video/'+id;
    multiInput.attempts.push({title:titles[i],url,likes_raw:'32',comment_total_raw:'14',detail:save('detail'+i+'.png',png),share:save('url'+i+'.xml',page([{text:url}]))});
  }
  const xreq={operation:'discover',input:multiInput};
  await pool.query("INSERT INTO zenithjoy.leadgen_videos(line_key,video_id,video_url,title,keyword,harvest_batch,process_status) VALUES($1,$2,$3,$4,$5,$6,$7)",[ctx.line,ids[1],multiInput.attempts[1].url,titles[1],'原词',historic,'处理中:'+historic]);
  const missingRights={...ctx,account:'非授权账号'};
  await assert.rejects(performDiscovery(pool,missingRights,f2,many,xreq));
  const facts=()=>pool.query('SELECT video_id,xmin::text AS revision,harvest_batch FROM zenithjoy.leadgen_videos WHERE line_key=$1 AND video_id=ANY($2) ORDER BY video_id',[ctx.line,ids]);
  assert.equal((await facts()).rowCount,1);
  const runMany=()=>performDiscovery(pool,ctx,f2,many,xreq);
  let partial;
  try { partial=await runMany(); }
  finally { assert.equal((await facts()).rows[0].video_id,ids[0],'第二条忙时首条已经独立提交'); }
  assert.equal(partial.verified,false);
  assert.deepEqual(partial.videos.map(v=>v.video_id),ids.slice(0,1));
  assert.deepEqual(partial.pending_video_ids,ids.slice(1));
  assert.equal(partial.blocked_video_id,ids[1]);
  const beforeRetry=(await facts()).rows;
  assert.equal(beforeRetry[0].harvest_batch,many.run_id);
  assert.equal(beforeRetry[1].harvest_batch,historic);
  await assert.rejects(readDiscovery(pool,ctx,f2,many),/COUNT/);
  const partialRead=await performDiscovery(pool,ctx,f2,many,{operation:'discover_readback',input:{}});
  assert.equal(partialRead.verified,false);assert.deepEqual(partialRead.videos,partial.videos);
  await pool.query("UPDATE zenithjoy.leadgen_videos SET process_status='待判定' WHERE line_key=$1 AND video_id=$2",[ctx.line,ids[1]]);
  const complete=await runMany();
  assert.equal(complete.verified,true);
  assert.deepEqual(complete.videos.map(v=>v.discovery_metrics.evidence_id),[1,2].map(i=>many.run_id+'-candidate'+i+'-link-t1'));
  assert.deepEqual(complete.videos.map(v=>v.video_id),ids);
  assert.deepEqual(await readDiscovery(pool,ctx,f2,many),complete);
  assert.equal((await facts()).rows[0].revision,beforeRetry[0].revision,'同单重试不重复更新首条');
  utimesSync(path.join(root,'grid.xml'),1,1);
  await assert.rejects(call(),/STALE/);
});
