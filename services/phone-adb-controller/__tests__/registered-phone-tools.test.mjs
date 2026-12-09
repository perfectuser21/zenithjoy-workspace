import assert from 'node:assert/strict';
import {test} from 'node:test';
import {invokeCapability,phoneCommand,readFact} from '../registered-phone-tools.mjs';

test('树与截图只接收本次标识，不接受 Agent 传入路径或 shell', () => {
  assert.deepEqual(phoneCommand('phone_tree', [], 'f-test').argv, ['ui-tree-once', 'f-test']);
  assert.deepEqual(phoneCommand('phone_screenshot', [], 'f-test').argv, ['snapshot-evidence', 'f-test']);
  assert.throws(() => phoneCommand('phone_tree',['/tmp/forged.xml'],'f-test'));
  assert.throws(() => phoneCommand('shell',['id'],'f-test'));
});
test('手势在本机受锁控制器执行，拒绝外部 flags 或任意 keycode', () => {
  assert.deepEqual(phoneCommand('phone_tap',['12','34'],'f-test').argv, ['tap','12','34']);
  assert.deepEqual(phoneCommand('phone_paste',[],'f-test').argv, ['paste']);
  for (const p of [['-1','34'],['12','--outward'],['0','1','send']])
    assert.throws(() => phoneCommand('phone_tap',p,'f-test'));
});

test('注册启动只接受宿主冻结的包，不接受 Agent 或业务参数更换应用',()=>{
  const pkg='org.example.second_app';
  const command=(args,target)=>phoneCommand('phone_open_app',args,'proof',undefined,{
    business:{android_package:'org.untrusted.target'},resource:{context:{android_package:target}}
  });
  assert.deepEqual(command([],pkg),{argv:['open-bound-app',pkg]});
  assert.throws(()=>command([pkg],pkg),/ARGS/);
  for(const invalid of [undefined,'*','org.foo/.Other','org.foo bar'])assert.throws(()=>command([],invalid),/APP_PACKAGE/);
});

test('焦点输入的包名由设备绑定提供，文字必须是该任务授权的完整原文',()=>{
  const text='标签📱',binding={business:{label:text},resource:{phone_text_fields:['label'],context:{android_package:'org.example.app'}}};
  const command=(args,bound=binding)=>phoneCommand('phone_text',args,'proof',undefined,bound);
  assert.deepEqual(command([text]),{argv:['text-input-focused','org.example.app',text,'proof']});
  for(const args of [[text,'another.app'],['标签'],[''],['\n'],['未授权']])assert.throws(()=>command(args));
  for(const value of [undefined,'*','org.example.app/.Other','org.example.app\nother'])
    assert.throws(()=>command([text],{...binding,resource:{...binding.resource,context:{android_package:value}}}));
  assert.throws(()=>command([text],{...binding,resource:{context:binding.resource.context}}),/TEXT_SCOPE/);
  for(const invalid of ['a\nb','a\u2028b','\u0000'])assert.throws(()=>command([invalid],{...binding,business:{label:invalid}}));
});

import fs from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {createHash,randomUUID} from 'node:crypto';
import {acquirePhoneLease,releasePhoneLease,requirePhoneLease} from '../registered-phone-lease.mjs';
import {runRoot} from '../registered-phone-evidence.mjs';

function testLease(t) {
  const tmp=fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(),'registered-lease-'))),token=path.join(tmp,'test.env');
  fs.writeFileSync(token,'BRAIN_INTERNAL_TOKEN=test',{mode:0o600});
  const binding={task_id:randomUUID(),run_id:randomUUID(),cleanup_deadline_ms:Date.now()+60000,
    resource:{context:{serial:'SERIAL',profile:'test',credentials:{brain:token}}}};
  const root=runRoot(binding);t.after(()=>{fs.rmSync(root,{recursive:true,force:true});fs.rmSync(tmp,{recursive:true,force:true});});
  const state={central:null,local:null,failAcquire:false,acquires:0,localAcquires:0,releases:0};
  const row=()=>({device_name:'SERIAL',locked_by:state.central,lease_version:'1',expires_at:new Date(Date.now()+90000).toISOString()});
  t.mock.method(globalThis,'fetch', async (url)=>{
    let data;
    if(url.endsWith('/acquire')){state.acquires++;state.central=binding.task_id;data={acquired:true,lock:row()};}
    else if(url.endsWith('/release')){state.releases++;state.central=null;data={success:true,released:row()};}
    else if(url.includes('/tasks/'))data={id:binding.task_id,result:{foundation_runner:{run_id:binding.run_id}}};
    else data={success:true,locks:[row()]};
    return {ok:true,json:async()=>data};
  });
  const host={owner:'registered-'+binding.run_id,context:binding.resource.context,call:async ([action])=>{
    if(action==='lock-status')return state.local?'lock=held owner='+state.local+' age=1':'lock=free';
    if(action==='lock-acquire-new'){state.localAcquires++;if(state.failAcquire)throw Error('test interruption');state.local=host.owner;return 'lock=acquired owner='+host.owner;}
    if(action==='lock-release-exact'){state.local=null;return 'lock=released';}
    throw Error('unexpected action');
  }};
  return {binding,host,state,tmp};
}
test('手机预检回执携带宿主校验过的 Task、Run 及锁持有人',async t=>{
  const {binding,host,state,tmp}=testLease(t);
  const {task_id,run_id}=binding;
  binding.deadline_ms=Date.now()+30000;
  const controller=path.join(tmp,'controller');
  const lock=path.join(tmp,'local-owner');
  const script=`#!/bin/sh
case "$3" in
  lock-status)
    if [ -s "${lock}" ]; then printf 'lock=held owner=%s age=1\\n' "$(cat "${lock}")"; else printf 'lock=free\\n'; fi ;;
  lock-acquire-new)
    printf '%s' "$4" > "${lock}"
    printf 'lock=acquired owner=%s\\n' "$4" ;;
  --lock-owner)
    [ "$4" = '${host.owner}' ] && [ "$5" = preflight ] || exit 1
    printf '%s\\n' profile=test serial=SERIAL state=device call_state=idle ;;
  *) exit 1 ;;
esac
`;
  fs.writeFileSync(controller,script,{mode:0o700});
  const context=binding.resource.context;
  Object.assign(context,{runtime_root:tmp,transport:'local'});
  for(const key of ['phone_controller','phone_registry','adb_host_config','python']){
    context[key]=controller;
    context[key+'_sha256']=createHash('sha256').update(script).digest('hex');
  }
  const request={kind:'phone_preflight',identity:{task_id,run_id},binding,activityKey:'preflight',actionName:'preflight-proof',args:[],cwd:tmp};
  await assert.rejects(invokeCapability({...request,identity:{task_id:randomUUID(),run_id}}),/IDENTITY/);
  await assert.rejects(invokeCapability({...request,identity:{task_id,run_id:randomUUID()}}),/IDENTITY/);
  assert.equal(state.acquires,0);
  assert.equal(fs.existsSync(lock),false);
  const result=await invokeCapability(request);
  assert.equal(state.acquires,1);
  assert.deepEqual({task_id:result.task_id,run_id:result.run_id,owner:result.owner},{task_id,run_id,owner:host.owner});
});

