import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {verifyCopiedLink} from '../registered-activity/douyin-observation.mjs';
import {invokeVideoEvidence} from '../registered-activity/video-evidence-tools.mjs';

const packageName='com.ss.android.ugc.aweme', canonical='https://www.douyin.com/video/701234567890123456';
const node=(attrs)=>'<node package="'+packageName+'" '+attrs+'/>';
const tree=(body)=>'<hierarchy>'+body+'</hierarchy>';
const edit=text=>tree(node('class="android.widget.EditText" enabled="true" password="false" focused="true" resource-id="'+packageName+':id/et_search_kw" text="'+text+'"'));
const panel=tree(node('text="分享给"')+node('text="分享链接" clickable="true" enabled="true" bounds="[10,40][30,60]"'));
const detail=tree(node('content-desc="分享1，按钮" clickable="true" enabled="true" bounds="[10,20][30,40]"')+node('content-desc="评论2，按钮" clickable="true" enabled="true" bounds="[5,5][9,9]"'));
const steps=[
 ['seed','phone_tree',[]],['oldpaste','phone_paste',[]],['old','phone_tree',[]],['detail','phone_tree',[]],['share','phone_tap',['20','30']],['panel','phone_tree',[]],['copy','phone_tap',['20','50']],
 ['field','phone_tree',[]],['paste','phone_paste',[]],['result','phone_tree',[]]
];
const link={before:'old',detail:'detail',share:'share',panel:'panel',copy:'copy',field:'field',paste:'paste',result:'result'};
function fixture({before='old clipboard',after=canonical,copy=['20','50'],insert=false,scratch=''}={}) {
 const binding={task_id:'task',run_id:'run',resource:{context:{profile:'phone',serial:'S'}}},activityKey='collect_videos';
 const frames={seed:edit(''),old:edit(before),detail,panel,field:edit(scratch),result:edit(after)};
 const rows=steps.map(([action_name,kind,args])=>({action_name,kind,args:action_name==='copy'?copy:args}));
 if(insert)rows.splice(9,0,{action_name:'forge',kind:'phone_text',args:['bad']});
 const history=rows.flatMap((r,i)=>['started','completed'].map((stage,k)=>({...r,sequence:i*2+k+1,stage,recorded_at:new Date().toISOString(),
 task_id:'task',run_id:'run',profile:'phone',serial:'S',activity_key:activityKey})));
 const read=async({actionName})=>{
   const bytes=Buffer.from(frames[actionName]);
   return {bytes,format:'xml',sha256:createHash('sha256').update(bytes).digest('hex'),task_id:'task',
     run_id:'run',activity_key:activityKey,action_name:actionName,profile:'phone',serial:'S'};
 };
 return {binding,activityKey,link,history,readArtifact:read};
}
test('核对本次点击原生分享、复制命中与两次粘贴的真实变化，才从页面读取视频链接',async()=>{
 assert.equal((await verifyCopiedLink(fixture())).url,canonical);
 assert.equal((await verifyCopiedLink(fixture({scratch:'ai办公软件'}))).url,canonical);
 for(const bad of [{scratch:canonical},{before:canonical},{copy:['999','998']},{insert:true},{after:canonical+' '+canonical}]){
   await assert.rejects(verifyCopiedLink(fixture(bad)));
 }
});
test('Agent 自填视频和转录正文都不能写业务表',async()=>{
 for(const kind of ['video_commit','comment_commit','qualification_commit']){
  await assert.rejects(invokeVideoEvidence({kind,input:{video_id:'701234567890123456',transcript:'invented'},binding:{},activityKey:'bad'}));
 }
});

import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {createVideoEvidence} from '../registered-activity/video-evidence-tools.mjs';
import {writeQualification} from '../registered-activity/video-qualification-data.mjs';
import {visualMetrics} from '../registered-activity/visual-video-evidence.mjs';

