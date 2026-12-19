import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign,createHash} from 'node:crypto';
import native from '../queued-recipient-evidence.js';
import config from '../company-config-lib.js';
import {canonical} from '../visual-recipient-proof.js';
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+cNNkAAAAASUVORK5CYII=','base64');
const sha=v=>createHash('sha256').update(v).digest('hex');
test('102视觉证据经103独立验签；同名错UID、改原图摘要、替换run公钥或主页地址不能通过',async()=>{
 const {publicKey,privateKey}=generateKeyPairSync('ed25519'),pk=publicKey.export({type:'spki',format:'der'}).toString('base64');
 const b={company_id:'c',tenant_id:'t',version:1,line_key:'yuesheng',run_id:'r',source_run:null,profile:'p',device_serial:'s',douyin_id:'self',enabled:true,verification_status:'verified'};
 const company=await config.readCollectionAccountBinding({query:async()=>({rows:[{company_id:b.company_id,tenant_id:b.tenant_id,run_id:'r',source_run:null,version:1,snapshot:{company_id:b.company_id,tenant_id:b.tenant_id,version:1,config_status:'enabled',runtime_config:{routing:{line_key:'yuesheng',profiles:['p']},platform_accounts:[{...b,platform:'douyin'}]}},task_inputs:{device_binding:{profile:'p',device_serial:'s'},visual_recipient_public_key:pk}}]})},{lineKey:'yuesheng',run:'r',sourceRun:null});
 const body='本次原文',scope={line_key:'yuesheng',run:'r',nickname:'同名',douyin_id:'12345',comment_body_sha256:sha(body),video_id:'7617105883093603314',video_url:'https://www.douyin.com/video/7617105883093603314',profile:'p',source_run:null};
 const images=Object.fromEntries(['panel','profile','reopened','returned'].map(k=>[k,png.toString('base64')]));
 const observations=Object.fromEntries(['panel','profile','reopened','returned','card','video'].map(k=>[k,{image_sha256:images[k]?sha(Buffer.from(images[k],'base64')):sha(k),receipt_sha256:sha('receipt'+k)}]));
 const material={version:2,status:'verified',scope,company_binding:company,observations,images,sha256:{profile:observations.profile.image_sha256,returned:observations.returned.image_sha256},profile_url:'https://v.douyin.com/test/',profile_ip:null,region:null,comment_time:null,receipt_id:sha('id'),task_id:'task',activity_key:'collection',evidence_actions:{}};
 const e={...material,signature:sign(null,Buffer.from(canonical(material)),privateKey).toString('base64')};
 const checked=(ev=e,b=company,s={...scope,comment_body:body,profile_url:e.profile_url})=>native.validateEvidence(ev,s,{companyBinding:b});
 assert.equal(checked().native_profile_verified,true);
 for(const ev of [{...e,profile_url:'https://v.douyin.com/other/'},{...e,scope:{...e.scope,douyin_id:'other'}},{...e,observations:{...observations,returned:observations.profile}},{...e,images:{...images,profile:Buffer.from('替换').toString('base64')}}])assert.throws(()=>checked(ev));
 assert.throws(()=>checked(e,{...company,visual_public_key:pk.slice(0,-3)}));
 assert.throws(()=>checked(e,company,{...scope,comment_body:body,profile_url:'https://v.douyin.com/other/'}));
});