test('收尾原语走同设备 owner 的固定命令并提供单独前台读回', async t => {
 const {binding,host,state,tmp}=testLease(t);
 const {task_id,run_id}=binding;
 binding.deadline_ms=Date.now()+30000;
 const controller=path.join(tmp,'controller'), log=path.join(tmp,'controller-log');
 const script=`#!/bin/sh
 [ "$1" = "--profile" ] && [ "$2" = "test" ] && [ "$3" = "--lock-owner" ] && [ "$4" = '${host.owner}' ] || exit 1
 if [ "$5" = close-bound-app ]; then [ "$#" = 6 ] && [ "$6" = org.fixture.bound ] || exit 1; else [ "$#" = 5 ] || exit 1; fi
 printf '%s\n' "$5" >> '${log}'
 case "$5" in
 close-bound-app|foreground) printf '%s\n' 'foreground=mCurrentFocus fixture.launcher/.Home' ;;
 home-once) printf '%s\n' 'launcher=fixture.launcher' 'foreground_package=fixture.launcher' 'foreground=mCurrentFocus fixture.launcher/.Home' ;;
 *) exit 1 ;;
 esac
 `;
 fs.writeFileSync(controller,script,{mode:0o700});
 const context=binding.resource.context;
 Object.assign(context,{runtime_root:tmp,transport:'local',android_package:'org.fixture.bound'});
 for(const key of ['phone_controller','phone_registry','adb_host_config','python']){
  context[key]=controller;
  context[key+'_sha256']=createHash('sha256').update(script).digest('hex');
 }
 const call=(kind, actionName, args=[])=>invokeCapability({kind,identity:{task_id,run_id},binding,activityKey:'cleanup',actionName,args,cwd:tmp});
 await acquirePhoneLease(binding,host);
 for(const kind of ['phone_close_app','phone_return_safe_desktop']){
  assert.throws(()=>phoneCommand(kind,['another-device'],'f-test'),/ARGS/);
  await assert.rejects(call(kind,'bad-arg',['another-device']),/ARGS/);
 }
 assert.equal(fs.existsSync(log),false);
 const closed=await call('phone_close_app','close-verified-app');
 assert.match(closed.observation,/^foreground=.+fixture\.launcher/);
 const desktop=await call('phone_return_safe_desktop','return-to-desktop');
 assert.match(desktop.observation,/^launcher=fixture\.launcher\nforeground_package=fixture\.launcher/m);
 const foreground=await call('phone_foreground','foreground-readback');
 assert.equal(foreground.observation,'foreground=mCurrentFocus fixture.launcher/.Home');
 assert.deepEqual(fs.readFileSync(log,'utf8').trim().split('\n'),['close-bound-app','home-once','foreground']);
 await assert.rejects(call('phone_close_app','close-verified-app'),/ACTION_REUSED/);
 state.central=randomUUID();
 await assert.rejects(call('phone_close_app','wrong-owner'),/LEASE_CHANGED/);
 state.central=task_id;
 binding.deadline_ms=Date.now()-1;
 await assert.rejects(call('phone_return_safe_desktop','expired'),/DEADLINE/);
 assert.deepEqual(fs.readFileSync(log,'utf8').trim().split('\n'),['close-bound-app','home-once','foreground']);
});

