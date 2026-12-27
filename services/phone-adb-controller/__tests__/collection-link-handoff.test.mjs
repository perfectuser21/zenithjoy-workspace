import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,rmSync,mkdirSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {execFileSync, spawnSync} from 'node:child_process';
import YAML from 'yaml';
import {workflowSources} from '../../../scripts/product-map/foundation-host-bindings.mjs';
import {fileURLToPath} from 'node:url';

const root=new URL('../../../',import.meta.url);
const source=relative=>readFileSync(new URL(relative,root));
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const contract=YAML.parse(source('product-map/contracts/douyin_video_processing.yaml').toString());
const profileBytes=source(contract.runtime.profile_ref.path);
const {profile,contract:frozen}=JSON.parse(profileBytes);
const binding=profile.skill_runtime.activities.collection;
const methods=workflowSources(fileURLToPath(root),source);
const methodBytes=methods.read(binding.skill);
const skill=methodBytes.toString();
const collection=contract.activities.find(a=>a.key==='collection');
const policy=collection.postconditions.find(p=>p.asserts.startsWith('每条评论以原生 UID、')).asserts;

test('正式采集绑定本轮已验收的资格移交，为当前视频保留原位置和摘要',()=>{
 assert.equal('sha256:'+digest(profileBytes),contract.runtime.profile_ref.digest);
 assert.equal(methods.pins.douyin_video_processing,profile.skill_source.revision);
 assert.equal(digest(methodBytes),profile.files[binding.skill]);
 assert.deepEqual(Object.keys(binding),['skill']);
 assert.equal(frozen.activities.find(a=>a.key==='collection').acceptance, undefined);
 assert.match(collection.inputs.find(input=>input.type==='Video').source,/独立验收.*video_id.*judgment_status/);
 assert.match(policy,/原路径.*SHA-256.*已验收/);
 assert.match(policy,/不得复制、改名/);
 assert.match(skill,/连续性.*复用已验收的视频身份原件/);
});

test('清楚的原生页面和连续设备锁才能复用，错 VID 和未知导航需回验',()=>{
 assert.match(skill,/同 VID、有效租约/);
 assert.match(skill,/无切页、锁交接、外部接管或未知导航.*新鲜页面.*免重复分享取链/);
 assert.match(skill,/连续性不成立.*重新核出精确 VID/);
 assert.match(policy,/同一设备与有效锁.*无切换接管或未知导航/);
 assert.match(policy,/原生页面与现场动作序列.*视频详情或评论页/);
 assert.match(policy,/连续性未证须重新取得原生身份/);
});

test('复用仅覆盖入口，持久化仍须逐人核对原生主页、正文和返回配对',()=>{
 assert.match(policy,/复用仅替代入口重复取链/);
 for(const field of ['原生 UID','完整正文','真实主页 URL','recipientEvidence','返回同一评论页的原件'])assert.ok(policy.includes(field),field);
 assert.match(skill,/返回同一视频的同一条评论.*核完整正文和昵称/);
 assert.match(skill,/每步先查当前控件树，读取失败或无法定位时现场查看新截图/);
 assert.match(skill,/分享名片.*复制链接.*核唯一完整的抖音主页链接/);
 assert.match(skill,/最多尝试 3 次.*同一设备实际打开刚复制的链接.*执行时间、完整 HTTPS 链接、设备标识和成功结果.*逐字核同一完整抖音号/);
 assert.match(skill,/仅把原页面切回前台.*不能证明重开.*禁止用文件时间、截图补填回执或跨次拼凑/);
 assert.match(skill,/返回同一 VID 的原评论.*昵称和完整正文核对原行.*comment_author.*归属为 commenter.*回执字段缺失.*不得入库/);
 assert.match(skill,/评论面板原件.*原生主页、重新打开的同一主页、返回同一 VID 同一评论的原件与各步时间.*四份原件引用、摘要和动作证据/);
 assert.doesNotMatch(skill,/phone_open_pasted_profile/);
 assert.equal(collection.required_host_tools,undefined);
 assert.ok(contract.implementation.data_policy.activities.collection.operations.includes('insert'));
 assert.match(JSON.stringify(collection.postconditions),/独立读回 PG/);
});

