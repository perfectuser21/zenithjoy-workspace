import test from 'node:test';
import {phoneLockFixtureEnv} from './helpers/phone-lock-fixture.mjs';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,readFileSync,mkdirSync,existsSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
const require=createRequire(import.meta.url);
const input={op:'recover_single_video',line:'jinuo',run:'single_video_recovery_ab68977b_a2',decision_id:'ab68977b-2670-4a90-9d84-bdd3b25f3e04',maintenance_task_id:'1cbcc881-c52d-437a-ba11-701d849330a9',video_id:'7699316353698753663'};
async function factory(io){let exported;try{exported=require('../single-video-recovery-authority.js');}catch(e){if(e.code!=='MODULE_NOT_FOUND')throw e;}assert.equal(typeof exported?.createAuthority,'function','默认生产authority adapter尚未交付');return exported.createAuthority(io);}
test('adapter不以请求中old_native_stopped/guard_held/actor/evidence为授权',async()=>{const a=await factory({brain:async()=>{throw Error('offline');}});await assert.rejects(a.readAuthority({...input,old_native_stopped:true,guard_held:true,actor:'root',evidence_sha256:'a'.repeat(64)}),/RECOVERY_REQUEST_INVALID/);});
test('Brain超时固定错误，不传播可能敏感异常',async()=>{const a=await factory({brain:async()=>{throw Error('secret-sentinel');}});await assert.rejects(a.readAuthority(input),e=>e.message==='RECOVERY_AUTHORITY_UNAVAILABLE'&&!e.message.includes('sentinel'));});
test('canonical批准缺失时不能拿相近决定或callerJSON代替',async()=>{const a=await factory({brain:async()=>({success:true,data:[{id:'other',made_by:'user',status:'active',decision:'{}'}]})});await assert.rejects(a.readAuthority(input),/RECOVERY_DECISION_NOT_FOUND/);});
test('默认HTTP origin固定，拒绝重定向/非Brain origin与截断分页',async()=>{const a=await factory({readToken:()=> 'test-not-secret',fetch:async(url,options)=>{assert.ok(String(url).startsWith('http://localhost:5221/api/brain/'));assert.equal(options.redirect,'error');assert.equal(options.headers['X-Internal-Token'],'test-not-secret');return {ok:true,json:async()=>({success:true,data:[],has_more:true,next_cursor:'https://evil.example'})};}});await assert.rejects(a.readAuthority(input),/RECOVERY_DECISION_NOT_FOUND|RECOVERY_AUTHORITY_UNAVAILABLE/);});
const session='agent:work-commander:workflow-1cc217514f7153f5308c722757c05a3d',sid='a4e63bbb-1ce2-4feb-af1f-daa1cbd73dff';
function fixture(mode='ok'){
 const calls=[];let owner=null,central=null;const receipts={};
 const evidenceRoot='/private/tmp/openclaw-phone/evidence/legacy';
 const lockReceipt=kind=>{const acquire=kind==='acquire',eid=input.run+'-lock-'+kind,receipt=(acquire?'run_claim=recorded owner='+input.run+'\n':'')+'lock='+(acquire?'acquired':'released')+' owner='+input.run;const now=Date.now();const event={seq:1,at:new Date(now).toISOString(),at_epoch_ms:now,command:acquire?'lock-acquire-new':'lock-release-exact',requested_owner:input.run,rc:0,result:'ok',receipt,stderr:'',readback:acquire?'lock=held owner='+input.run+' age=0s stale=false reclaimable=false ttl=1800s':'lock=free',profile:'legacy',serial:'ANGYVB4402004137',readback_command:'lock-status',readback_state:acquire?'held':'free',readback_owner:acquire?input.run:null};receipts[kind]={schema:'lock_receipt_v1',evidence_id:eid,run_id:input.run,kind,events:[event],latest:event};return receipt+'\nlock_evidence_id='+eid+' lock_evidence='+evidenceRoot+'/'+eid+'.json readback_state='+(acquire?'held':'free')+'\n';};
 const records={'honor24c9-102-mmv-stop-proof.json':{},'honor24c9-102-xian-m4-stop-proof.json':{native_start_identity_readback:Array.from({length:246},(_,i)=>({pid:100+i,expected:'123:456'}))},'honor24c9-102-group-readback.json':{original_groups:[999]}};
 const brain=async(path,body)=>{calls.push({path,body});if(path==='/strategic-decisions?made_by=user&limit=100')return {success:true,data:[{id:input.decision_id,made_by:'user',status:'active',decision:'{}'}]};if(path.startsWith('/tasks/'))return {id:path.split('/').at(-1)};
  if(path==='/device-locks')return {success:true,locks:[{device_name:'ANGYVB4402004137',locked_by:mode==='otherlock'?'other':central,expires_at:central?new Date(Date.now()+300000).toISOString():null}]};
  if(path.endsWith('/acquire')){central=body.locked_by;return {acquired:true,lock:{locked_by:central}};}if(path.endsWith('/release')){assert.equal(central,body.locked_by);central=null;return {success:true};}throw Error('unexpected Brain operation');};
 const readOfficial=async(method,params)=>{calls.push({method,params});const responses={'sessions.describe':{session:{key:session,sessionId:sid,snapshotAt:mode==='stalesession'?1:Date.now(),hasActiveRun:mode==='active',activeRunIds:mode==='active'?['live']:[],status:'done',endedAt:Date.now()}},'chat.history':{sessionKey:session,sessionId:sid,pendingInputs:{total:0,items:[]}},'sessions.list':{ts:mode==='stalechildren'?1:Date.now(),hasMore:false,sessions:[]},'tools.invoke':{ok:true,toolName:'subagents',source:'core',output:{details:{status:'ok',action:'list',callerIsSubagent:false,callerSessionKey:session,requesterSessionKey:session,active:[]}}}};return responses[method];};
 const execute=async(command,args)=>{calls.push({command,args});
  const text=args.join(' ');if(command==='python3'||text.includes('python3 - ')){if(mode==='hostunknown')throw Error('host probe timed out');return {stdout:JSON.stringify({live:mode==='livepid'?[123]:[],groups:[],active:[]})};}
  assert.equal(command,'ssh');assert.equal(args.includes('xian-m4'),true);assert.match(text,/douyin-phone-adb.*--profile legacy lock-/);assert.doesNotMatch(text,/close-app|return-safe| tap |record-/);
  if(text.includes('lock-acquire-new')){owner=input.run;if(mode==='acquirelost')throw Error('ACK lost');return {stdout:lockReceipt('acquire')};}
  if(text.includes('lock-release-exact')){if(mode==='releaselost')throw Error('release unknown');assert.equal(owner,input.run);owner=null;return {stdout:lockReceipt('release')};}
  return {stdout:owner?'lock=held owner='+owner+' age=0s stale=false reclaimable=false ttl=1800s\n':'lock=free\n'};
 };
 return {io:{brain,execute,readOfficial,readLockReceipt:async({kind})=>receipts[kind],readProofs:()=>records,readManifest:()=>({source_commit:'a'.repeat(40)})},calls,state:()=>({owner,central})};
}
test('存档读回+census+本人双锁协议，release只释放本人',async()=>{const f=fixture(),a=await factory(f.io),g=await a.acquireGuard(input);const r=await g.read();assert.equal(r.old_native_stopped,true);assert.equal(r.central_owner,input.maintenance_task_id);assert.ok(f.calls.some(c=>c.command==='python3'));assert.ok(f.calls.some(c=>c.command==='ssh'&&c.args.join(' ').includes('python3 - ')));assert.equal(f.calls.filter(c=>c.method).length,8);await g.release();assert.deepEqual(f.state(),{owner:null,central:null});});
for(const mode of ['active','livepid','hostunknown','otherlock','stalesession','stalechildren'])test('默认adapter拒绝实际'+mode+'而不申请资源',async()=>{const f=fixture(mode),a=await factory(f.io);await assert.rejects(a.acquireGuard(input),/RECOVERY_/);assert.equal(f.calls.some(c=>c.path?.endsWith('/acquire')),false);});
test('领锁ACK丢失必须先读回本人锁再精确清场，不能留本机锁却释放中央锁',async()=>{const f=fixture('acquirelost'),a=await factory(f.io);await assert.rejects(a.acquireGuard(input),/RECOVERY_/);assert.deepEqual(f.state(),{owner:null,central:null});});
test('本机释放unknown时保持中央本人锁，不谎称free',async()=>{const f=fixture('releaselost'),a=await factory(f.io),g=await a.acquireGuard(input);await assert.rejects(g.release(),/RECOVERY_/);assert.equal(f.state().central,input.maintenance_task_id);});

