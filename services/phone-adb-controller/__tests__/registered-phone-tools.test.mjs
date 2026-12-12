import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execFileSync} from 'node:child_process';
import {capturePhoneArtifact,readPhoneArtifact,readPhoneActivityHistory,recordPhoneEvent,serializePhone} from '../registered-phone-evidence.mjs';
import {captureId,extractPhoneFrame,observePhoneRecording,readPhoneRecording} from '../registered-phone-recording.mjs';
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

test('原树由宿主封存，修改公开副本不能替换真身；不同 Activity 不可冒认',async t=>{
  const {binding}=testLease(t);
  const workspace=fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(),'registered-ui-')));
  t.after(()=>fs.rmSync(workspace,{recursive:true,force:true}));
  const actionName='observe',activityKey='collect';
  const xml='<hierarchy><node package="com.ss.android.ugc.aweme" class="android.widget.EditText" focused="true" text="https://v.douyin.com/abc/"/></hierarchy>';
  const file=path.join(workspace,'source.xml');fs.writeFileSync(file,xml,{mode:0o600});
  const req={binding,activityKey,actionName,format:'xml'};
  const fact=capturePhoneArtifact({...req,file,cwd:workspace});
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
