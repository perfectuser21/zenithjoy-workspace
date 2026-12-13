import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,realpathSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {publishNativeFile} from '../standalone-native-evidence.mjs';
import {
  reviewStandalonePreparedDecision,standaloneQualificationDecisionId,
} from '../standalone-qualification-preparation.mjs';
import {claimStandaloneCollectionVideo,readStandaloneCollectionSource,recordStandaloneCollectionQualification} from '../standalone-collection-tools.mjs';

const require=createRequire(import.meta.url);
const sha=value=>createHash('sha256').update(value).digest('hex');

test('原来源和实采数在隔离 PostgreSQL 事务中认领，正式资格提交可重放',{
  skip:process.env.ZJ_METRICS_PG_REQUIRED!=='1',
},async t=>{
  const {Pool}=require('pg'),pool=new Pool();
  const runDirectory=mkdtempSync(join(realpathSync(tmpdir()),'qualification-pg-fixture-'));
  const schema='qualification_test_'+randomUUID().replaceAll('-','');
  let created=false;
  t.after(async()=>{
    try {if(created)await pool.query('DROP SCHEMA '+schema+' CASCADE');}
    finally {await pool.end();rmSync(runDirectory,{recursive:true,force:true});}
  });
  assert.match((await pool.query('SELECT current_database() AS db')).rows[0].db,/(?:^|_)scratch$/);
  await pool.query('CREATE SCHEMA '+schema);
  created=true;
  const sql=text=>text.replaceAll('zenithjoy.',schema+'.');
  const query=(text,args)=>pool.query(sql(text),args);
  const scoped={query,connect:async()=>{
    const client=await pool.connect();
    return {query:(text,args)=>client.query(sql(text),args),release:()=>client.release()};
  }};
  const run='test-102',origin='test-101',line='yuesheng',videoId='1234567890123456789';
  const company={company_id:randomUUID(),tenant_id:randomUUID(),policy_id:'test',version:1};
  const snapshot={...company,config_status:'enabled',wiki:{products:[{id:'p'}],audiences:['a']},
    runtime_config:{routing:{line_key:line},video_judgment:{scope:'教学'}}};
  const policy=require('../company-config-lib.js').configTargetProfile(snapshot,'102');
  await query('CREATE TABLE zenithjoy.company_config_runs(company_id uuid,tenant_id uuid,version int,run_id text,source_run text,snapshot jsonb)');
  await query('CREATE TABLE zenithjoy.leadgen_videos(id uuid default gen_random_uuid(),video_id text,video_url text,title text,line_key text,discovery_metrics jsonb,harvest_batch text,process_status text,judgment_status text,judgment_reason text,judgment_config jsonb,transcript text,updated_at timestamptz,discovered_at timestamptz DEFAULT now(),comment_count integer,keyword text)');
  await query('INSERT INTO zenithjoy.company_config_runs VALUES($1,$2,$3,$4,NULL,$5)',
    [company.company_id,company.tenant_id,company.version,run,JSON.stringify(snapshot)]);
  await query('INSERT INTO zenithjoy.leadgen_videos(video_id,video_url,title,line_key,discovery_metrics,harvest_batch,process_status,judgment_status,comment_count,keyword) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
    [videoId,'https://www.douyin.com/video/'+videoId,'测试候选',line,JSON.stringify({
      company_binding:{...company,run_id:origin,line_key:line},comment_total:{value:15},
    }),origin,'待判定','pending',0,'教学']);

  const scope={workflow_key:'douyin_video_processing',line,run_tag:run,source_run:origin,limit:1,company};
  const claim={op:'collect_claim',line,run,source_run:null,limit:1,committed_origin_run:origin,video_id:videoId};
  const before=await readStandaloneCollectionSource(scoped,{...claim,op:'collect_source_read'},scope);
  assert.equal(before.video.comment_count,0);
  assert.equal(before.video.observed_comment_count,15);
  const receipt=await claimStandaloneCollectionVideo(scoped,claim,scope);
  assert.equal(receipt.video.comment_count,0);
  assert.equal(receipt.video.harvest_batch,run);
  assert.equal(receipt.video.process_status,'处理中:'+run);
  assert.deepEqual(await claimStandaloneCollectionVideo(scoped,claim,scope),receipt);

  const runIdentity={task_id:randomUUID(),run_id:randomUUID(),run_tag:run,workflow:'102'};
  const audio=join(runDirectory,'sample.wav');
  const proof=publishNativeFile(runDirectory,'qualification-proof.json',Buffer.from('{}'));
  // 历史材料只作为隔离库回放输入，业务服务没有生成或转写入口。
  const asr=publishNativeFile(runDirectory,'qualification-asr.json',Buffer.from('{"request_id":"test-asr"}'));
  const dossier={scope:{...runIdentity,video_id:videoId,proof_sha256:proof.sha256},policy_sha256:sha(policy),
    transcript:'测试转写',visual:{sha256:'c'.repeat(64),frames:[{label:'A',text:'测试材料'}]},
    audio_sha256:'b'.repeat(64),duration_seconds:20,asr_receipt_sha256:asr.sha256};
  const ref=publishNativeFile(runDirectory,'qualification-dossier.json',Buffer.from(JSON.stringify(dossier)));
  const prepared={identity:runIdentity,args:[videoId,audio],proof_sha256:proof.sha256,status:'prepared',
    preparation_action_name:'prepare',dossier_sha256:sha(JSON.stringify(dossier)),
    dossier_ref:{...ref,path:join(runDirectory,ref.path)},asr_receipt:asr};
  prepared.preparation_receipt=publishNativeFile(runDirectory,'qualification-prepared.json',Buffer.from(JSON.stringify(prepared)));
  const proposal={dossier_sha256:prepared.dossier_sha256,preparation_action_name:'prepare',
    verdict:'matched',reason:'符合资格',transcript_quote:'测试转写',frame_labels:['A']};
  const preparationSha=prepared.preparation_receipt.sha256;
  const reviewed=reviewStandalonePreparedDecision({runDirectory,runIdentity,videoId,audio,preparationSha,proposal});
  const authority={workflow_key:'douyin_video_processing',line,run_tag:run,source_run:origin,limit:1,company,
    qualification_authority:{runDirectory,runIdentity}};
  const request={op:'qualification_submit',line,run,source_run:null,limit:1,committed_origin_run:origin,
    video_id:videoId,proposal,audio_path:audio,preparation_sha256:preparationSha,submission_action_name:'submit',
    decision_sha256:standaloneQualificationDecisionId(reviewed,'submit')};

  await assert.rejects(recordStandaloneCollectionQualification(scoped,{...request,decision_sha256:'x'},authority),
    {code:'STANDALONE_COLLECTION_SUBMIT_EVIDENCE'});
  assert.equal((await recordStandaloneCollectionQualification(scoped,request,authority)).verified,true);
  const read=async()=>(await query('SELECT judgment_status,judgment_reason,transcript,judgment_config,updated_at FROM zenithjoy.leadgen_videos')).rows[0];
  const result=await read();
  assert.equal(result.transcript,'测试转写');
  assert.equal(result.judgment_status,'matched');
  assert.equal(result.judgment_config.qualification_agent.decision_sha256,request.decision_sha256);
  assert.equal((await recordStandaloneCollectionQualification(scoped,request,authority)).verified,true);
  assert.deepEqual(await read(),result);
});