test('独立 Brain 锁事实只读本 Activity 和冻结设备，区分空闲、别的持有者和无源',async t=>{
  const {binding}=testLease(t);
  const {task_id,run_id}=binding;
  binding.deadline_ms=Date.now()+30000;
  binding.kernel_run={task_id,run_id,deadline_ms:binding.deadline_ms,cleanup_deadline_ms:binding.cleanup_deadline_ms,
    contract:{activities:[{key:'preflight',runtime:{phase:'source'}},{key:'cleanup',runtime:{phase:'finalize'}}]}};
  let expires=new Date(Date.now()+15000).toISOString(), owner=task_id, rows='ok', reads=0;
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    assert.equal(url,'http://127.0.0.1:5221/api/brain/device-locks');
    assert.equal(options.method,'GET');
    reads++;
    const row={device_name:'SERIAL',locked_by:owner,lease_version:'123',expires_at:expires,expired:false,
      hidden:'private'};
    const locks=[{...row,device_name:'UNRELATED'},...(rows==='missing'?[]:rows==='duplicate'?[row,row]:[row])];
    return {ok:rows!=='network',json:async()=>({success:true,locks})};
  });
  const call=async (override={})=>readFact({kind:'brain.device_lock',args:{},identity:{task_id,run_id,activity:'preflight'},
    activityKey:'preflight',binding,...override});
  const actual=await call();
  assert.deepEqual(actual,{status:'available',source:'brain:device-locks',
    facts:{device_name:'SERIAL',locked_by:task_id,lease_version:'123',expires_at:expires,expired:false,task_id,run_id}});
  owner='foreign';assert.equal((await call()).facts.locked_by,'foreign');
  owner=null;expires=null;assert.equal((await call()).facts.locked_by,null);
  for(const failure of ['network','missing','duplicate']){
    rows=failure;
    const value=await call();
    assert.equal(value.status,'unavailable');
    assert.equal(value.source,'brain:device-locks');
    assert.equal(value.facts,undefined);
  }
  rows='ok';
  const before=reads;
  assert.equal((await call({args:{device_name:'UNRELATED'}})).status,'unavailable');
  assert.equal((await call({args:[]})).status,'unavailable');
  assert.equal((await call({identity:{task_id,run_id:randomUUID(),activity:'preflight'}})).status,'unavailable');
  assert.equal((await call({activityKey:'unknown',identity:{task_id,run_id,activity:'unknown'}})).status,'unavailable');
  assert.equal(reads,before);
  binding.kernel_run.deadline_ms=binding.deadline_ms=Date.now()-100;
  assert.equal((await call()).status,'unavailable');
  assert.equal(reads,before);
  const cleanup={activityKey:'cleanup',identity:{task_id,run_id,activity:'cleanup'}};
  assert.equal((await call(cleanup)).status,'available');
  assert.equal(reads,before+1);
  binding.kernel_run.cleanup_deadline_ms=binding.cleanup_deadline_ms=Date.now()-100;
  assert.equal((await call(cleanup)).status,'unavailable');
  assert.equal(reads,before+1);
});

test('拒绝重复、错 owner、错次序、evidence 失败或多出的加锁输出',async t=>{
  const {binding,host}=testLease(t);
  const id=host.owner+'-lock-acquire',root=runRoot(binding);
  host.evidenceRoot=root;
  const claim='run_claim=recorded owner='+host.owner, acquired='lock=acquired owner='+host.owner;
  const footer='lock_evidence_id='+id+' lock_evidence='+path.join(root,id+'.json')+' readback_state=held';
  const command=host.call;
  for(const lines of [[claim],[acquired,acquired],[claim,claim,acquired],[acquired,claim],
    ['run_claim=recorded owner=foreign',acquired],[claim,'lock=acquired owner=foreign'],
    [acquired,'lock_evidence_id=none reason=receipt_write_failed'],
    [acquired,footer,footer],[acquired,footer.replace('=held','=free')],[acquired,footer.replace(id,'foreign')],
    [acquired,'unknown output']]){
    host.call=(args)=>args[0]==='lock-acquire-new'?Promise.resolve(lines.join('\n')):command(args);
    await assert.rejects(acquirePhoneLease(binding,host),/LOCAL_ACQUIRE/);
    assert.equal(fs.existsSync(path.join(root,'local-refresh.json')),false);
  }
});

test('续锁只承认单行精确 owner 和有效 TTL，拒绝 run_claim 与多行成功',async t=>{
  const {binding,host}=testLease(t);
  await acquirePhoneLease(binding,host);
  const stamp=path.join(runRoot(binding),'local-refresh.json');
  const original=JSON.stringify({owner:host.owner,time:Date.now()-301000});
  fs.writeFileSync(stamp,original);
  const command=host.call,valid='lock=refreshed owner='+host.owner+' ttl=1000s';
  for(const ack of [valid+'\n'+valid,valid+'\nextra','run_claim=recorded owner='+host.owner+'\n'+valid,
    valid.replace('1000','0'),valid.replace(host.owner,'foreign'),valid.replace('ttl=1000s','wrong=1')]){
    host.call=(args)=>args[0]==='lock-refresh'?Promise.resolve(ack):command(args);
    await assert.rejects(requirePhoneLease(binding,host),/LOCAL_RENEW/);
    assert.equal(fs.readFileSync(stamp,'utf8'),original);
  }
  host.call=(args)=>args[0]==='lock-refresh'?Promise.resolve(valid):command(args);
  await requirePhoneLease(binding,host);
  assert.notEqual(fs.readFileSync(stamp,'utf8'),original);
});

test('中央已领、本机中断后重试只补本机锁，也可按原 owner 释放',async t=>{
  const {binding,host,state}=testLease(t);
  state.failAcquire=true;await assert.rejects(acquirePhoneLease(binding,host));
  state.failAcquire=false;await acquirePhoneLease(binding,host);
  assert.equal(state.local,host.owner);assert.equal(state.acquires,1);assert.equal(state.localAcquires,2);
  await releasePhoneLease(binding,host);assert.equal(state.central,null);assert.equal(state.local,null);
});
test('中断期间他人先占本机不能抢；只释放本次已领的中央锁',async t=>{
  const {binding,host,state}=testLease(t);
  state.failAcquire=true;await assert.rejects(acquirePhoneLease(binding,host));
  state.failAcquire=false;state.local='other-owner';
  await assert.rejects(acquirePhoneLease(binding,host));
  await releasePhoneLease(binding,host);assert.equal(state.local,'other-owner');assert.equal(state.central,null);
});
test('本次从未领锁时收尾回读真实占用，不动他人资源',async t=>{
  const {binding,host,state}=testLease(t);
  state.local='other-owner';state.central='other-task';
  const result=await releasePhoneLease(binding,host);
  assert.equal(result.outcome,'no_resources_acquired');assert.equal(state.local,'other-owner');assert.equal(state.releases,0);
});

