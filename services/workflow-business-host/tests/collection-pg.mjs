import assert from 'node:assert/strict';
import {checkReadbackCommand} from './verify-readback-cli.mjs';
import {randomUUID,createHash} from 'node:crypto';
import pg from 'pg';
import {performCollection} from '../../phone-adb-controller/native-collection-business.mjs';
import {readCommittedCollection} from '../../phone-adb-controller/native-collection-readback.mjs';
import {frozenCollection} from '../../phone-adb-controller/native-business-task.mjs';
import {readFileSync,realpathSync} from 'node:fs';
import {basename,join} from 'node:path';
import {tmpdir} from 'node:os';

const dir=process.env.PGHOST;
assert.match(basename(dir),/^native-collection-test\.[A-Za-z0-9]+$/);
assert.equal(realpathSync(dir),join(realpathSync(tmpdir()),basename(dir)));
assert.equal(readFileSync(dir+'/fixture-owner','utf8'),process.env.FIXTURE_OWNER);
const pool=new pg.Pool({host:dir,database:'zenithjoy',user:'native_test'});
const vid='7000000000000000001',line='yuesheng',url='https://www.douyin.com/video/'+vid;
const company_id=randomUUID(),tenant_id=randomUUID(),run_id=randomUUID(),source=randomUUID(),profile='fixture-profile',serial='fixture-serial';
const principal={task_id:randomUUID(),run_id,tenant_id,machine_id:'fixture-machine'};
const ctx={company_id,tenant_id,profile,serial,line,account:'test_sender',verification:{policy_id:'fixture-policy',policy_version:1}};
const policy={company_id,tenant_id,version:1,policy_id:'fixture-policy',company_key:'test',config_status:'enabled',
  wiki:{products:[{id:'p'}],audiences:['sample']},runtime_config:{policy_id:'fixture-policy',routing:{line_key:line,profiles:[profile]},
  video_judgment:{instructions:'测试政策'},comment_scoring:{criteria:{A:'A',B:'B',C:'C','不相关':'不相关'},confidence_threshold:.6},
  platform_accounts:[{company_id,tenant_id,platform:'douyin',profile,device_serial:serial,douyin_id:'test_sender',verification_status:'verified',enabled:true}]}};