test('截图计数仅对同一图像、视频、标题与租户运行生效，未知评论不能算零',()=>{
 const binding={run_id:'r'},c={line:'yuesheng',profile:'p',source_commit:'a'.repeat(40)},input={title:'示例'};
 const seen={id:'7617105883093603314',video_url:canonical,observed_at:new Date().toISOString(),evidence_id:'source',
   detail:{raw_object_fields:{title:'示例',likes_raw:'1.2万',comment_count_raw:null},image_sha256:'b'.repeat(64)},copy_evidence:[{}]};
 const guard=visualMetrics({binding,c,input},seen);
 assert.equal(guard.observation.likes.value,12000);assert.equal(guard.observation.comment_total.value,null);
 assert.equal(guard.validate(guard.observation,{run:'r'}).digest,guard.observation.digest);
 assert.throws(()=>guard.validate(guard.observation,{video_url:'unrelated'}));
 assert.throws(()=>guard.validate({...guard.observation,likes:{value:1}},{run:'r'}));
});
test('动作未知及中途替换剪贴板时不接受链接',async()=>{
 const ctx=fixture();ctx.history.splice(4,0,{...ctx.history[0],action_name:'failed',sequence:3});
 await assert.rejects(verifyCopiedLink(ctx),/HISTORY_INCOMPLETE/);
});