// 真controller+真实锁回执/guard/文件，仅隔离目录与不可触设备的ADB哨兵。
// 原2256适配器只测手写单行stdout，漏掉真实run_claim前缀和evidence尾行。
test('真实controller新_a2三行acquire及两行release回执可被adapter严格验收',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'recovery-lock-receipt-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const registry=join(dir,'registry.tsv'),adb=join(dir,'no-device-adb'),root=join(dir,'phone'),evidenceRoot=join(root,'evidence','legacy');
 writeFileSync(registry,'legacy\tANGYVB4402004137\tMODEL\t1199\t2663\n');
 writeFileSync(adb,'#!/bin/sh\nprintf touched >> "'+join(dir,'adb-touched')+'"\nexit 99\n',{mode:0o755});
 const oldRun='single_video_recovery_ab68977b',oldClaim=join(root,'locks','standalone-claims','ANGYVB4402004137',oldRun);mkdirSync(join(oldClaim,'..'),{recursive:true});writeFileSync(oldClaim,oldRun+'\n');
 const python=spawnSync('sh',['-c','command -v python3'],{encoding:'utf8'}).stdout.trim();assert.ok(python);
 const env={...process.env,...phoneLockFixtureEnv(registry,root),DOUYIN_ADB_BIN:adb,DOUYIN_PYTHON_BIN:python,DOUYIN_BYPASS_REPORT:'off'};
 const outputs=[],controller=(cmd,owner)=>{const r=spawnSync('zsh',[new URL('../douyin-phone-adb',import.meta.url).pathname,'--profile','legacy',cmd,...(owner?[owner]:[])],{env,encoding:'utf8',timeout:10000});assert.equal(r.status,0,r.stderr);outputs.push({cmd,stdout:r.stdout});return {stdout:r.stdout,stderr:r.stderr};};
 const f=fixture(),execute=async(command,args,options)=>{const text=args.join(' ');if(command==='ssh'&&text.includes('douyin-phone-adb')){const m=text.match(/(lock-acquire-new|lock-release-exact|lock-status)(?: ([A-Za-z0-9_-]+))?$/);assert.ok(m,text);return controller(m[1],m[2]);}return f.io.execute(command,args,options);};
 const a=await factory({...f.io,execute,evidenceRoot,readLockReceipt:async({kind,run})=>JSON.parse(readFileSync(join(evidenceRoot,run+'-lock-'+kind+'.json'),'utf8'))});
 const q={...input};const g=await a.acquireGuard(q);
 assert.match(outputs.find(x=>x.cmd==='lock-acquire-new').stdout,new RegExp('^run_claim=recorded owner='+q.run+'\\nlock=acquired owner='+q.run+'\\nlock_evidence_id='+q.run+'-lock-acquire '));
 assert.equal((await g.read()).local_owner,q.run);await g.release();
 assert.match(outputs.find(x=>x.cmd==='lock-release-exact').stdout,new RegExp('^lock=released owner='+q.run+'\\nlock_evidence_id='+q.run+'-lock-release '));
 assert.deepEqual(f.state(),{owner:null,central:null});assert.equal(controller('lock-status').stdout,'lock=free\n');
 assert.equal(readFileSync(oldClaim,'utf8'),oldRun+'\n');assert.equal(existsSync(join(dir,'adb-touched')),false);
});
for(const [name,change] of [
 ['附加伪造行',s=>s+'foreign=accepted\n'],['重复成功行',s=>s+s.split('\n')[1]+'\n'],
 ['错误owner',s=>s.replace('lock=acquired owner='+input.run,'lock=acquired owner=other')],
 ['任意证据路径',s=>s.replace('/private/tmp/openclaw-phone/evidence/legacy','/tmp/untrusted')]
])test('acquire回执拒绝'+name+'且仅本人exact收尾',async()=>{const f=fixture(),original=f.io.execute;f.io.execute=async(c,a,o)=>{const r=await original(c,a,o);return c==='ssh'&&a.join(' ').includes('lock-acquire-new')?{...r,stdout:change(r.stdout)}:r;};const a=await factory(f.io);await assert.rejects(a.acquireGuard(input),/RECOVERY_LOCK_RECEIPT_INVALID/);assert.deepEqual(f.state(),{owner:null,central:null});assert.equal(f.calls.filter(c=>c.command==='ssh'&&c.args.join(' ').includes('lock-release-exact')).length,1);});
for(const [name,change]of [
 ['错schema',d=>d.schema='other'],['错eid',d=>d.evidence_id='other'],['错nonce',d=>d.run_id='other'],['重复事件',d=>d.events.push(d.events[0])],
 ['错误owner',d=>d.latest.requested_owner='other'],['错误command',d=>d.latest.command='lock-acquire'],['错误profile',d=>d.latest.profile='other'],['错误serial',d=>d.latest.serial='other'],
 ['非零rc',d=>d.latest.rc=2],['伪held',d=>d.latest.readback_owner='other'],['过期事件',d=>{d.latest.at_epoch_ms=1;d.latest.at=new Date(1).toISOString();}]
])test('实读controller证据拒绝'+name+'不留下本人资源',async()=>{const f=fixture(),read=f.io.readLockReceipt;f.io.readLockReceipt=async q=>{const d=await read(q);if(q.kind==='acquire')change(d);return d;};const a=await factory(f.io);await assert.rejects(a.acquireGuard(input),/RECOVERY_LOCK_RECEIPT_INVALID/);assert.deepEqual(f.state(),{owner:null,central:null});});
test('实读证据失败不传播原始异常并exact释放本人',async()=>{const f=fixture(),read=f.io.readLockReceipt;f.io.readLockReceipt=async q=>{if(q.kind==='acquire')throw Error('secret-sentinel');return read(q);};const a=await factory(f.io);await assert.rejects(a.acquireGuard(input),e=>e.message==='RECOVERY_LOCK_RECEIPT_UNKNOWN');assert.deepEqual(f.state(),{owner:null,central:null});});
test('新a2释放证据冲突保持中央本人锁而不谎称free',async()=>{const f=fixture(),read=f.io.readLockReceipt;f.io.readLockReceipt=async q=>{const d=await read(q);if(q.kind==='release')d.latest.requested_owner='other';return d;};const a=await factory(f.io),g=await a.acquireGuard(input);await assert.rejects(g.release(),/RECOVERY_LOCK_RECEIPT_INVALID/);assert.equal(f.state().central,input.maintenance_task_id);});
test('旧已消费nonce在任何资源调用前拒绝，不能复活旧claim',async()=>{const f=fixture(),a=await factory(f.io);await assert.rejects(a.acquireGuard({...input,run:'single_video_recovery_ab68977b'}),/RECOVERY_REQUEST_INVALID/);assert.equal(f.calls.length,0);});
test('证据held但独立实际lock-status易主仍拒绝，不清别主且保中央锁',async()=>{const f=fixture(),execute=f.io.execute;let acquired=false;f.io.execute=async(c,a,o)=>{const r=await execute(c,a,o);const text=a.join(' ');if(c==='ssh'&&text.includes('lock-acquire-new'))acquired=true;if(c==='ssh'&&text.endsWith('lock-status')&&acquired)return {stdout:'lock=held owner=other age=0s stale=false reclaimable=false ttl=1800s\n'};return r;};const a=await factory(f.io);await assert.rejects(a.acquireGuard(input),/RECOVERY_LOCK_ACQUIRE_UNKNOWN/);assert.equal(f.calls.some(c=>c.command==='ssh'&&c.args.join(' ').includes('lock-release-exact')),false);assert.equal(f.state().central,input.maintenance_task_id);});
test('已退役会话缺少停止证据，不发出任何设备或进程请求，也不申请新锁',async()=>{
 const f=fixture();delete f.io.readOfficial;
 const a=await factory(f.io);
 await assert.rejects(a.acquireGuard(input),/LEGACY_SESSION_FROZEN/);
 assert.equal(f.calls.some(c=>c.command||c.path?.endsWith('/acquire')),false);
});