import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {createVideoEvidence} from '../registered-activity/video-evidence-tools.mjs';
import partial from '../leadgen-committed-partial.js';
test('真实隔离PG：纯视觉提交、同一动作重试、独立103新run验收；原图变化与跨公司不得接手',
 {skip:process.env.ZJ_METRICS_PG_REQUIRED!=='1'},async()=>{
 const {Pool}=await import('pg'),pool=new Pool(),client=await pool.connect(),schema='visual102_'+randomUUID().replaceAll('-','');
 const db={query:(q,p)=>client.query(q.replaceAll('zenithjoy.',schema+'.'),p),release:()=>{}};
 let created=false;
 try{
  assert.match((await client.query('SELECT current_database() AS db')).rows[0].db,/(?:^|_)scratch$/);
  await client.query('CREATE SCHEMA '+schema);created=true;
  const ddl=readFileSync(new URL('../../../apps/api/db/migrations/20260922_220000_leadgen_ssot_tables.sql',import.meta.url),'utf8');
  for(const name of ['leadgen_videos','leadgen_comments'])await db.query(ddl.match(new RegExp('CREATE TABLE IF NOT EXISTS zenithjoy\\.'+name+' \\([\\s\\S]+?\\n\\);'))[0]);
  await db.query('ALTER TABLE zenithjoy.leadgen_videos ADD COLUMN judgment_config jsonb,ADD COLUMN discovery_metrics jsonb');
  await db.query('ALTER TABLE zenithjoy.leadgen_comments ADD COLUMN judgment_config jsonb,ADD COLUMN recipient_evidence jsonb');
  await db.query('CREATE TABLE zenithjoy.company_config_runs(company_id uuid,tenant_id uuid,version int,run_id text,source_run text,snapshot jsonb,task_inputs jsonb)');
  const keys=generateKeyPairSync('ed25519'),publicKey=keys.publicKey.export({format:'der',type:'spki'}).toString('base64');
  const company_id=randomUUID(),tenant_id=randomUUID(),run=randomUUID(),next=randomUUID(),origin=randomUUID(),id='7617105883093603314',task=randomUUID(),line='yuesheng',profile='p',serial='S';
  const account={company_id,tenant_id,platform:'douyin',douyin_id:'self',profile,device_serial:serial,enabled:true,verification_status:'verified'};
  const snap={company_id,tenant_id,version:1,policy_id:'original',config_status:'enabled',
    runtime_config:{platform_accounts:[account],comment_scoring:{test:'policy'},routing:{line_key:line,profiles:[profile]}}};
  const device={device_binding:{profile,device_serial:serial},visual_recipient_public_key:publicKey};
  for(const r of [run,next])await db.query('INSERT INTO zenithjoy.company_config_runs VALUES($1,$2,1,$3,null,$4,$5)',[company_id,tenant_id,r,snap,device]);
  const url='https://www.douyin.com/video/'+id,card='https://v.douyin.com/verified/';
  await db.query('INSERT INTO zenithjoy.leadgen_videos(line_key,video_id,video_url,title,harvest_batch,process_status,judgment_status,judgment_config,discovery_metrics) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',
   [line,id,url,'真实来源作品',run,'处理中:'+run,'matched',{company_id,tenant_id,version:1,run_id:run,policy_id:'original'},
   {run:origin,run_id:origin,company_binding:{company_id,tenant_id,version:1,line_key:line}}]);
  const context={company_id,tenant_id,profile,serial,line,account:'self',verification:{policy_id:'original',policy_version:1}};
  const binding={task_id:task,run_id:run,deadline_ms:Date.now()+60000,resource:{context,producers:{first:{run_id:origin,run_tag:origin}}},
    business:{producer_key:'first',observation_mode:'vision_only',scope:{video_ids:[id],upstream:{[id]:{run:origin}}},comment_limit:1}};
  const who={run_id:run,task_id:task,profile,serial,activity_key:'collection'};
  const history=[],reports={},files={},bounds='[10,10][40,40]',body='可见原文',nickname='真实昵称',uid='001998',now=new Date().toISOString();
  function event(kind,action_name,args=[],fields){
   for(const stage of ['started','completed'])history.push({...who,sequence:history.length+1,stage,kind,action_name,args,recorded_at:now});
   if(!fields)return;

   files[action_name]={...who,action_name,bytes:png,format:'png',sha256:sha(png)};
   reports[action_name]={...who,action_name:'obs_'+action_name,image_action:action_name,image_sha256:sha(png),raw_object_fields:fields,
    verifier:{role:'checker',thread_id:randomUUID(),receipt_sha256:sha('read-'+action_name)}};
  }
  const shot=(n,fields)=>event('phone_screenshot',n,[],fields),tap=n=>event('phone_tap',n,['20','20']);
  const row={nickname,body,comment_author:'commenter',comment_row_bounds:bounds,comment_avatar_bounds:bounds},person={profile_nickname:nickname,douyin_id:uid,personal_profile:'personal'};
  shot('empty',{search_value:'EMPTY_FIELD'});event('phone_paste','base_paste');shot('before',{search_value:'旧剪贴板'});event('phone_open_url','open',[url]);shot('detail0',{comments_bounds:bounds});tap('show');shot('panel',row);tap('avatar');shot('person',{...person,profile_more_bounds:bounds});
  tap('more');shot('menu',{...person,profile_share_bounds:bounds});tap('share');shot('sheet',{copy_bounds:bounds});tap('copy');shot('blank',{search_value:'EMPTY_FIELD'});
  event('phone_paste','paste');shot('filled',{search_value:card});event('phone_open_pasted_profile','reopen',['filled','obs_filled']);shot('same_person',person);event('phone_back','to_row');shot('returned',row);
  event('phone_back','to_video');shot('video',{share_bounds:bounds});tap('share_video');shot('sheet2',{copy_bounds:bounds});tap('copy_video');shot('blank2',{search_value:'EMPTY_FIELD'});
  event('phone_paste','paste2');shot('filled2',{search_value:url});
  const observations=Object.fromEntries(Object.keys(reports).map(k=>[k,'obs_'+k]));
  const args={kind:'comment_commit',input:{nickname,body,panel_action:'panel',profile_action:'person',reopen_action:'reopen',reopened_profile_action:'same_person',returned_action:'returned',observations,
    profile_link:{before:'before',detail:'menu',share:'share',panel:'sheet',copy:'copy',field:'blank',paste:'paste',result:'filled',observations},
    video_link:{before:'filled',detail:'video',share:'share_video',panel:'sheet2',copy:'copy_video',field:'blank2',paste:'paste2',result:'filled2',observations}},
    identity:{run_id:run,task_id:task},binding,activityKey:'collection',pool:{connect:async()=>db}};
  const invoke=createVideoEvidence({readArtifact:async({actionName,format})=>{assert.equal(format,'png');return files[actionName];},
     readHistory:()=>history,readVisual:({actionName})=>reports[actionName.replace(/^obs_/,'')],readRecipientKey:()=>({publicKey,key:keys.privateKey})});
  const result=await invoke(args);
  assert.equal(result.verified,true);assert.equal((await invoke(args)).comment_id,result.comment_id);
  const admitted=()=>partial.admittedRows(db,{lineKey:line,run:next,ids:[result.comment_id]});
  assert.equal((await admitted())[0].recipient_evidence.version,2);
  await db.query('UPDATE zenithjoy.leadgen_comments SET profile_ip=$1 WHERE id=$2',['篡改的属地',result.comment_id]);
  await assert.rejects(admitted(),/VISUAL_METADATA_CHANGED/);
  await db.query('UPDATE zenithjoy.leadgen_comments SET profile_ip=null WHERE id=$1',[result.comment_id]);
  const old=reports.returned.raw_object_fields;reports.returned.raw_object_fields={...old,nickname:'另一人'};
  await assert.rejects(invoke(args),/VISUAL_COMMENT_ROW/);reports.returned.raw_object_fields=old;
  await db.query("UPDATE zenithjoy.company_config_runs SET task_inputs=task_inputs-'visual_recipient_public_key' WHERE run_id=$1",[run]);
  await assert.rejects(admitted(),/VISUAL_RECIPIENT_PROOF_INVALID/);
  await db.query('UPDATE zenithjoy.company_config_runs SET task_inputs=$1 WHERE run_id=$2',[device,run]);
  await db.query('UPDATE zenithjoy.company_config_runs SET snapshot=$1,company_id=$2 WHERE run_id=$3',
    [{...snap,company_id:'00000000-0000-4000-8000-000000000001'},'00000000-0000-4000-8000-000000000001',next]);
  await assert.rejects(admitted(),/POLICY_MISMATCH/);
 }finally{try{if(created)await client.query('DROP SCHEMA '+schema+' CASCADE');}finally{client.release();await pool.end();}}
});