test('真实隔离PG：从101动作原件保存、按冻结公司和run读回；102引文错误不写，正确写入保留录音来源', {skip:process.env.ZJ_METRICS_PG_REQUIRED!=='1'},async()=>{
 const {Pool}=await import('pg');
 const pool=new Pool(),client=await pool.connect(),schema='revidence_'+randomUUID().replaceAll('-','');
 let created=false;
 try{
   assert.match((await client.query('select current_database() AS db')).rows[0].db,/(?:^|_)scratch$/);
   await client.query('CREATE SCHEMA '+schema);created=true;
   const scoped={query:(q,p)=>client.query(q.replaceAll('zenithjoy.',schema+'.'),p),release:()=>{}};
   const ddl=readFileSync(new URL('../../../apps/api/db/migrations/20260922_220000_leadgen_ssot_tables.sql',import.meta.url),'utf8')
    .match(/CREATE TABLE IF NOT EXISTS zenithjoy\.leadgen_videos \([\s\S]+?\n\);/)[0];
   await scoped.query(ddl);
   await scoped.query('ALTER TABLE zenithjoy.leadgen_videos ADD COLUMN discovery_metrics jsonb, ADD COLUMN judgment_config jsonb');
   await scoped.query('CREATE TABLE zenithjoy.company_config_runs(company_id uuid,tenant_id uuid,version int,run_id text,source_run text,snapshot jsonb,task_inputs jsonb)');
   const run=randomUUID(),task=randomUUID(),company_id=randomUUID(),tenant_id=randomUUID();
   const snap={company_id,tenant_id,version:1,policy_id:'original',config_status:'enabled',runtime_config:{routing:{line_key:'jinuo',profiles:['phone']},platform_accounts:[{company_id,tenant_id,platform:'douyin',enabled:true,verification_status:'verified',profile:'phone',device_serial:'S',douyin_id:'current'}],video_judgment:{text:'目标政策'}},
     wiki:{products:[{id:1}],audiences:[{id:1}]}};
   await scoped.query('INSERT INTO zenithjoy.company_config_runs VALUES($1,$2,1,$3,null,$4,$5)',[company_id,tenant_id,run,JSON.stringify(snap),JSON.stringify({device_binding:{profile:'phone',device_serial:'S'}})]);
   const f=fixture(),binding={task_id:task,run_id:run,deadline_ms:Date.now()+60000,business:{keyword:'关键词',max_candidates:1},
     resource:{context:{company_id,tenant_id,line:'jinuo',profile:'phone',serial:'S',account:'current',source_commit:'a'.repeat(40),verification:{policy_version:1,policy_id:'original'}}}};
   const rows=f.history.map(r=>({...r,task_id:task,run_id:run}));
   const read=async req=>{
    const v=await f.readArtifact(req);
    const bytes=req.actionName==='detail'?Buffer.from(v.bytes.toString().replace('</hierarchy>',node('text="标题"')+'</hierarchy>')):v.bytes;
    return {...v,task_id:task,run_id:run,bytes,sha256:createHash('sha256').update(bytes).digest('hex')};
   };
   const execute=createVideoEvidence({readArtifact:read,readHistory:()=>rows});
   const args={kind:'video_commit',binding,activityKey:f.activityKey,identity:{task_id:task,run_id:run},pool:{connect:async()=>scoped},
     input:{keyword:'关键词',title:'标题',link}};
   const saved=await execute(args);
   assert.equal(saved.readback.metrics_verified,true);assert.equal(saved.written_state.discovery_metrics.comment_total.value,2);
   assert.equal(saved.written_state.discovery_metrics.company_binding.company_id,company_id);
   assert.equal((await execute(args)).metrics_digest,saved.metrics_digest);
   await assert.rejects(execute({...args,input:{...args.input,keyword:'未授权'}}));
   const id=canonical.split('/').at(-1),run2=randomUUID();
   await scoped.query('INSERT INTO zenithjoy.company_config_runs VALUES($1,$2,1,$3,null,$4,null)',[company_id,tenant_id,run2,JSON.stringify(snap)]);
   await scoped.query('UPDATE zenithjoy.leadgen_videos SET harvest_batch=$1,process_status=$2 WHERE video_id=$3',[run2,'处理中:'+run2,id]);
   const q={pool:scoped,scope:{line:'jinuo',source_run:run,company:{company_id,tenant_id,version:1,policy_id:'original'}},
    request:{run:run2,video_id:id},prior:{judgment_config:null,judgment_status:'pending'},transcript:'原声文字',proof:{audio_sha256:'b'.repeat(64),duration_seconds:5,proof_sha256:'c'.repeat(64)},
    proposal:{quote:'原声文字',policy_quote:'目标政策',verdict:'matched',reason:'命中'}};
   await assert.rejects(writeQualification({...q,proposal:{...q.proposal,quote:'臆造文字'}}),/QUALIFICATION_QUOTE/);
   assert.equal((await writeQualification(q)).verified,true);
   const actual=(await scoped.query('SELECT transcript,judgment_config FROM zenithjoy.leadgen_videos WHERE video_id=$1',[id])).rows[0];
   assert.equal(actual.transcript,q.transcript);assert.equal(actual.judgment_config.registered_proof.proof_sha256,q.proof.proof_sha256);
   await exerciseCommentCommit({scoped,binding,run2,id,snap,origin:run});
 }finally{try{if(created)await client.query('DROP SCHEMA '+schema+' CASCADE');}finally{client.release();await pool.end();}}
});
import {qualificationSourceDuration,validatePlaybackCycle} from '../registered-activity/video-coverage.mjs';
const historicalCoverage=JSON.parse(readFileSync(new URL('./fixtures/foundation-normalized-input.json',import.meta.url))).normalized_input.business;
test('A–E完整周期要求按PTS排序的原生计时、可见正文和末尾或回放',()=>{
 const frames=['00:00','00:01','00:05','00:09','00:00'].map((playback_elapsed,i)=>({
   label:'ABCDE'[i],pts_seconds:i*3,playback_total:'00:10',playback_elapsed,frame_observation:i===2?'画面出现白板':null}));
 validatePlaybackCycle(frames);
 for(const [i,change] of [[4,{playback_elapsed:'00:08'}],[0,{playback_elapsed:'00:03'}],[3,{playback_total:null}],[4,{pts_seconds:0}]]){
   const bad=structuredClone(frames);Object.assign(bad[i],change);assert.throws(()=>validatePlaybackCycle(bad));
 }
});

