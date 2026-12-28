import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {mkdirSync,mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../../../../',import.meta.url));
const id='aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
async function smoke(t,file,handler,extra={}) {
  const dir=mkdtempSync(join(tmpdir(),'current-api-smoke-'));
  writeFileSync(join(dir,'psql'),'#!/bin/sh\ncase "$*" in *string_agg*) printf "%s\\n" "${FIXTURE_INVALIDATE_DB_STATE:-burner:needs_rebind,control:active,primary:active}";; *) printf "%s\\n" "'+id+'";; esac\n',{mode:0o755});
  let cwd=root;
  if(file==='burner-session-health-smoke.sh'){
    // HTTP 与 psql 都使用本地替身。会话也在本用例的独立目录中创建，避免连接实际数据库。
    cwd=dir;
    const utils=join(dir,'apps/api/test-utils');
    mkdirSync(utils,{recursive:true});
    writeFileSync(join(utils,'smoke-session.cjs'), `
      if(process.argv[2]!==process.env.API_BASE || process.argv[4]!=='${id}' ||
         !/^ou_burner_smoke_[0-9]+$/.test(process.argv[3])) process.exit(1);
      process.stdout.write('Cookie: fixture=burner-owner\\n');
    `);
  }
  const calls=[],server=createServer(async(req,res)=>{let body='';for await(const part of req)body+=part;calls.push({method:req.method,url:req.url,body});const [status,data,headers={}]=handler(req,body,server.address().port);res.writeHead(status,{'content-type':'application/json',...headers});res.end(Buffer.isBuffer(data)?data:JSON.stringify(data));});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(()=>{server.close();rmSync(dir,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+server.address().port;
  return await new Promise((resolve,reject)=>{
    const child=spawn('bash',[join(root,'.github/workflows/scripts/smoke',file)],{cwd,env:{...process.env,PATH:dir+':'+process.env.PATH,HOME:dir,APPDATA:dir,API_BASE:base,API_URL:base,SMOKE_API_BASE:base,API_PORT:String(server.address().port),ZENITHJOY_INTERNAL_TOKEN:'fixture-internal',SMOKE_SCRATCH_API:'1',...extra}});
    let output='';child.stdout.on('data',d=>output+=d);child.stderr.on('data',d=>output+=d);child.on('error',reject);
    const timer=setTimeout(()=>{child.kill('SIGKILL');reject(Error(output));},15000);
    child.on('close',status=>{clearTimeout(timer);resolve({status,output,calls});});
  });
}
function license(req,body) {
  if(req.method==='GET')return req.headers['x-feishu-user-id']?[200,{license:null}]:[401,{}];
  if(req.method==='POST')return req.headers['x-feishu-user-id']?.includes('admin')?[200,{license_key:'fixture-license'}]:[403,{}];
  return [200,{status:'revoked'}];
}
test('license issuance missing a usable id cannot skip revocation and pass',async t=>{
  const r=await smoke(t,'dashboard-license-smoke.sh',license);assert.notEqual(r.status,0,r.output);
});
test('onboarding must establish a session and cannot pass the unauthenticated branch alone',async t=>{
  const r=await smoke(t,'android-onboarding-smoke.sh',req=>req.url.includes('/auth/')?[503,{}]:[401,{code:'UNAUTHORIZED'}],{TEST_SESSION_COOKIE:''});assert.notEqual(r.status,0,r.output);
});
test('CRM view preferences rejects authentication failures rather than calling them functional',async t=>{
  const r=await smoke(t,'line04-crm-view-prefs-smoke.sh',()=>[401,{}]);assert.notEqual(r.status,0,r.output);
});
test('license positive flow requires the actual created id to be revoked',async t=>{
  const r=await smoke(t,'dashboard-license-smoke.sh',(req,body)=>{
    if(req.method==='POST'&&req.headers['x-feishu-user-id']?.includes('admin'))return [200,{success:true,data:{id,license_key:'fixture-key'}}];
    if(req.method==='DELETE')return [200,{success:true,data:{id,status:'revoked'}}];
    return license(req,body);
  });assert.equal(r.status,0,r.output);assert.ok(r.calls.some(c=>c.method==='DELETE'&&c.url.endsWith(id)));
});
for(const bad of ['wrong-revocation-id','empty-license-key'])test('license rejects '+bad,async t=>{
  const r=await smoke(t,'dashboard-license-smoke.sh',(req,body)=>{
    if(req.method==='POST'&&req.headers['x-feishu-user-id']?.includes('admin'))return [200,{success:true,data:{id,license_key:bad==='empty-license-key'?'':'fixture-key'}}];
    if(req.method==='DELETE')return [200,{success:true,data:{id:'wrong-id',status:'revoked'}}];
    return license(req,body);
  });assert.notEqual(r.status,0,r.output);
});
function onboarding(mode){return (req,body,port)=>{
  if(req.url.includes('/auth/sign-up'))return [200,{user:{id:'fixture-user'}},{'set-cookie':'session=fixture; Path=/'}];
  if(req.url.endsWith('.apk'))return [200,mode==='html'?Buffer.from('<html>login</html>'):Buffer.from([0x50,0x4b,3,4,0,0])];
  if(!req.headers.cookie)return [401,{code:'UNAUTHORIZED'}];
  if(mode==='auth-denied')return [401,{code:'UNAUTHORIZED'}];
  return [200,{apk_url:`http://127.0.0.1:${port}/install-pack/android/zenithjoy-agent.apk`,license_key:'',deeplink:'zenithjoy://bind?api=wss%3A%2F%2Ffixture.example%2Fagent-ws'}];
};}
test('onboarding creates its own session and validates downloaded APK bytes',async t=>{
  const r=await smoke(t,'android-onboarding-smoke.sh',onboarding('good'),{TEST_SESSION_COOKIE:''});assert.equal(r.status,0,r.output);assert.ok(r.calls.some(c=>c.url.includes('/sign-up/email')));assert.ok(r.calls.some(c=>c.url.endsWith('.apk')));
});
for(const mode of ['auth-denied','html'])test('onboarding rejects '+mode,async t=>{
  const r=await smoke(t,'android-onboarding-smoke.sh',onboarding(mode),{TEST_SESSION_COOKIE:''});assert.notEqual(r.status,0,r.output);
});
function preferences(mode){let prefs;return (req,body)=>{
  if(req.method==='GET'&&!req.url.includes('?'))return [400,{error:{code:'CS_WECHAT_ID_REQUIRED'}}];
  if(req.method==='PUT'){
    const data=JSON.parse(body);if(!data.prefs)return [400,{error:{code:'PREFS_REQUIRED'}}];
    if(mode==='auth-denied')return [403,{}];
    if(mode!=='lost-write')prefs=data.prefs;
    return [200,{success:true,data:null}];
  }
  return [200,{success:true,data:{prefs:prefs??null}}];
};}
test('CRM view preferences requires a successful write and exact readback',async t=>{
  const r=await smoke(t,'line04-crm-view-prefs-smoke.sh',preferences('good'));assert.equal(r.status,0,r.output);
});
for(const mode of ['auth-denied','lost-write'])test('CRM preferences rejects '+mode,async t=>{
  const r=await smoke(t,'line04-crm-view-prefs-smoke.sh',preferences(mode));assert.notEqual(r.status,0,r.output);
});
for(const file of ['dashboard-license-smoke.sh','android-onboarding-smoke.sh','line04-crm-view-prefs-smoke.sh','burner-session-health-smoke.sh']) {
  test(file+' requires explicit disposable CI authorization before HTTP',async t=>{
    const r=await smoke(t,file,()=>[500,{}],{SMOKE_SCRATCH_API:''});assert.notEqual(r.status,0,r.output);assert.equal(r.calls.length,0);
  });
  test(file+' rejects non-loopback API before HTTP',async t=>{
    const r=await smoke(t,file,()=>[500,{}],{API_BASE:'https://example.invalid',SMOKE_API_BASE:'https://example.invalid'});assert.notEqual(r.status,0,r.output);assert.equal(r.calls.length,0);
  });
}
function invalidate(req,body){
  if(req.headers.cookie!=='fixture=burner-owner' || JSON.parse(body).agent_id!==id)
    return [401,{error:{code:'NO_TENANT_FOR_AGENT_CONTEXT'}}];
  return [200,{success:true,data:{invalidated:1,reason:'DOUYIN_SESSION_EXPIRED'}}];
}
test('burner invalidation rejects a server accepting the forged tenant header',async t=>{
  const r=await smoke(t,'burner-session-health-smoke.sh',(req,body)=>
    req.headers['x-tenant-id']===id ? [200,{success:true}] : invalidate(req,body));
  assert.notEqual(r.status,0,r.output);
  assert.match(r.output,/forged tenant invalidation HTTP 200/);
});
test('burner invalidation requires success and exact DB scope readback',async t=>{
  const r=await smoke(t,'burner-session-health-smoke.sh',invalidate);assert.equal(r.status,0,r.output);
  assert.equal(r.calls.length,3);
  assert.deepEqual(r.calls.map(c=>JSON.parse(c.body).agent_id),[undefined,id,id]);
});
test('burner invalidation cannot accept repeated unauthorized HTTP responses',async t=>{
  const r=await smoke(t,'burner-session-health-smoke.sh',()=>[401,{error:{code:'NO_TENANT_FOR_AGENT_CONTEXT'}}]);assert.notEqual(r.status,0,r.output);
  assert.match(r.output,/FAIL: invalidation HTTP 401/);
});
test('burner invalidation cannot pass a lost write or changed primary/control',async t=>{
  const r=await smoke(t,'burner-session-health-smoke.sh',invalidate,{FIXTURE_INVALIDATE_DB_STATE:'burner:active,control:active,primary:active'});assert.notEqual(r.status,0,r.output);
  assert.match(r.output,/invalidation scope\/readback/);
});
function video(req){
  if(req.url.endsWith('/history'))return [200,{data:[],total:0}];
  if(req.url.endsWith('/active'))return [200,[]];
  if(req.url.endsWith('/upload'))return [400,{error:'video file is required'}];
  return [500,{error:{code:'TOAPI_ERROR'}}];
}
test('AI video smoke checks deterministic reads/upload without issuing paid generation',async t=>{
  const r=await smoke(t,'ai-video-smoke.sh',video);assert.equal(r.status,0,r.output);assert.ok(!r.calls.some(c=>c.url.includes('/generate')));
});
for(const mode of ['bad-history','upload-auth-denied'])test('AI video smoke rejects '+mode,async t=>{
  const r=await smoke(t,'ai-video-smoke.sh',req=>mode==='bad-history'&&req.url.endsWith('/history')?[200,{data:{},total:0}]:mode==='upload-auth-denied'&&req.url.endsWith('/upload')?[401,{}]:video(req));assert.notEqual(r.status,0,r.output);
});
// Keep the API response contract isolated from Windows execution and any real API.
const installer='../manual/installer-env-reset-smoke.sh';
test('installer API smoke rejects server 500 instead of skipping it as a pass',async t=>{
  const r=await smoke(t,installer,()=>[500,{ok:false}]);assert.notEqual(r.status,0,r.output);assert.ok(r.calls.length>0);
});
test('installer without an explicit API runs files-only and never probes localhost',async t=>{
  const r=await smoke(t,installer,()=>[500,{}],{API_BASE:'',API_URL:''});assert.equal(r.status,0,r.output);assert.equal(r.calls.length,0);assert.match(r.output,/API_MODE=files-only/);assert.doesNotMatch(r.output,/A-10.*write triggered/);
});
for(const status of [200,202])test('installer validates exact recorded state for HTTP '+status,async t=>{
  const r=await smoke(t,installer,()=>[status,{ok:true,success:true,recorded:status===200}]);assert.equal(r.status,0,r.output);assert.match(r.output,/API_MODE=files\+api/);assert.equal(r.calls.length,1);
});
test('installer rejects a successful status with mismatched recorded body',async t=>{
  const r=await smoke(t,installer,()=>[200,{ok:true,success:true,recorded:false}]);assert.notEqual(r.status,0,r.output);
});