import {capturePhoneArtifact,readPhoneArtifact,readPhoneActivityHistory,recordPhoneEvent,serializePhone} from '../registered-phone-evidence.mjs';
import {pastedProfileLink} from '../registered-phone-tools.mjs';
test('同一控件树原件按字节翻页，无设备也能读回完整 UTF-8，不改变最近手机观察',async t=>{
  const {binding,host,tmp}=testLease(t),activityKey='inspect',actionName='first-tree';
  binding.deadline_ms=Date.now()+60000;
  const xml='<hierarchy><node text="'+'好📱'.repeat(3500)+'尾"/></hierarchy>';
  const file=path.join(tmp,'captured.xml');fs.writeFileSync(file,xml,{mode:0o600});
  const source={binding,activityKey,actionName,format:'xml'};
  const identity={task_id:binding.task_id,run_id:binding.run_id,activity_key:activityKey};
  const read=(args,changes={})=>invokeCapability({kind:'phone_tree',binding,activityKey,actionName:'read-page',identity,args,cwd:tmp,...changes});
  const controller=path.join(tmp,'tree-controller');
  const script=`#!/bin/sh
    [ "$5" = ui-tree-once ] && [ "$#" = 6 ] || exit 1
    cp '${file}' "$DOUYIN_PHONE_TMP_ROOT/evidence/$2/$6.xml"
  `;
  fs.writeFileSync(controller,script,{mode:0o700});
  const context=binding.resource.context;
  Object.assign(context,{runtime_root:tmp,transport:'local'});
  for(const key of ['phone_controller','phone_registry','adb_host_config','python']){
    context[key]=controller;context[key+'_sha256']=createHash('sha256').update(script).digest('hex');
  }
  await acquirePhoneLease(binding,host);
  const {artifact,matching_nodes}=await read([],{actionName});
  assert.equal(matching_nodes,1);assert.equal(artifact.size,Buffer.byteLength(xml));
  fs.unlinkSync(controller);
  fs.writeFileSync(path.join(tmp,artifact.path),'<hierarchy/>');
  let offset=0,text='';
  do {
    const page=await read([actionName,String(offset)]);
    assert.equal(page.offset,offset);assert.equal(page.snapshot_sha256,artifact.sha256);
    assert.equal(page.snapshot_action,actionName);assert.equal(page.total_bytes,artifact.size);
    const bytes=Buffer.byteLength(page.text);assert.ok(bytes>0&&bytes<=4096);
    assert.equal(page.next_offset,offset+bytes<artifact.size?offset+bytes:null);
    text+=page.text;offset=page.next_offset;
  }while(offset!==null);
  assert.equal(text,xml);
  const start=Buffer.byteLength('<hierarchy><node text="');
  assert.equal((await read([actionName,String(start),'4'])).text,'好');
  assert.equal((await read([actionName,String(start+3),'4'])).text,'📱');
  for(const args of [[actionName],[actionName,'-1'],[actionName,'01'],[actionName,'1e2'],
    [actionName,String(start+1)],[actionName,String(artifact.size+1)],[actionName,'0','3'],
    [actionName,'0','4097'],[actionName,'0','4','extra'],['../first-tree','0']])
    await assert.rejects(read(args));
  await assert.rejects(read([actionName,'0'],{activityKey:'foreign'}));
  await assert.rejects(read([actionName,'0'],{identity:{...identity,task_id:randomUUID()}}));
  await assert.rejects(read([actionName,'0'],{identity:{...identity,run_id:randomUUID()}}));
  await assert.rejects(read([actionName,'0'],{activityKey:'foreign',identity:{...identity,activity_key:'foreign'}}));
  await assert.rejects(read([actionName,'0'],{binding:{...binding,business:{observation_mode:'vision_only'}}}),/VISION_ONLY/);
  await assert.rejects(read([actionName,'0'],{binding:{...binding,deadline_ms:Date.now()-1}}),/DEADLINE/);
  assert.equal(readPhoneActivityHistory(source).length,2);
  capturePhoneArtifact({...source,actionName:'unfinished',file,cwd:tmp});
  await assert.rejects(read(['unfinished','0']));
});
test('原树由宿主封存，修改公开副本不能替换真身；不同 Activity 不可冒认',async t=>{
  const {binding}=testLease(t);
  const workspace=fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(),'registered-ui-')));
  t.after(()=>fs.rmSync(workspace,{recursive:true,force:true}));
  const actionName='observe',activityKey='collect';
  const xml='<hierarchy><node package="com.ss.android.ugc.aweme" class="android.widget.EditText" focused="true" text="https://v.douyin.com/abc/"/></hierarchy>';
  const file=path.join(workspace,'source.xml');fs.writeFileSync(file,xml,{mode:0o600});
  const req={binding,activityKey,actionName,format:'xml'};
  const fact=capturePhoneArtifact({...req,file,cwd:workspace});
  assert.equal(pastedProfileLink(Buffer.from(xml)),'https://v.douyin.com/abc/');
  assert.throws(()=>pastedProfileLink(Buffer.from(xml.replace('/abc/','/abc/?next=https://evil.invalid/'))));
  assert.throws(()=>pastedProfileLink(Buffer.from(xml.replace('focused="true"','focused="false"'))));
  assert.throws(()=>pastedProfileLink(Buffer.from(xml.replace('com.ss.android.ugc.aweme','foreign.package'))));
  fs.writeFileSync(path.join(workspace,fact.path),'<hierarchy></hierarchy>');
  assert.equal(readPhoneArtifact(req).bytes.toString('utf8'),xml);
  assert.throws(()=>readPhoneArtifact({...req,activityKey:'foreign'}));
  await serializePhone(binding,async()=>{
    const event={...req,kind:'phone_tree',args:[]};
    recordPhoneEvent({...event,stage:'started'});recordPhoneEvent({...event,stage:'completed',artifact:fact});
    await assert.rejects(serializePhone(binding,async()=>assert.fail('second lock must never execute')));
  });
  await serializePhone(binding,async()=>assert.equal(readPhoneActivityHistory({binding,activityKey}).length,2));
});