test('历史冻结的 102 来源时长与五帧实际总时长须一致',()=>{
 const [videoId]=historicalCoverage.scope.video_ids;
 const seconds=qualificationSourceDuration(historicalCoverage,videoId);
 assert.equal(historicalCoverage.qualification_coverage_seconds,undefined);
 assert.equal(seconds,35);
 assert.equal(qualificationSourceDuration({...historicalCoverage,qualification_coverage_seconds:seconds},videoId),seconds);
 const frames=['00:00','00:01','00:18','00:34','00:00'].map((playback_elapsed,i)=>({
   label:'ABCDE'[i],pts_seconds:i*9,playback_total:'00:35',playback_elapsed,frame_observation:i===2?'原视频显示白板':null}));
 assert.doesNotThrow(()=>validatePlaybackCycle(frames,seconds));
 assert.throws(()=>validatePlaybackCycle(frames,10),/COVERAGE_SOURCE_DURATION/);
});

test('拒绝空范围、非本 VID、虚填时长和冲突的现代覆盖字段',()=>{
 const [videoId]=historicalCoverage.scope.video_ids;
 const alteredCoverage=change=>{
   const business=structuredClone(historicalCoverage);
   Object.assign(business.scope.qualification_input.coverage,change);
   return business;
 };
 for(const bad of [
   {},{scope:{qualification_input:{}}},alteredCoverage({kind:'preview'}),
   ...[null,undefined,0,-1,NaN,Infinity,301,'35'].map(source_duration_display_seconds=>alteredCoverage({source_duration_display_seconds})),
   alteredCoverage({capture_max_seconds:34}),alteredCoverage({max_capture_sessions:2}),
   alteredCoverage({max_asr_calls:2}),alteredCoverage({max_judge_primary_calls:2}),
 ]){
   assert.throws(()=>qualificationSourceDuration(bad,videoId),/COVERAGE_INPUT/);
 }
 assert.throws(()=>qualificationSourceDuration(historicalCoverage,canonical.split('/').at(-1)),/COVERAGE_INPUT/);
 for(const qualification_coverage_seconds of [null,undefined,10,36,'35']){
   assert.throws(()=>qualificationSourceDuration({...historicalCoverage,qualification_coverage_seconds},videoId),/COVERAGE_DURATION_CONFLICT/);
 }
});

test('qualification_commit 用历史业务输入进入原件核验，空或冲突输入在任何原件读写前停止',async()=>{
 const initial=fixture(),activityKey='qualification';
 const identity={task_id:randomUUID(),run_id:randomUUID()};
 const active={...identity,deadline_ms:Date.now()+60000,resource:{
   producers:{approved:{run_tag:'upstream',run_id:randomUUID()}},
   context:{...initial.binding.resource.context,line:'jinuo',company_id:randomUUID(),tenant_id:randomUUID(),
     verification:{policy_version:1,policy_id:'historical'}}}};
 let reads=0;
 const execute=createVideoEvidence({readHistory:()=>initial.history.map(event=>({...event,...identity,activity_key:activityKey})),
   readArtifact:()=>{reads++;throw Error('first-original');}});
 const call=business=>execute({binding:{...active,business},kind:'qualification_commit',activityKey,identity,input:{
   audio_action:'audio',transcript_action:'transcript',video_before:initial.link,video_after:initial.link,
   frame_action:'frame',coverage:[],verdict:'matched',reason:'reason',quote:'quote',policy_quote:'policy'},
   pool:{connect:()=>assert.fail('前置核验失败不得写库')}});
 const empty=structuredClone(historicalCoverage);
 empty.scope.qualification_input={};
 await assert.rejects(call(empty),/COVERAGE_INPUT/);
 await assert.rejects(call({...historicalCoverage,qualification_coverage_seconds:10}),/COVERAGE_DURATION_CONFLICT/);
 assert.equal(reads,0);
 await assert.rejects(call(historicalCoverage),/first-original/);
 const dynamic=structuredClone(historicalCoverage);
 delete dynamic.scope.qualification_input.coverage.source_duration_display_seconds;
 await assert.rejects(call(dynamic),/first-original/);
 assert.equal(reads,2);
});