test('旧注册入口恢复时仍把已验收 Video 交给采集 Skill，拒绝注入伪造原件',async t=>{
 const revision='b2bcc5971100644a1524a5c909453097fbf280cc', repo=fileURLToPath(root);
 const legacy=JSON.parse(execFileSync('git',['-C',repo,'show',revision+':'+contract.runtime.profile_ref.path]));
 const {profile,contract:frozen}=legacy;
 const runId=randomUUID(),temp=realpathSync(mkdtempSync(join(tmpdir(),'collection-entry-')));
 t.after(()=>rmSync(temp,{recursive:true,force:true}));
 const cwd=join(temp,runId,'bundle'),kernel=join(temp,'kernel','scripts','commander-workflow');
 mkdirSync(cwd,{recursive:true,mode:0o700});mkdirSync(kernel,{recursive:true,mode:0o700});
 writeFileSync(join(kernel,'skill-adapter.mjs'),`export const registeredActivityProtocol=1;
   export async function createRuntime({profile}){
     return {executeActivity:(activity,input)=>({method:profile.skill_runtime.activities[activity.key].skill,input})};
   }`);
 const registered=profile.registered_activity;
 const context=Object.fromEntries(Object.values(registered.resource_identity_fields).map(names=>[names[0],randomUUID()]));
 const machine=randomUUID(),resource=join(temp,'resource.json');
 const config=JSON.stringify({machine_id:machine,bindings:{phone:{allowed_workflows:[registered.resource_scope],context}}});
 writeFileSync(resource,config,{mode:0o600});
 const prefix=registered.binding_env_prefix,environment={
   [prefix+'_HOST_CONFIG']:resource,[prefix+'_HOST_CONFIG_SHA256']:digest(config),[prefix+'_MACHINE_ID']:machine
 };
 const run={task_id:randomUUID(),run_id:runId,deadline_ms:Date.now()+60000,input:{run_tag:runId,binding_key:'phone',business:{}},contract:frozen};
 const {createRuntime}=await import(new URL(profile.adapter,root));
 const runtime=await createRuntime({profile:{...profile,cwd,runtimeRoot:join(temp,'kernel')},run,environment,verifySource:async()=>{}});
 const video=[{video_id:'7710119351617195327',judgment_status:'matched'}];
 const result=await runtime.executeActivity(frozen.activities.find(a=>a.key==='collection'),{Video:video,
   foreign_video_receipt:'injected',registered_binding_sha256:'spoofed'},{});
 assert.equal(result.method,binding.skill);
 assert.deepEqual(result.input.Video,video);
 assert.equal(result.input.foreign_video_receipt,undefined);
 assert.notEqual(result.input.registered_binding_sha256,'spoofed');
 assert.equal(result.input.run_tag,runId);
});

test('现有技术身份读取器接受资格阶段原回执；错误VID、run和摘要均不通过',()=>{
 const dir=mkdtempSync(join(tmpdir(),'collection-link-handoff-'));
 try{
  const run='isolated-handoff-run',vid='7710119351617195327',file=join(dir,'qualification-native.json');
  const bytes=JSON.stringify({exit_code:0,args:['current-video-link',run+'-qual-link'],stdout:'resolved_url=https://www.douyin.com/video/'+vid});
  writeFileSync(file,bytes);
  const spec={expected_run:run,video_id:vid,video_identity:{path:file,sha256:createHash('sha256').update(bytes).digest('hex')}};
  const code=`import importlib.util,json,sys\ns=importlib.util.spec_from_file_location('reader',sys.argv[1]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m)\ndef no_network(url): raise AssertionError('no phone or network allowed')\ntry: print(json.dumps({'verified':m.native_video_identity(json.load(sys.stdin),resolve=no_network)}))\nexcept ValueError as e: print(json.dumps({'verified':False,'error':str(e)}))\n`;
  const read=input=>{
   const r=spawnSync('python3',['-c',code,new URL('../activity-native-identity.py',import.meta.url).pathname],{input:JSON.stringify(input),encoding:'utf8'});
   assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);
  };
  assert.equal(read(spec).verified,true);
  assert.equal(read({...spec,video_id:'7710119351617195328'}).verified,false);
  assert.equal(read({...spec,expected_run:'different-run'}).error,'NATIVE_LINK_REQUEST_SCOPE');
  assert.equal(read({...spec,video_identity:{...spec.video_identity,sha256:'0'.repeat(64)}}).error,'ASSET_HASH_MISMATCH');
 }finally{rmSync(dir,{recursive:true,force:true});}
});