const runInput={binding_key:'fixture',run_tag:run_id,business:{comment_limit:1,scope:{video_ids:[vid],upstream:{[vid]:{run:source}}}}};
const task={id:principal.task_id,status:'in_progress',claimed_by:'foundation:'+principal.machine_id,payload:{source:'notion_foundation',requires_native_agent:true,
tenant_id,workflow_key:'douyin_video_processing',foundation_request:{machine_id:principal.machine_id}},result:{foundation_runner:{execution_mode:'native-parent',machine_id:principal.machine_id,task_id:principal.task_id,run_id,input:runInput,
run:{task_id:principal.task_id,run_id,contract:{workflow:'douyin_video_processing'},input:runInput}}}};
const frozen=frozenCollection(task,principal);
const call=(operation,extra={})=>performCollection(pool,ctx,frozen,principal,{operation,input:{video_id:vid,...extra}});
const hash=x=>createHash('sha256').update(x).digest('hex');
const nickname='测试人',body='需要样本',who='fictional_123',prefix=run_id+'-v'+vid+'-collection';
const pkg='com.ss.android.ugc.aweme';
const raw={profile:`<hierarchy><node package="${pkg}" text="${nickname}" content-desc="${nickname}，复制名字和修改备注"/><node package="${pkg}" text="抖音号：${who}"/><node package="${pkg}" text="企业负责人"/></hierarchy>`,
returned:`<hierarchy><node package="${pkg}" class="android.widget.TextView" resource-id="${pkg}:id/title" text="4条评论"/><node package="${pkg}" class="android.widget.EditText" resource-id="${pkg}:id/ety"/><node package="${pkg}" class="android.widget.FrameLayout" resource-id="${pkg}:id/fhn" text="" content-desc="${nickname},${body},09-27, · 山东,回复 按钮,"/></hierarchy>`};
const scope={comment_encoding:'canonical',line_key:line,run:run_id,source_run:null,video_id:vid,video_url:url,profile,
douyin_id:who,nickname,comment_body_sha256:hash(body),profile_eid:prefix+'-person1-t1',video_identity_eid:prefix+'-after-card1'};
const binding={company_id,tenant_id,version:1,run_id,line_key:line,source_run:null,profile,device_serial:serial,douyin_id:'test_sender',verification_status:'verified',enabled:true};
const comment={nickname,commentBody:body,douyinId:who,profileUrl:'https://v.douyin.com/fixture/',sourceVideo:'样本',sourceVideoUrl:url,
recipientEvidence:{version:1,receipt_id:randomUUID(),status:'verified',scope,company_binding:binding,raw,sha256:{profile:hash(raw.profile),returned:hash(raw.returned)},
video_identity:{verified:true,content_type:'video',expected_video_id:vid,observed_video_id:vid,evidence_id:scope.video_identity_eid}}};
try {
 await pool.query(`CREATE SCHEMA zenithjoy;
 CREATE TABLE zenithjoy.db_audit(org_id uuid,member_id text,action text,detail jsonb);
 CREATE TABLE zenithjoy.tenant_company_profiles(company_id uuid,tenant_id uuid,config_version int,config_status text,runtime_config jsonb);
 CREATE TABLE zenithjoy.company_config_versions(company_id uuid,tenant_id uuid,version int,snapshot jsonb);
 CREATE TABLE zenithjoy.company_config_runs(company_id uuid,tenant_id uuid,version int,run_id text,source_run text,snapshot jsonb,task_inputs jsonb,primary key(company_id,run_id));
 CREATE TABLE zenithjoy.leadgen_videos(id serial primary key,line_key text,video_id text,video_url text,title text,keyword text,judgment_status text,judgment_config jsonb,judgment_reason text,transcript text,comment_count int,discovery_metrics jsonb,process_status text,harvest_batch text,updated_at timestamptz,discovered_at timestamptz);
 CREATE TABLE zenithjoy.leadgen_comments(id uuid default gen_random_uuid(),line_key text,dedup_key text,harvest_batch text,keyword text,source_video text,source_video_url text,comment_body text,nickname text,douyin_id text,profile_url text,account_type text,comment_time text,profile_ip text,region text,recipient_evidence jsonb,process_status text default '待分拣',relevance text,intent_grade text,judgment_reason text,judgment_config jsonb,unique(line_key,dedup_key));`);
 await pool.query("INSERT INTO zenithjoy.tenant_company_profiles VALUES ($1,$2,1,'enabled',$3)",[company_id,tenant_id,policy.runtime_config]);
 await pool.query('INSERT INTO zenithjoy.company_config_versions VALUES ($1,$2,1,$3)',[company_id,tenant_id,policy]);
 await pool.query("INSERT INTO zenithjoy.company_config_runs VALUES ($1,$2,1,$3,NULL,$4,'{}')",[company_id,tenant_id,source,policy]);
 await pool.query("INSERT INTO zenithjoy.leadgen_videos(line_key,video_id,video_url,title,judgment_status,judgment_config,process_status,harvest_batch) VALUES($1,$2,$3,'样本','matched',$4,'待采评论',$5)",[line,vid,url,{company_id,tenant_id,version:1,policy_id:policy.policy_id,run_id:source},source]);
 assert.throws(()=>frozenCollection(task,{...principal,run_id:randomUUID()}));
 assert.equal((await call('inspect_videos'))[0].video_id,vid);
 assert.equal((await call('claim_videos')).owned,true);
 const identity=async()=>(await pool.query('SELECT ctid::text,harvest_batch FROM zenithjoy.leadgen_videos')).rows[0];
 const before=await identity();
 assert.equal((await call('claim_videos')).owned,true);
 assert.deepEqual(await identity(),before);
 const forged=structuredClone(comment); forged.recipientEvidence.company_binding.company_id=randomUUID();
 await assert.rejects(call('collect_partial',{comment:forged}),/BUSINESS_RECIPIENT_BINDING_CONFLICT/);
 delete comment.recipientEvidence.company_binding;
 const result=await call('collect_partial',{comment});
 assert.equal(result.comment_ids.length,1);
 assert.deepEqual(result,await call('collect_partial',{comment}));
 assert.deepEqual(result,await call('certify_collected_comment_readback'));
 assert.equal((await call('release_video')).released,true);
 assert.deepEqual(result,await call('certify_collected_comment_readback'));
 const independent=await readCommittedCollection(pool,ctx,frozen,principal);
 assert.deepEqual(independent.comments,[{video_id:vid,comment_id:result.comment_ids[0]}]);
 await checkReadbackCommand({dir,ctx,task,principal,commentId:result.comment_ids[0],videoId:vid});
 await assert.rejects(readCommittedCollection(pool,ctx,frozen,{...principal,run_id:randomUUID()}));
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM zenithjoy.leadgen_comments')).rows[0].n,1);
 // 第二份合成视频用于独立验证持久化资格与策略重放。外部转写和原件在此用受控输入代替。
 const second='7000000000000000002',secondUrl='https://www.douyin.com/video/'+second;
 const other={...frozen,scope:{...frozen.scope,video_ids:[second],upstream:{[second]:{run:source}}}};
 await pool.query("INSERT INTO zenithjoy.leadgen_videos(line_key,video_id,video_url,title,judgment_status,process_status,harvest_batch) VALUES ($1,$2,$3,'资格样本','pending','待采评论',$4)",[line,second,secondUrl,source]);
 const original={manifest_sha256:hash('manifest'),visual_sha256:hash('visual'),audio_sha256:hash('audio'),duration_seconds:9,coverage:[{label:'A'}]};
 const qualification={readOriginals:async()=>original,transcribe:async()=>({text:'合成用户有需求',provider_receipt_sha256:hash('asr')})};
 const run=(operation,input={})=>performCollection(pool,ctx,other,principal,{operation,input:{video_id:second,...input}},{qualification});
 assert.equal((await run('claim_videos')).owned,true);
 const prepared=await run('qualification_prepare');
 assert.equal(prepared.transcript,'合成用户有需求');
 const proposal={verdict:'matched',quote:'有需求',policy_quote:'测试政策',reason:'合成资格'};
 await assert.rejects(run('qualification_submit',{original_sha256:hash('other'),proposal}));
 await assert.rejects(run('qualification_submit',{original_sha256:prepared.original_sha256,proposal:{...proposal,quote:'伪造'}}));
 const submitted=await run('qualification_submit',{original_sha256:prepared.original_sha256,proposal});
 assert.equal(submitted.verified,true);
 assert.equal((await run('qualification_readback')).decision_run,run_id);
 const evidence=(await pool.query('SELECT judgment_config FROM zenithjoy.leadgen_videos WHERE video_id=$1',[second])).rows[0].judgment_config;
 assert.equal(evidence.source_101_run,source);
 assert.equal(evidence.registered_proof.manifest_sha256,original.manifest_sha256);
 // 前一张本公司单确实释放了同一 pending 视频，其原 101 来源仍可核实。
 const third='7000000000000000003',lastUrl='https://www.douyin.com/video/'+third;
 const oldRun=randomUUID(),oldId=randomUUID(),previous=structuredClone(task);
 const oldInput={...runInput,run_tag:oldRun,business:{...runInput.business,scope:{video_ids:[third],upstream:{[third]:{run:source}}}}};
 Object.assign(previous,{id:oldId,status:'blocked'});
 Object.assign(previous.result.foundation_runner,{task_id:oldId,run_id:oldRun,input:oldInput});
 Object.assign(previous.result.foundation_runner.run,{task_id:oldId,run_id:oldRun,input:oldInput});
 previous.result.foundation_reconciliation={run_id:oldRun,status:'blocked',result_sha256:'f'.repeat(64)};
 previous.result.foundation_result={task_id:oldId,run_id:oldRun,status:'needs_review'};
 const again={...frozen,scope:oldInput.business.scope};
 await pool.query("INSERT INTO zenithjoy.company_config_runs VALUES ($1,$2,1,$3,NULL,$4,$5)",[company_id,tenant_id,oldRun,policy,{device_binding:{profile,device_serial:serial}}]);
 await pool.query("INSERT INTO zenithjoy.leadgen_videos(line_key,video_id,video_url,judgment_status,process_status,harvest_batch) VALUES ($1,$2,$3,'pending','待判定',$4)",[line,third,lastUrl,oldRun]);
 const callPrior=(op,prior=previous,current=ctx)=>performCollection(pool,current,again,principal,{operation:op,input:{video_id:third}},
   {readPrior:async id=>{assert.equal(id,oldRun);return prior;}});
 await assert.rejects(callPrior('claim_videos',{...previous,status:'in_progress'}));
 await assert.rejects(callPrior('claim_videos',previous,{...ctx,account:'different-account'}),/BUSINESS_PREVIOUS_BINDING_MISMATCH/);
 const wrongOrigin=structuredClone(previous);
 wrongOrigin.result.foundation_runner.input.business.scope.upstream[third].run=randomUUID();
 await assert.rejects(callPrior('claim_videos',wrongOrigin));
 await assert.rejects(callPrior('claim_videos',{...previous,payload:{...previous.payload,tenant_id:randomUUID()}}));
 assert.equal((await callPrior('inspect_videos'))[0].source_run,source);
 assert.equal((await callPrior('claim_videos')).owned,true);
 const recovered=(await pool.query('SELECT harvest_batch,process_status FROM zenithjoy.leadgen_videos WHERE video_id=$1',[third])).rows[0];
 assert.deepEqual(recovered,{harvest_batch:run_id,process_status:'处理中:'+run_id});
 console.log('通过：原业务事务读取、认领重放、采集一条并去重、独立回读、释放后复验');
} finally {await pool.end();}
