import test from 'node:test';
import assert from 'node:assert/strict';

const run = '102-direct';
const origin = '101-receipt';
const line = 'yuesheng';
const videoId = '1234567890123456789';
const video = {
  video_id:videoId, video_url:'https://www.douyin.com/video/'+videoId, title:'实际视频',
  judgment_status:'pending', process_status:'处理中:'+run, harvest_batch:run,
};
const scope = {
  workflow_key:'douyin_video_processing', run_tag:run, source_run:origin, line, limit:1,
  company:{company_id:'bf6a2801-dc22-4610-919a-f46f976cf116',tenant_id:'5eaa5795-3c90-48dc-a11e-4d50b763ceb2',version:34,policy_id:'current'},
};

test('正式 102 五个 Activity 契约要求的工具可通过同一轻盈 IPC 连接访问',async t=>{
  const {mkdtempSync,readFileSync,realpathSync,rmSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {createStandaloneCollectionTools}=await import('../standalone-collection-tools.mjs');
  const {callStandaloneSkillTool,serveStandaloneSkillTools}=await import('../standalone-skill-ipc.mjs');
  const frozen=JSON.parse(readFileSync(new URL('../leadgen-foundation/profiles/102.json',import.meta.url)));
  const activities=frozen.contract.activities;
  const directory=mkdtempSync(join(realpathSync(tmpdir()),'standalone-102-qualification-ipc-'));
  const tools=createStandaloneCollectionTools({
    scope,activityPlaybook:{},runDirectory:directory,
    runIdentity:{task_id:"fixture-task",run_id:"fixture-run",run_tag:run,workflow:"102"},
    readCentralLease:()=>assert.fail("读取工具清单不能查询租约"),readDeviceContext:()=>assert.fail("读取工具清单不能碰设备"),
    commentObserver:{},assertAuthority:async()=>{},
    phone:()=>assert.fail('检查工具清单不能碰设备'),
    rpc:()=>assert.fail('检查工具清单不能碰数据库'),
  });
  const ipc=await serveStandaloneSkillTools({directory,call:tools.call});
  t.after(async()=>{await ipc.close();rmSync(directory,{force:true,recursive:true});});
  const {result}=await callStandaloneSkillTool(ipc.connectionPath,'inspect',{});
  const available=new Set(['phone','business',...(result.activity_tools??[])]);
  for(const name of ['proof','qualify-prepare','qualify-submit'])assert.equal(available.has(name),false);
  assert.equal(result.phone_commands.some(command=>command.startsWith('record-')),false);
  const missing=activities.flatMap(a=>a.acceptance.document.required_host_tools.filter(tool=>!available.has(tool)).map(tool=>a.key+':'+tool));
  assert.deepEqual(missing,[],`正式 102 缺工具 ${missing.join(', ')}`);
});

test('轻盈 102 在同一个真实 IPC 连接读取本次手机原件',async t=>{
  const {mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,symlinkSync,utimesSync,writeFileSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {createStandaloneCollectionTools}=await import('../standalone-collection-tools.mjs');
  const {callStandaloneSkillTool,serveStandaloneSkillTools}=await import('../standalone-skill-ipc.mjs');
  const root=mkdtempSync(join(realpathSync(tmpdir()),'standalone-102-native-e2e-'));
  const evidenceRoot=join(root,'evidence'),runDirectory=join(root,'run'),directory=join(root,'ipc');
  for(const path of [evidenceRoot,runDirectory,directory])mkdirSync(path,{mode:0o700});
  const eid=run+'-account',source=join(evidenceRoot,eid+'.xml');
  const xml='<hierarchy><node text="fixture" /></hierarchy>';
  const account='bound-account';
  const tools=createStandaloneCollectionTools({
    scope:{...scope,expected_account:account,run_start_ts:Math.floor(Date.now()/1000)},
    activityPlaybook:{},assertAuthority:async()=>{},evidenceRoot,runDirectory,
    phone:async({command,args})=>{
      if(command!=='account-current')return {stdout:'open_app=app_foreground'};
      assert.deepEqual(args,[eid]);
      writeFileSync(source,xml,{mode:0o600,flag:'wx'});
      return {stdout:'douyin_id='+account};
    },
  });
  const ipc=await serveStandaloneSkillTools({directory,call:tools.call});
  t.after(async()=>{await ipc.close();rmSync(root,{force:true,recursive:true});});
  const call=(name,body)=>callStandaloneSkillTool(ipc.connectionPath,name,body);
  await call('phone',{command:'open-app',args:[]});
  await call('phone',{command:'account-current',args:[eid]});
  const file=eid+'.xml',stale=eid+'-stale.xml';
  writeFileSync(join(evidenceRoot,stale),xml,{mode:0o600});
  utimesSync(join(evidenceRoot,stale),1,1);
  const {result}=await call('fetch-native',{args:[file]});
  assert.equal(result.path,'native/'+file);
  assert.equal(readFileSync(join(runDirectory,result.path),'utf8'),xml);
  assert.match(result.sha256,/^[a-f0-9]{64}$/);
  assert.equal((await call('fetch-native',{args:[file]})).result.sha256,result.sha256);
  symlinkSync(source,join(evidenceRoot,eid+'-linked.xml'));
  for(const invalid of ['../'+file,run+'-never-issued.xml',eid+'-linked.xml',stale]){
    await assert.rejects(call('fetch-native',{args:[invalid]}),{code:'STANDALONE_COLLECTION_NATIVE_FILE_SCOPE'});
  }
  writeFileSync(source,'<changed/>');
  await assert.rejects(call('fetch-native',{args:[file]}),{code:'STANDALONE_COLLECTION_NATIVE_FILE_SCOPE'});
  assert.equal(readFileSync(join(runDirectory,result.path),'utf8'),xml);
});