import {nativeField} from '../registered-activity/douyin-observation.mjs';
import nativeRecipient from '../queued-recipient-evidence.js';
test('SDK34 归档原件：同名片与唯一复制按钮命中；换收件人、点偏或非本条返回均无效',()=>{
 const path=new URL('./fixtures/profile-card-link/',import.meta.url);
 const raw=n=>readFileSync(new URL(n,path),'utf8'),profile=raw('11-profile.xml'),panel=raw('09-read-comments.xml');
 const uid=nativeField(profile,'uid'),menu=raw('13-more.xml'),share=raw('15-share.xml');
 const row=nativeRecipient.parseNativeCommentXml(panel).rows.find(r=>r.nickname===Buffer.from('54O954Gr5L2z5Lq6','base64').toString('utf8')&&r.x);
 assert.ok(row);
 const target={uid,nickname:row.nickname};
 assert.ok(nativeField(menu,'profile_share',{point:['99','733'],identity:target}));
 assert.ok(nativeField(share,'copy',{point:['184','1095']}));
 assert.throws(()=>nativeField(menu,'profile_share',{point:['99','733'],identity:{...target,uid:'different'}}));
 assert.throws(()=>nativeField(share,'copy',{point:['1','1']}));
 assert.ok(nativeRecipient.parseNative(profile,panel,{nickname:row.nickname,douyinId:uid,commentBody:row.body}).returned_comment_verified);
 assert.throws(()=>nativeRecipient.parseNative(profile,panel,{nickname:row.nickname,douyinId:uid,commentBody:row.body+'错'}));
});

