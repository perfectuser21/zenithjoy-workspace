import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {randomUUID,createHash} from 'node:crypto';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createRequire} from 'node:module';

const require=createRequire(import.meta.url);
export async function isolatedScoring(t) {
  const {Pool}=require('pg'), dir=mkdtempSync(join(tmpdir(),'native-score-'));
  const bin=execFileSync('pg_config',['--bindir'],{encoding:'utf8'}).trim();
  const run=(name,args)=>execFileSync(join(bin,name),args,{stdio:'pipe',timeout:30000});
  const data=join(dir,'pg'), port=55494;
  let started=false, pool;
  t.after(async()=>{
    await pool?.end();
    if(started) run('pg_ctl',['-D',data,'-m','immediate','-w','stop']);
    rmSync(dir,{recursive:true,force:true});
  });
  run('initdb',['-D',data,'--no-locale','-E','UTF8','-A','trust','-U','fixture']);
  run('pg_ctl',['-D',data,'-o',"-h '' -k "+dir+' -p '+port,'-l',join(dir,'server.log'),'-w','start']);
  started=true;
  run('createdb',['-h',dir,'-p',String(port),'-U','fixture','zenithjoy']);
  pool=new Pool({host:dir,port,user:'fixture',database:'zenithjoy'});
  const migration=file=>readFileSync(new URL('../../../../apps/api/db/migrations/'+file,import.meta.url),'utf8');
  await pool.query('CREATE SCHEMA zenithjoy');
  const schema=migration('20260922_220000_leadgen_ssot_tables.sql');
  for (const table of ['leadgen_videos','leadgen_comments','leadgen_leads']) {
    await pool.query(schema.match(new RegExp('CREATE TABLE IF NOT EXISTS zenithjoy\\.'+table+' \\([\\s\\S]+?\\n\\);'))[0]);
  }
  await pool.query(migration('20261014_130000_leadgen_outreach_bridge.sql'));
  await pool.query(`ALTER TABLE zenithjoy.leadgen_videos ADD judgment_config jsonb;
    ALTER TABLE zenithjoy.leadgen_comments ADD judgment_config jsonb;
    CREATE TABLE zenithjoy.tenant_company_profiles(company_id uuid PRIMARY KEY,tenant_id uuid,config_version int,config_status text,runtime_config jsonb);
    CREATE TABLE zenithjoy.company_config_versions(company_id uuid,tenant_id uuid,version int,snapshot jsonb);
    CREATE TABLE zenithjoy.company_config_runs(company_id uuid,tenant_id uuid,version int,run_id text,snapshot jsonb,task_inputs jsonb,source_run text,PRIMARY KEY(company_id,run_id));`);
  const id=randomUUID(), source='source102', companyId=randomUUID(),tenant=randomUUID(), runId=randomUUID();
  const profile='xiaolongxia',serial='4311010223',vid='7617837149999841201',url='https://www.douyin.com/video/'+vid;
  const sender={company_id:companyId,tenant_id:tenant,version:1,line_key:'yuesheng',run_id:source,source_run:null,profile,device_serial:serial,
    douyin_id:'fixture-sender',verification_status:'verified',enabled:true};
  const policy='fixture-policy', snapshot={company_id:companyId,tenant_id:tenant,version:1,config_status:'enabled',company_key:'yuesheng',policy_id:policy,
    wiki:{products:[{id:'product'}],audiences:[{id:'audience'}]},runtime_config:{policy_id:policy,routing:{line_key:'yuesheng',profiles:[profile]},
      platform_accounts:[{...sender,platform:'douyin'}],comment_scoring:{criteria:{A:'主动报名',B:'咨询',C:'互动','不相关':'跑题'},confidence_threshold:.6,
        audiences:[{id:'audience',fields:{'意向信号':'报名','排除信号':'同行'}}]}}};
  await pool.query("INSERT INTO zenithjoy.tenant_company_profiles VALUES($1,$2,1,'enabled',$3)",[companyId,tenant,snapshot.runtime_config]);
  await pool.query('INSERT INTO zenithjoy.company_config_versions VALUES($1,$2,1,$3)',[companyId,tenant,snapshot]);
  await pool.query('INSERT INTO zenithjoy.company_config_runs VALUES($1,$2,1,$3,$4,$5,null)',[companyId,tenant,source,snapshot,{device_binding:{profile,device_serial:serial}}]);
  await pool.query(`INSERT INTO zenithjoy.leadgen_videos(line_key,video_id,video_url,title,harvest_batch,process_status,judgment_status,transcript,judgment_config)
    VALUES('yuesheng',$1,$2,'人工智能报名',$3,'评论已采','matched','今天是人工智能报名课程。',$4)`,[vid,url,source,{...sender,policy_id:policy}]);
  const nickname='测试评论人',target='fixture-account-102',body='在哪里报名',prefix=source+'-v'+vid+'-collection',sha=x=>createHash('sha256').update(x).digest('hex');
  const xml=name=>readFileSync(new URL('./honor-e1b-recipient/'+name+'.xml',import.meta.url),'utf8');
  const raw={profile:xml('profile'),returned:xml('returned').replaceAll('测试完整评论 首评',body)};
  const evidence={version:1,status:'verified',scope:{line_key:'yuesheng',run:source,source_run:null,video_id:vid,video_url:url,profile,douyin_id:target,nickname,
    comment_body_sha256:sha(body),comment_encoding:'canonical',profile_eid:prefix+'-person1-t1',video_identity_eid:prefix+'-after-card1'},raw,
    sha256:{profile:sha(raw.profile),returned:sha(raw.returned)},company_binding:sender,
    video_identity:{verified:true,content_type:'video',expected_video_id:vid,observed_video_id:vid,evidence_id:prefix+'-after-card1'}};
  await pool.query(`INSERT INTO zenithjoy.leadgen_comments(id,line_key,dedup_key,harvest_batch,source_video,source_video_url,comment_body,nickname,douyin_id,profile_url,recipient_evidence)
    VALUES($1,'yuesheng','one',$2,'人工智能报名',$3,$4,$5,$6,$7,$8)`,[id,source,url,body,nickname,target,'https://www.douyin.com/user/'+target,evidence]);
  return {dir,pool,id,context:{company_id:companyId,tenant_id:tenant,line:'yuesheng',verification:{policy_version:1,policy_id:policy}},
    principal:{task_id:randomUUID(),run_id:runId,tenant_id:tenant,machine_id:'isolated-host'},
    frozen:{deadline:Date.now()+100000,business:{scope:{input_mode:'committed_partial_ids',comment_ids:[id],sources:{[id]:source}}}}};
}