import {execFileSync,spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {captureId,extractPhoneFrame,observePhoneRecording,readPhoneRecording} from '../registered-phone-recording.mjs';

test('只允许重读底栏中同一本人入口，含发送控件的页面拒绝', t=>{
  const script=fileURLToPath(new URL('../registered-self-tab.py',import.meta.url));
  const feed=fileURLToPath(new URL('./fixtures/feed-home.xml',import.meta.url));
  const tmp=fs.mkdtempSync(path.join(tmpdir(),'registered-self-'));t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
  const chat=path.join(tmp,'draft.xml');
  fs.writeFileSync(chat,fs.readFileSync(feed,'utf8').replace('</hierarchy>','<node package="com.ss.android.ugc.aweme" text="发送"/></hierarchy>'));
  const selected='[1052,2547][1107,2622]',other='[65,2547][175,2622]';
  const verify=(now,...args)=>spawnSync('/usr/bin/python3',['-I',script,feed,now,'1200','2664',...args],{encoding:'utf8'});
  const verified=verify(feed,selected);assert.equal(verified.status,0,verified.stderr);assert.equal(verified.stdout.trim(),'1079 2584');
  for(const args of [[],[other],['[1050,2547][1107,2622]'],[selected,'unexpected']])assert.notEqual(verify(feed,...args).status,0);
  const moved=path.join(tmp,'moved.xml');
  fs.writeFileSync(moved,fs.readFileSync(feed,'utf8').replace(selected,'[1051,2547][1108,2622]'));
  assert.notEqual(verify(moved,selected).status,0,'控件中心不变，真实边界变化仍须拒绝');
  assert.equal(phoneActionUsesVision('phone_open_self',['tree',selected],false),false);
  assert.deepEqual(phoneCommand('phone_open_self',['tree',selected],'new-tree','old-tree').argv,['open-self-tab','old-tree','new-tree',selected]);
  assert.throws(()=>phoneCommand('phone_open_self',['tree'],'new-tree','old-tree'));
  const blocked=verify(chat,selected);
  assert.notEqual(blocked.status,0);assert.match(blocked.stderr,/SELF_TAB_EDITING/);
});

test('从封存的原始录制解码音视频、精确帧和 PTS，纯音频没有视频帧',{skip:!fs.existsSync('/opt/homebrew/bin/ffmpeg')},async t=>{
  const {binding}=testLease(t),activityKey='qualification',root=path.join(runRoot(binding),'capture','evidence','test');
  fs.mkdirSync(root,{recursive:true,mode:0o700});
  const startAction='start',stopAction='stop',eid=captureId(activityKey,startAction);
  fs.writeFileSync(path.join(root,eid+'.capture-sdk.txt'),'33',{mode:0o600});
  const binary='/opt/homebrew/bin/ffmpeg';
  execFileSync(binary,['-loglevel','error','-f','lavfi','-i','color=blue:s=64x64:r=5:d=1','-f','lavfi','-i','sine=duration=1','-c:v','ffv1','-c:a','pcm_s16le',path.join(root,eid+'.rec.mkv')]);
  const call={binding,activityKey,startAction,stopAction};
  const facts=await observePhoneRecording(call);
  assert.equal(facts.video.frames,5);assert.ok(facts.audio.frames>0);
  const completed=(actionName,kind,args,artifact)=>recordPhoneEvent({binding,activityKey,actionName,kind,args,artifact,stage:'completed'});
  completed(startAction,'phone_record_start',['5']);completed(stopAction,'phone_record_stop',[startAction],facts);
  assert.deepEqual((await readPhoneRecording(call)).video,facts.video);
  const destination=path.join(root,'frame.png');
  const frame=await extractPhoneFrame({...call,index:2,destination});
  assert.equal(frame.frame_index,2);assert.equal(frame.pts_seconds,0.4);assert.equal(frame.media_sha256,facts.media_sha256);
  assert.ok(fs.statSync(destination).size>0);
  const second='audioonly',sid=captureId(activityKey,second);
  fs.writeFileSync(path.join(root,sid+'.capture-sdk.txt'),'31',{mode:0o600});
  execFileSync(binary,['-loglevel','error','-f','lavfi','-i','sine=duration=1','-c:a','pcm_s16le',path.join(root,sid+'.rec.wav')]);
  const audio={...call,startAction:second,stopAction:'audioend'};
  const audioFacts=await observePhoneRecording(audio);assert.equal(audioFacts.video,null);
  completed(second,'phone_record_start',['5']);completed('audioend','phone_record_stop',[second],audioFacts);
  await assert.rejects(extractPhoneFrame({...audio,index:0,destination:path.join(root,'none.png')}),/VIDEO_FRAME_UNAVAILABLE/);
});

import {phoneActionUsesVision,visionInput} from '../registered-phone-tools.mjs';
test('纯视觉输入只允许派单原文及刚点击后留存的新截图',()=>{
  const binding={business:{keyword:'装修设计公司'},resource:{phone_text_fields:['keyword']}};
  const trace=[
    {stage:'completed',kind:'phone_tap',action_name:'focus'},
    {stage:'started',kind:'phone_screenshot',action_name:'before'},
    {stage:'completed',kind:'phone_screenshot',action_name:'before'}
  ];
  assert.equal(visionInput(binding,[binding.business.keyword],trace),'before');
  assert.throws(()=>visionInput(binding,['别的正文'],trace),/TEXT_SCOPE/);
  assert.throws(()=>visionInput(binding,[binding.business.keyword],trace.slice(1)),/FOCUSED_SCREEN/);
  assert.throws(()=>visionInput({business:{keyword:'xx\n'},resource:{}},['xx\n'],trace),/TEXT_SCOPE/);
});

test('控件树缺项后，本次手机操作可使用刚取得的截图证据',()=>{
  const visual = {stage:'completed',kind:'phone_screenshot',action_name:'current'};
  const tree = {stage:'completed',kind:'phone_tree',action_name:'tree'};
  const preceding = [
    {stage:'completed',kind:'phone_tap',action_name:'focus'},
    {stage:'started',kind:'phone_tree',action_name:'tree'},
    tree,
    {stage:'started',kind:'phone_screenshot',action_name:'current'},
    visual
  ];
  const keyword = '装修设计公司';
  const binding = {business:{keyword,observation_mode:'tree_first'},resource:{phone_text_fields:['keyword']}};
  for (const kind of ['phone_open_self','phone_open_pasted_profile']) {
    assert.equal(phoneActionUsesVision(kind,['current','proof'],false),true);
    assert.equal(phoneActionUsesVision(kind,['tree'],false),false);
    assert.equal(phoneActionUsesVision(kind,['tree'],true),true);
  }
  assert.equal(phoneActionUsesVision('phone_text',[keyword,'vision_only'],false),true);
  assert.equal(phoneActionUsesVision('phone_text',[keyword],false),false);
  assert.equal(visionInput(binding,[keyword],preceding),'current');
  assert.throws(()=>visionInput(binding,[keyword],[...preceding.slice(0,-2),{stage:'completed',kind:'phone_back'},visual]),/FOCUSED_SCREEN/);
});

test('资格录制开始前按授权视频、一次录制和本单秒数校验',async()=>{
 const {checkRecordingGrant}=await import('../registered-activity/qualification-budget.mjs');
 const id='7711111111111111111',business={scope:{video_ids:[id],qualification_input:{video_id:id,coverage:{
  kind:'full_video',capture_max_seconds:120,max_capture_sessions:1,max_asr_calls:1,max_judge_primary_calls:1}}}};
 assert.doesNotThrow(()=>checkRecordingGrant(business,['120',id],[]));
 for(const args of [['121',id],['120'],['120','7711111111111111112']]){
  assert.throws(()=>checkRecordingGrant(business,args,[]));
 }
 assert.throws(()=>checkRecordingGrant(business,['120',id],[{kind:'phone_record_start',stage:'started'}]));
});

test('注册录音调用复用冻结包，现场观察及录制句柄分别受限',()=>{
 const binding={resource:{context:{android_package:'org.fixture.bound'}}};
 const call=(kind,args,ref)=>phoneCommand(kind,args,'proof',ref,binding).argv;
 assert.deepEqual(call('phone_record_start',['10','7690206754872817819']),['record-bound-start','org.fixture.bound','proof','10']);
 assert.deepEqual(call('phone_record_status',[]),['record-bound-observe','org.fixture.bound','proof']);
 assert.deepEqual(call('phone_record_status',['first'],'capture'),['record-status','capture']);
 assert.deepEqual(call('phone_record_stop',['first'],'capture'),['record-bound-stop','org.fixture.bound','capture']);
});
test('资格 Activity 可先现场只读，再用同一录制预算开一次录音并按本人句柄查进度',async t=>{
 const {binding,host,tmp}=testLease(t),activityKey='qualification',id='7711111111111111111';
 const controller=path.join(tmp,'controller'),script=`#!/bin/sh
 [ "$3" = "--lock-owner" ] && [ "$4" = '${host.owner}' ] || exit 1
 case "$5" in
  record-bound-observe) [ "$6" = org.fixture.bound ] && printf '%s\n' capture_ready=true ;;
  record-bound-start) [ "$6" = org.fixture.bound ] && [ "$8" = 30 ] && printf '%s\n' record_started ;;
  record-status) [ "$6" = '${captureId(activityKey,'capture')}' ] && printf '%s\n' progress=3 ;;
  *) exit 1 ;;
 esac
 `;
 fs.writeFileSync(controller,script,{mode:0o700});
 const ctx=binding.resource.context;
 Object.assign(ctx,{runtime_root:tmp,transport:'local',android_package:'org.fixture.bound'});
 for(const key of ['phone_controller','phone_registry','adb_host_config','python']){
  ctx[key]=controller;ctx[key+'_sha256']=createHash('sha256').update(script).digest('hex');
 }
 binding.deadline_ms=Date.now()+30000;
 binding.business={scope:{video_ids:[id],qualification_input:{video_id:id,coverage:{kind:'full_video',capture_max_seconds:30,
   max_capture_sessions:1,max_asr_calls:1,max_judge_primary_calls:1}}}};
 await acquirePhoneLease(binding,host);
 const call=(kind,actionName,args)=>invokeCapability({kind,identity:{task_id:binding.task_id,run_id:binding.run_id},binding,activityKey,actionName,args,cwd:tmp});
 await assert.rejects(call('phone_record_status','wrong',['missing']),/RECORD_BINDING/);
 assert.equal((await call('phone_record_status','observe',[])).observation,'capture_ready=true');
 assert.equal((await call('phone_record_start','capture',['30',id])).observation,'record_started');
 assert.equal((await call('phone_record_status','progress',['capture'])).observation,'progress=3');
 await assert.rejects(call('phone_record_start','duplicate',['30',id]),/COVERAGE_CAPTURE_LIMIT/);
 const rows=readPhoneActivityHistory({binding,activityKey}).filter(e=>e.stage==='completed');
 assert.deepEqual(rows.map(r=>r.kind),['phone_record_status','phone_record_start','phone_record_status']);
});

test('分段手机输入的可观察命令独立，插入只接收本轮冻结文字', () => {
  const binding={resource:{context:{android_package:'fixture.app'},phone_text_fields:['keyword']},business:{keyword:'中文关键词'}};
  const session={editor_sha256:'a'.repeat(64),original_ime:'fixture.ime/.Keyboard'};
  assert.deepEqual(phoneCommand('phone_input_focus',[],'focus',undefined,binding).argv,
    ['input-editor-observe','fixture.app','focus']);
  assert.deepEqual(phoneCommand('phone_input_ime',['focus'],'ime',session,binding).argv,['input-ime-observe']);
  assert.deepEqual(phoneCommand('phone_input_enable',['focus'],'enable',session,binding).argv,['input-ime-enable']);
  assert.deepEqual(phoneCommand('phone_input_switch',['focus'],'switch',session,binding).argv,['input-ime-switch']);
  assert.deepEqual(phoneCommand('phone_input_insert',['focus','中文关键词'],'insert',session,binding).argv,
    ['input-editor-insert','fixture.app',session.editor_sha256,'中文关键词','insert']);
  assert.deepEqual(phoneCommand('phone_input_restore',['focus'],'restore',session,binding).argv,
    ['input-ime-restore',session.original_ime]);
  assert.throws(()=>phoneCommand('phone_input_insert',['focus','未批准'],'insert',session,binding),/TEXT_SCOPE/);
});

test('未知输入不会重复发送，收尾从原运行发现待恢复输入法并独立读回', async t=>{
  const {binding,host,state,tmp}=testLease(t);
  const {task_id,run_id}=binding, applied=path.join(tmp,'ime'), calls=path.join(tmp,'input-calls');
  const original='fixture.ime/.Original', keyboard='com.android.adbkeyboard/.AdbIME';
  const controller=path.join(tmp,'input-controller'), local=path.join(tmp,'local-owner');
  const script=`#!/bin/sh
case "$3" in
  lock-status)
    if [ -f '${local}' ]; then printf '%s\n' 'lock=held owner=${host.owner} age=1'; else printf '%s\n' lock=free; fi
    exit 0 ;;
  lock-release-exact)
    [ "$4" = '${host.owner}' ] && [ -f '${local}' ] || exit 9
    /bin/rm '${local}' && printf '%s\n' lock=released
    exit $? ;;
esac
[ "$3" = --lock-owner ] && [ "$4" = '${host.owner}' ] || exit 9
case "$5" in
  input-editor-observe) printf '%s\\n' 'editor_sha256=${'a'.repeat(64)}' ;;
  input-ime-observe) printf 'ime_current=%s\\n' "$(cat '${applied}')" ;;
  input-ime-enable) printf '%s\\n' 'ime_enabled=yes' ;;
  input-ime-switch) printf '%s' '${keyboard}' > '${applied}'; printf '%s\\n' 'ime_switch=dispatched' ;;
  input-editor-insert) printf '%s\\n' inserted >> '${calls}'; printf '%s\\n' PHONE_INPUT_INSERT_UNKNOWN >&2; exit 2 ;;
  input-ime-restore) [ "$6" = '${original}' ] || exit 9; printf '%s' "$6" > '${applied}'; printf '%s\\n' 'ime_restore=dispatched' ;;
  *) exit 9 ;;
esac`;
  fs.writeFileSync(controller,script,{mode:0o700});
  fs.writeFileSync(applied,original);
  binding.deadline_ms=Date.now()+30000;
  binding.kernel_run={contract:{activities:[{key:'collect',runtime:{phase:'work'}},{key:'cleanup',runtime:{phase:'finalize'}},{key:'foreign',runtime:{phase:'work'}}]}};
  binding.business={keyword:'批准原文'};
  binding.resource.phone_text_fields=['keyword'];
  const context=binding.resource.context;
  Object.assign(context,{runtime_root:tmp,transport:'local',android_package:'fixture.app'});
  for(const key of ['phone_controller','phone_registry','adb_host_config','python']){
    context[key]=controller;
    context[key+'_sha256']=createHash('sha256').update(script).digest('hex');
  }
  const call=(kind,actionName,args=[],activityKey='collect')=>invokeCapability({kind,identity:{task_id,run_id},binding,activityKey,actionName,args,cwd:tmp});
  await acquirePhoneLease(binding,host);
  const {input_session:session}=await call('phone_input_focus','focus');
  assert.equal(session,'focus');
  assert.equal((await call('phone_input_ime','read-original',[session])).ime_current,original);
  await call('phone_input_enable','enable',[session]);
  await call('phone_input_switch','switch',[session]);
  await assert.rejects(call('phone_input_insert','premature',[session,'批准原文']),/INPUT_EDITOR_NOT_READY/);
  await call('phone_input_focus','refocus',[session]);
  await call('phone_input_ime','current',[session]);
  await assert.rejects(call('phone_input_insert','wrong-text',[session,'改写原文']),/TEXT_SCOPE/);
  await assert.rejects(call('phone_input_insert','insert',[session,'批准原文']),/PHONE_INPUT_INSERT_UNKNOWN/);
  await assert.rejects(call('phone_input_insert','repeat',[session,'批准原文']),/INPUT_WRITE_ALREADY_ATTEMPTED/);
  assert.equal(fs.readFileSync(calls,'utf8'),'inserted\n');
  await assert.rejects(call('phone_input_restore','other-restore',[session],'foreign'),/INPUT_SESSION_SCOPE/);
  await assert.rejects(call('phone_release','unsafe-release',[],'cleanup'),/INPUT_RESTORE_REQUIRED/);
  assert.equal(state.releases,0);
  await assert.rejects(call('phone_input_ime','bad-query'),/INPUT_CLEANUP_SCOPE/);
  const {readPhoneActivityHistory}=await import('../registered-phone-evidence.mjs');
  const attempts=readPhoneActivityHistory({binding,activityKey:'collect'}).filter(event=>event.kind==='phone_input_insert');
  assert.deepEqual(attempts.map(event=>({args:event.args,stage:event.stage})),[{args:[session],stage:'started'}]);
  binding.deadline_ms=Date.now()-1;
  fs.writeFileSync(path.join(runRoot(binding),'local-refresh.json'),JSON.stringify({owner:host.owner,time:Date.now()-301000}));
  assert.deepEqual(await call('phone_input_ime','pending',[],'cleanup'),{input_session:session,input_state:'restore_required'});
  await call('phone_input_restore','restore',[session],'cleanup');
  assert.deepEqual(await call('phone_input_ime','still-pending',[],'cleanup'),{input_session:session,input_state:'restore_attempted'});
  const readback=await call('phone_input_ime','confirm',[session],'cleanup');
  assert.equal(readback.ime_current,original);
  assert.equal(readback.input_state,'restored');
  assert.deepEqual(await call('phone_input_ime','settled',[],'cleanup'),{input_state:'none'});
  fs.writeFileSync(local,host.owner);
  const released=await call('phone_release','safe-release',[],'cleanup');
  assert.equal(released.lease.outcome,'released');
  assert.equal(state.releases,1);
  assert.equal(fs.existsSync(local),false);
});


test('原输入法已是固定键盘时，两次真实读回和同一新鲜焦点允许零切换输入',async()=>{
  const {planPhoneInput}=await import('../registered-phone-input.mjs');
  const actor='collect', session='focus', digest='a'.repeat(64), keyboard='com.android.adbkeyboard/.AdbIME';
  const event=(kind,action_name,stage,artifact,args=[session])=>({kind,action_name,stage,artifact,args,activity_key:actor});
  const history=[
    event('phone_input_focus',session,'started',undefined,[session,'session_start']),
    event('phone_input_focus',session,'completed',{editor_sha256:digest},[session,'session_start']),
    event('phone_input_ime','original','completed',{ime_current:keyboard}),
    event('phone_input_focus','fresh-focus','completed',{editor_sha256:digest}),
    event('phone_input_ime','fresh-ime','completed',{ime_current:keyboard}),
  ];
  const plan=prior=>planPhoneInput({kind:'phone_input_insert',args:[session,'原文'],actionName:'insert',binding:{},activityKey:actor,prior});
  assert.equal(plan(history).session,session);
  assert.throws(()=>plan(history.slice(0,-1)),/INPUT_EDITOR_NOT_READY/);
  assert.throws(()=>plan(history.map(e=>e.action_name==='original'?{...e,artifact:{ime_current:'other.ime/.Ime'}}:e)),/INPUT_EDITOR_NOT_READY/);
  const unknown=[...history,event('phone_input_insert','insert','started')];
  assert.throws(()=>planPhoneInput({kind:'phone_input_focus',args:[],actionName:'alternate',binding:{},activityKey:actor,prior:unknown}),
    /INPUT_WRITE_ALREADY_ATTEMPTED/);

});

test('公共草稿输入读取本次准备的正文摘要；改文、不同绑定、消费后都被拒绝',async t=>{
  const {binding}=testLease(t);
  Object.assign(binding,{registered_binding_sha256:'a'.repeat(64),deadline_ms:Date.now()+30000});
  binding.resource.context.android_package='fixture.app';
  const session={editor_sha256:'c'.repeat(64)},text='已批准的中文正文';
  const insert=(message,scope=binding)=>phoneCommand('phone_input_insert',['focus',message],'insert',session,scope);
  const {publishTextApproval,consumeTextApproval}=await import('../registered-phone-evidence.mjs');
  assert.throws(()=>insert(text),/TEXT_SCOPE/);
  publishTextApproval(binding,{sha256:createHash('sha256').update(text).digest('hex'),expires_at:binding.deadline_ms});
  assert.equal(insert(text).argv[3],text);
  assert.throws(()=>insert(text+'变动'),/TEXT_SCOPE/);
  assert.throws(()=>insert(text,{...binding,registered_binding_sha256:'b'.repeat(64)}),/TEXT_SCOPE/);
  consumeTextApproval(binding);
  assert.throws(()=>insert(text),/TEXT_SCOPE/);
});