async function exerciseCommentCommit({scoped,binding,run2,id,snap,origin}){
 const path=new URL('./fixtures/profile-card-link/',import.meta.url),raw=n=>readFileSync(new URL(n,path),'utf8');
 const selectedPanel=raw('09-read-comments.xml'),selectedProfile=raw('11-profile.xml');
 const nickname=Buffer.from('54O954Gr5L2z5Lq6','base64').toString('utf8');
 const row=nativeRecipient.parseNativeCommentXml(selectedPanel).rows.find(r=>r.nickname===nickname&&r.x);
 const schema=readFileSync(new URL('../../../apps/api/db/migrations/20260922_220000_leadgen_ssot_tables.sql',import.meta.url),'utf8');
 await scoped.query(schema.match(/CREATE TABLE IF NOT EXISTS zenithjoy\.leadgen_comments \([\s\S]+?\n\);/)[0]);
 await scoped.query('ALTER TABLE zenithjoy.leadgen_comments ADD COLUMN recipient_evidence jsonb, ADD COLUMN judgment_config jsonb');
 snap.runtime_config.comment_scoring={criteria:{A:'a'}};
 await scoped.query('UPDATE zenithjoy.company_config_runs SET snapshot=$1,task_inputs=$2 WHERE run_id=$3',
  [snap,{device_binding:{profile:'phone',device_serial:'S'}},run2]);
 const base={...binding,run_id:run2,business:{producer_key:'origin',comment_limit:1,scope:{video_ids:[id],upstream:{[id]:{run:origin}}}},
  resource:{...binding.resource,producers:{origin:{run_tag:origin,run_id:origin}}}};
 const identity={run_id:run2,task_id:binding.task_id},activityKey='collection',observed_at=new Date().toISOString();
 const history=[],objects={};
 function event(action_name,kind,args=[],xml){
  if(xml)objects[action_name]=xml;
  for(const stage of ['started','completed'])history.push({...identity,profile:'phone',serial:'S',activity_key:activityKey,
    action_name,kind,args,stage,sequence:history.length+1,recorded_at:observed_at});
 }
 const xml=(action,x)=>event(action,'phone_tree',[],x),tap=(action,x,y)=>event(action,'phone_tap',[x,y]);
 xml('base_blank',edit(''));event('base_paste','phone_paste');xml('baseline',edit('基线'));
 event('open','phone_open_url',[canonical]);xml('opening',detail);tap('show_comments','7','7');xml('selected',selectedPanel);
 tap('avatar',row.x,row.y);xml('profile',selectedProfile);tap('more','672','75');xml('menu',raw('13-more.xml'));
 tap('share_card','99','733');xml('card_sheet',raw('15-share.xml'));tap('copy_card','184','1095');
 xml('scratch',edit(''));event('paste_card','phone_paste');xml('card_url',edit('https://v.douyin.com/fixtures/'));
 event('reopen','phone_open_pasted_profile',['card_url']);xml('reopened',selectedProfile);
 event('back_comments','phone_back');xml('restored',selectedPanel);event('back_detail','phone_back');xml('current',detail);
 tap('share_current','20','30');xml('current_sheet',panel);tap('copy_current','20','50');xml('scratch_current',edit(''));
 event('paste_current','phone_paste');xml('current_link',edit(canonical));
 const read=async({actionName})=>{const bytes=Buffer.from(objects[actionName]);return {...identity,activity_key:activityKey,action_name:actionName,format:'xml',
   profile:'phone',serial:'S',bytes,sha256:createHash('sha256').update(bytes).digest('hex')};};
 const execute=createVideoEvidence({readArtifact:read,readHistory:()=>history}),args={binding:base,identity,activityKey,kind:'comment_commit',pool:{connect:async()=>scoped},
  input:{panel_action:'selected',profile_action:'profile',reopen_action:'reopen',reopened_profile_action:'reopened',returned_action:'restored',nickname,body:row.body,
   profile_link:{before:'baseline',detail:'menu',share:'share_card',panel:'card_sheet',copy:'copy_card',field:'scratch',paste:'paste_card',result:'card_url'},
   video_link:{before:'card_url',detail:'current',share:'share_current',panel:'current_sheet',copy:'copy_current',field:'scratch_current',paste:'paste_current',result:'current_link'}}};
 const result=await execute(args);assert.equal(result.verified,true);assert.equal(result.readback.video_id,id);
 assert.equal((await execute(args)).comment_id,result.comment_id);
 assert.equal((await scoped.query('SELECT count(*)::int AS n FROM zenithjoy.leadgen_comments')).rows[0].n,1);
 await assert.rejects(execute({...args,input:{...args.input,body:row.body+'未经过验证'}}),/COMMENT_AMBIGUOUS/);
}

test('新发现视频在同 VID 五帧原生总时码一致后取得时长，录音或原视频截短、越界或未知时不提交', async()=>{
 const module=await import('../registered-activity/video-coverage.mjs');
 const business=structuredClone(historicalCoverage);
 const {coverage,video_id}=business.scope.qualification_input;
 delete coverage.source_duration_display_seconds;
 assert.equal(qualificationSourceDuration(business,video_id),undefined);
 const frames=['00:00','00:02','00:11','00:22','00:00'].map((playback_elapsed,i)=>({
  label:'ABCDE'[i],pts_seconds:i*6,playback_total:'00:23',playback_elapsed,frame_observation:i===2?'画面出现商品':null}));
 const fromPlayer=validatePlaybackCycle(frames);
 assert.equal(fromPlayer,23);
 const verify=(overrides={})=>module.verifiedSourceDuration({observed:fromPlayer,frozen:undefined,
  captureMax:120,requested:30,mediaSeconds:25.1,audioSeconds:25,...overrides});
 assert.equal(verify(),23);
 for(const invalid of [{observed:undefined},{observed:0},{observed:121},{requested:121},{mediaSeconds:22.99},
  {audioSeconds:22.99},{mediaSeconds:121},{audioSeconds:121},{captureMax:301},{observed:24,frozen:23}]){
  assert.throws(()=>verify(invalid));
 }
 assert.throws(()=>qualificationSourceDuration({...business,qualification_coverage_seconds:35},video_id),/COVERAGE_DURATION_CONFLICT/);
});
