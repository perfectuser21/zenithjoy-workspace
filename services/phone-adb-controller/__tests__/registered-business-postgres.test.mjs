// 整个集群使用新建临时目录和私有 Unix socket，无需生产凭据。
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync,execFileSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,rmSync} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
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
  }finally{
    await pool?.end();
    if(started)command('pg_ctl',['-D',data,'-m','immediate','-w','stop']);
    rmSync(dir,{recursive:true,force:true});rmSync(host,{recursive:true,force:true});
  }
});
