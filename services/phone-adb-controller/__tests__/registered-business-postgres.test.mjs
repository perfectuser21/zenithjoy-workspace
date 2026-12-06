// 整个集群使用新建临时目录和私有 Unix socket，无需生产凭据。
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync,execFileSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,rmSync,realpathSync} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID,createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {createVideoRows} from '../registered-activity/video-row-tools.mjs';

const pgConfig=spawnSync('pg_config',['--bindir'],{encoding:'utf8'});
const executable=cmd=>pgConfig.status===0?path.join(pgConfig.stdout.trim(),cmd):cmd;
const runnable=['initdb','pg_ctl','createdb'].every(cmd=>spawnSync(executable(cmd),['--version'],{stdio:'ignore'}).status===0)
  && process.getuid?.()!==0;
const require=createRequire(import.meta.url);
let pg;try{pg=require('pg');}catch{}
test('两个数据库会话争抢一台设备采集的视频，只有所属 run 能释放', {skip:!(runnable && pg) && process.env.CI!=='true'}, async()=>{
  assert.ok(runnable && pg,'并发回归需要 PostgreSQL 服务端工具、pg 驱动和非 root 用户');
  const dir=mkdtempSync(path.join(tmpdir(),'activity-pg-'));
  // macOS Unix socket 路径长度有限。
  const host=path.join('/tmp','activity-pg-'+randomUUID());mkdirSync(host,{mode:0o700});
  const cfg={host,port:55492,database:'zenithjoy',user:'fixture',max:2};
  const data=path.join(dir,'data');
  const command=(bin,args)=>execFileSync(executable(bin),args,{stdio:'pipe',timeout:30000});
  let pool,started=false;
  try{
    command('initdb',['-D',data,'--no-locale','-A','trust','-U','fixture']);
    command('pg_ctl',['-D',data,'-o',"-h '' -k "+host+' -p 55492','-l',path.join(dir,'server.log'),'-w','start']);started=true;
    command('createdb',['-h',host,'-p','55492','-U','fixture','zenithjoy']);
    pool=new pg.Pool(cfg);
    const company=randomUUID(),tenant=randomUUID(),origin=randomUUID(),video='701234567890123456';
    await pool.query(`CREATE SCHEMA zenithjoy;
      CREATE TABLE zenithjoy.tenant_company_profiles(company_id uuid, tenant_id uuid, config_version int, config_status text, runtime_config jsonb);
      CREATE TABLE zenithjoy.leadgen_videos(line_key text, video_id text, discovery_metrics jsonb, judgment_status text, process_status text,
        harvest_batch text, video_url text, updated_at timestamptz,comment_count int)`);
    await pool.query("INSERT INTO zenithjoy.tenant_company_profiles VALUES ($1,$2,1,'enabled',$3)",[company,tenant,{routing:{line_key:'yuesheng'},policy_id:'policy'}]);
    await pool.query("INSERT INTO zenithjoy.leadgen_videos VALUES ('yuesheng',$1,$2,'pending','待判定',$3,$4,now(),5)",
      [video,{run:origin,run_id:origin,company_binding:{company_id:company,tenant_id:tenant}},origin,'https://www.douyin.com/video/'+video]);
    const scope={resource:{context:{company_id:company,tenant_id:tenant,line:'yuesheng',verification:{policy_version:1,policy_id:'policy'}},
      producers:{job:{run_id:origin,run_tag:origin}}},business:{producer_key:'job',scope:{video_ids:[video],upstream:{[video]:{run:origin}}}},
      deadline_ms:Date.now()+60000,cleanup_deadline_ms:Date.now()+90000};
    const invoke=createVideoRows({loadPool:async()=>new pg.Pool(cfg)});
    const call=(run,kind)=>invoke({binding:{...scope,task_id:run,run_id:run},identity:{task_id:run,run_id:run},kind,args:[]});
    const runs=[randomUUID(),randomUUID()];
    const outcomes=await Promise.allSettled(runs.map(run=>call(run,'video_claim')));
    const [success]=outcomes.filter(x=>x.status==='fulfilled');
    assert.equal(outcomes.filter(x=>x.status==='fulfilled').length,1);
    assert.equal(success.value.rows[0].comment_count,5);
    const owner=runs[outcomes.indexOf(success)],other=runs.find(id=>id!==owner);
    assert.deepEqual((await call(other,'video_release')).rows,[]);
    const actual=async()=>(await pool.query('SELECT process_status FROM zenithjoy.leadgen_videos WHERE video_id=$1',[video])).rows[0].process_status;
    assert.equal(await actual(),'处理中:'+owner);
    assert.equal((await call(owner,'video_release')).rows.length,1);
    assert.equal(await actual(),'待判定');
    // 用新的 Task UUID 动态接单：不注册此次上游。验收后篡改业务行也不能领取。
    const sourceTask=randomUUID(),metricsHash='b'.repeat(64),evidenceHash='e'.repeat(64);
    const metrics={run:origin,run_id:origin,digest:metricsHash,evidence:{sha256:evidenceHash},
      company_binding:{company_id:company,tenant_id:tenant,line_key:'yuesheng',run_id:origin,version:1}};
    const delivered={video_id:video,video_url:'https://www.douyin.com/video/'+video,line_key:'yuesheng',discovery_metrics:metrics};
    const accepted={task_id:sourceTask,run_id:origin,status:'completed',cleanup_status:'completed',business_pass:true,
      receipts:[{scope:'activity',activity_key:'collect_videos',outputs:{Video:[delivered]},activities:[{key:'collect_videos',
        validator_verdict:{verdict:'pass'},attempts:[{status:'completed',execution_stopped:true}]}]}]};
    const canonical=JSON.stringify(accepted,(_k,v)=>v && Object.getPrototypeOf(v)===Object.prototype
      ?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
    const sha=createHash('sha256').update(canonical).digest('hex');
    const sourceDoc={id:sourceTask,status:'completed',task_type:'workflow_dispatch',payload:{commander_protocol:'commander-foundation-v1'},
      result:{foundation_runner:{task_id:sourceTask,run_id:origin,run:{task_id:sourceTask,run_id:origin,definition_sha256:metricsHash,
        contract:{workflow:'douyin_video_discovery'},input:{run_tag:origin}}},foundation_result:accepted,
        foundation_reconciliation:{status:'completed',run_id:origin,definition_sha256:metricsHash,dbos_status:'SUCCESS',
          dbos_workflow_id:'commander-foundation:'+origin,verified_at:new Date().toISOString(),result_sha256:sha}}};
    await pool.query('UPDATE zenithjoy.leadgen_videos SET discovery_metrics=$1 WHERE video_id=$2',[metrics,video]);
    const next=randomUUID(),binding={...scope,workflow:'douyin_video_processing',task_id:randomUUID(),run_id:next,
      business:{...scope.business,producer_key:sourceTask},run_directory:realpathSync(mkdtempSync(path.join(dir,'current-')))};
    let reads=0;
    const dynamic=createVideoRows({loadPool:async()=>new pg.Pool(cfg),readProducerTask:async id=>{
      assert.equal(id,sourceTask);reads++;return sourceDoc;
    }});
    const operation=kind=>dynamic({binding,identity:binding,kind,args:[]});
    assert.equal((await operation('video_read')).rows.length,1);
    await pool.query("UPDATE zenithjoy.leadgen_videos SET discovery_metrics=jsonb_set(discovery_metrics,'{evidence,sha256}',to_jsonb($1::text)) WHERE video_id=$2",['0'.repeat(64),video]);
    await assert.rejects(operation('video_claim'),/VIDEO_UNAVAILABLE/);assert.equal(await actual(),'待判定');
    await pool.query('UPDATE zenithjoy.leadgen_videos SET discovery_metrics=$1 WHERE video_id=$2',[metrics,video]);
    assert.equal((await operation('video_claim')).rows.length,1);assert.equal(await actual(),'处理中:'+next);
    assert.equal((await operation('video_release')).rows.length,1);assert.equal(await actual(),'待判定');
    assert.equal(reads,1);
  }finally{
    await pool?.end();
    if(started)command('pg_ctl',['-D',data,'-m','immediate','-w','stop']);
    rmSync(dir,{recursive:true,force:true});rmSync(host,{recursive:true,force:true});
  }
});
