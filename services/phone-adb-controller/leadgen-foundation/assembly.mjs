import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {assembleActivityPgHost} from '../activity-host-pg.mjs';
import {readUpstreamHandoff} from '../activity-upstream-source.mjs';
import {assembleActivity104Host} from '../activity-host-104.mjs';
import {validateAuthorization} from '../activity-104-context.mjs';
import {hash,need,canonical} from './context.mjs';
import {relative} from './freeze.mjs';
import {businessModuleSources} from './business-module-sources.mjs';
import {lightweight101Entry,lightweight101Tool} from './profile-contract.mjs';
const HERE=path.dirname(fileURLToPath(import.meta.url));
const {validateOutreachScope}=createRequire(import.meta.url)('../leadgen-outreach-scope.js');
const ASR_TARBALLS=new Set(['cos-nodejs-sdk-v5-3.0.0.tgz','cos-fast-xml-parser-1.0.0.tgz','strnum-1.1.2.tgz'].map(n=>'_dependencies/asr-cos/tarballs/'+n));
export function sourceArchive(file){
 const doc=JSON.parse(fs.readFileSync(file));need(doc.schema==='leadgen-host-source/v1'&&doc.files,'SOURCE_ARCHIVE');
 return Object.fromEntries(Object.entries(doc.files).map(([name,item])=>{
  relative(name);need(typeof item.source==='string','SOURCE_BYTES');let bytes=item.source;
  if(item.encoding!==undefined){
   need(item.encoding==='base64'&&ASR_TARBALLS.has(name)&&item.source.length>0&&item.source.length<=6*1024*1024,'SOURCE_ENCODING');
   bytes=Buffer.from(item.source,'base64');need(bytes.toString('base64')===item.source,'SOURCE_ENCODING');
  }
  need(hash(bytes)===item.sha256,'SOURCE_DIGEST');return [name,bytes];
 }));
}
function writeSources(root,files){
 fs.mkdirSync(root,{mode:0o700});for(const [name,bytes]of Object.entries(files)){
  const file=path.join(root,relative(name));fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});fs.writeFileSync(file,bytes,{flag:'wx',mode:0o600});
 }
}
function directoryFiles(root,prefix=''){
 const result={};for(const item of fs.readdirSync(path.join(root,prefix),{withFileTypes:true})){
  const name=prefix+item.name;need(!item.isSymbolicLink(),'SOURCE_SYMLINK');
  if(item.isDirectory())Object.assign(result,directoryFiles(root,name+'/'));else result[name]=fs.readFileSync(path.join(root,name),'utf8');
 }return result;
}
function replaceRequired(text,from,to){need(text.includes(from),'SOURCE_LAYOUT');return text.replaceAll(from,to);}
function localCredentials(files,c){
 let t=files['tools.py'];
 t=replaceRequired(t,"read(H/'.credentials/zenithjoy-db.json')","read(c['credentials']['database'])");
 t=replaceRequired(t,"str(H/'.credentials/leadgen-feishu-yuesheng-live.json')","c['credentials']['feishu']");
 t=replaceRequired(t," for f in ['cecelia-internal.env','openrouter.env','dashscope.env']:e.update(envfile(H/'.credentials'/f))"," for f in [c['credentials']['brain']]+c['credentials']['provider_env_files']:e.update(envfile(f))");
 t=replaceRequired(t," e=envfile(H/'.credentials/cecelia-internal.env');token="," c=read(P/'context.json');e=envfile(c['credentials']['brain']);token=");
 if(t.includes("read(H/'.credentials/cos-delivery-source-20261117.json')"))t=t.replaceAll("read(H/'.credentials/cos-delivery-source-20261117.json')","read(c['credentials']['cos'])");
 files['tools.py']=t;
 const manifest=JSON.parse(files['activity-host-tools.json']);for(const name of Object.keys(manifest.sha256))manifest.sha256[name]=hash(files[name]);files['activity-host-tools.json']=JSON.stringify(manifest,null,2)+'\n';
}
function wireAccountVisualTools(files){
 files['tool_scope.py']=replaceRequired(files['tool_scope.py'],'def phone_args(c,activity,args):',String.raw`
GUARDED.add('account-visual-tap')
def account_visual_ids(c):
 owner=c['local_owner']
 return owner+'-account-view',owner+'-account-tap'

def account_visual_phone(c,activity,args):
 view,tap=account_visual_ids(c)
 if args[0]=='snapshot-evidence' and args[1:]==[view]:
  operation='snapshot'
 elif args[0]=='account-visual-tap':
  if len(args)!=5 or args[3:]!=[view,tap] or not all(re.fullmatch(r'[0-9]{1,5}',v) for v in args[1:3]):
   raise ValueError('ACCOUNT_VISUAL_ARGUMENTS')
  operation='tap'
 else:return None
 if activity!='preflight':raise ValueError('ACCOUNT_VISUAL_ACTIVITY_SCOPE')
 return operation

def phone_args(c,activity,args):`.trimStart());
 files['tool_scope.py']=replaceRequired(files['tool_scope.py'],' if cmd in EIDS:',
  " visual=account_visual_phone(c,activity,args)\n if cmd in EIDS and visual!='snapshot':");
 files['tools.py']=replaceRequired(files['tools.py'],'from tool_scope import phone_args',
  'from tool_scope import account_visual_ids,account_visual_phone,phone_args');
 files['tools.py']=replaceRequired(files['tools.py'],'def main():',String.raw`
def account_visual_admission(c,key,kind,args,root,identity,now,*,pending_tap=False):
 view,_=account_visual_ids(c)
 name=view+'.png'
 if kind=='fetch-native' and args==[name]:
  if key!='preflight':return 'NATIVE_FILE_SCOPE'
  operation='fetch'
 elif kind=='phone':
  operation=account_visual_phone(c,key,args)
 else:return None
 if not operation:return None

 # Called with the run receipt lock held. Use native dispatches for ordering.
 def current(receipt):
  b=receipt['binding'];data=receipt.get('result',{}).get('data')
  if b['identity']!=identity or b['activity']!=key:return False
  if pending_tap and receipt['state']=='unknown' and b['kind']=='phone' and b['args']==args:return False
  return not (isinstance(data,dict) and data.get('dispatched') is False)
 history=[read(file) for file in root.glob('*.json')]
 history=sorted((r for r in history if current(r)),key=lambda r:r['started_at'])
 phones=[r for r in history if r['binding']['kind']=='phone']
 def is_phone(receipt,command):
  return receipt['binding']['args'][0]==command
 def result(receipt,exit_code):
  value=receipt.get('result',{})
  return value if receipt['state']=='terminal' and value.get('exit_code')==exit_code else {}
 shots=[r for r in phones if r['binding']['args']==['snapshot-evidence',view]]
 if operation=='snapshot':
  if shots:return 'ACCOUNT_VISUAL_ALREADY_ATTEMPTED'
  calls=[r for r in phones if is_phone(r,'account-current')]
  if len(calls)!=1 or calls[0]!=phones[-1] or len(calls[0]['binding']['args'])!=2:
   return 'ACCOUNT_VISUAL_TRIGGER_REQUIRED'
  trigger=result(calls[0],2)
  if trigger.get('stdout','').strip()!='account_status=visual_required' or trigger.get('data',{}).get('account_status')!='visual_required':
   return 'ACCOUNT_VISUAL_TRIGGER_REQUIRED'
  return None
 if any(is_phone(r,'account-visual-tap') for r in phones):
  return 'ACCOUNT_VISUAL_ALREADY_ATTEMPTED'
 if len(shots)!=1 or shots[0]!=phones[-1] or not 0<=now-shots[0].get('ended_at',0)<=120:
  return 'ACCOUNT_VISUAL_SNAPSHOT_REQUIRED'
 shot=shots[0]
 source=pathlib.Path(c['native_root'])/name
 if result(shot,0).get('stdout','').splitlines()[:1]!=[str(source)]:
  return 'ACCOUNT_VISUAL_SNAPSHOT_REQUIRED'
 if operation=='fetch':return None

 copies=[result(r,0).get('data',{}) for r in history
         if r['binding']['kind']=='fetch-native' and r['binding']['args']==[name] and r['started_at']>=shot['ended_at']]
 if not copies:return 'ACCOUNT_VISUAL_FETCH_REQUIRED'
 data=copies[-1]
 try:
  _host.require_local_native_source(source,source.parent.resolve())
  metadata=source.stat()
  if data.get('remote_name')==name and data.get('mtime')==metadata.st_mtime and 0<=now-metadata.st_mtime<=120 and hashlib.sha256(source.read_bytes()).hexdigest()==data.get('sha256'):
   return None
 except (OSError,PreDispatchRejected):
  pass
 return 'ACCOUNT_VISUAL_FETCH_REQUIRED'

def main():`.trimStart());
 files['tools.py']=replaceRequired(files['tools.py'],
  " and not (c['assigned_workflow']=='104' and name==c['local_owner']+'-outward-ledger.jsonl'):raise ValueError('NATIVE_FILE_SCOPE')",
  " and not (c['assigned_workflow']=='104' and name==c['local_owner']+'-outward-ledger.jsonl') and not (key=='preflight' and args==[account_visual_ids(c)[0]+'.png']):raise ValueError('NATIVE_FILE_SCOPE')");
 files['tools.py']=replaceRequired(files['tools.py'],' started_at=time.time()\n if kind==\'brain\':',String.raw` started_at=time.time()
 refusal=account_visual_admission(c,key,kind,args,root,bind['identity'],started_at)
 if refusal:
  return emit_pre_dispatch_rejection(scope_rejection(refusal),action=action,binding=bind,started_at=started_at,persist=atomic)
 if kind=='brain':`);
 // Time spent checking both leases counts against the image deadline too.
 files['tools.py']=replaceRequired(files['tools.py'],"  remaining=(phone_deadline(c,key,kind,args)-time.time()*1000)/1000",String.raw`  if cmd=='account-visual-tap':
   refusal=account_visual_admission(c,key,kind,args,P/'receipts',c['tasks'][c['assigned_workflow']],time.time(),pending_tap=True)
   if refusal:raise scope_rejection(refusal)
  remaining=(phone_deadline(c,key,kind,args)-time.time()*1000)/1000`);
}
function wireManagedNativeReadback(source){
 const start=source.indexOf(' env=local_environment(c);out={};cli=');
 const end=source.indexOf(" root=pathlib.Path(c['native_root'])",start);
 need(start>=0&&end>start&&source.slice(start,end).includes("'shell','getprop','ro.serialno'"),'SOURCE_LAYOUT');
 // Leave a second for process startup and result transfer inside nativeRead's 35-second window.
 const managed=String.raw` deadline=time.monotonic()+34
 env=local_environment(c);out={};cli=c['phone_controller']
 def remaining(ceiling):
  budget=min(ceiling,deadline-time.monotonic())
  if budget<=0:raise TimeoutError('NATIVE_READBACK_DEADLINE')
  return budget
 try:
  r=run_command([cli,'--profile',c['profile'],'checker-native-readback'],capture_output=True,text=True,
                timeout=remaining(30),env={**env,'DOUYIN_CHECKER_NATIVE_READBACK':'1'})
  fields={}
  if r.returncode==0:
   for line in r.stdout.splitlines():
    key,sep,value=line.partition('=')
    if not sep or key in fields:raise ValueError('NATIVE_READBACK_FIELDS')
    fields[key]=value
   if not set(fields)<= {'profile','serial','hardware_serial','model','state','call_state','foreground'}:raise ValueError('NATIVE_READBACK_FIELDS')
   if fields.get('profile')==c['profile'] and fields.get('serial')==fields.get('hardware_serial')==c['serial'] and fields.get('model') and fields.get('state')=='device':
    if fields.get('call_state') not in {'idle','ringing','offhook','unknown'}:fields.pop('call_state',None)
    match=re.search(r'([A-Za-z][A-Za-z0-9_.]+)/',fields.get('foreground',''))
    if match:fields['foreground_package']=match.group(1)
    out['preflight']=fields
 except (OSError,ValueError,subprocess.TimeoutExpired):pass
 try:
  r=run_command([cli,'--profile',c['profile'],'lock-status'],capture_output=True,text=True,timeout=remaining(2),env=env)
  if r.returncode==0:
   out['local_lock']=dict(re.findall(r'(\w+)=([^\s]+)',r.stdout))
 except (OSError,ValueError,subprocess.TimeoutExpired):pass
`;
 return replaceRequired(source.slice(0,start)+managed+source.slice(end),"text=True,timeout=5)",
  "text=True,timeout=remaining(2))");
}
function wireEpochPhoneEnvironment(files){
 const source=String.raw`
import json,os,pathlib,stat

def epoch_phone_environment(c):
    root=pathlib.Path(c['foundation_state_root'])
    run=root/c['run_tag']
    if run.resolve()!=run or not (run/'run-definition.json').is_file():
        raise ValueError('EPOCH_RUN_PROOF_REQUIRED')
    source=pathlib.Path(c['credentials']['brain'])
    if not source.is_absolute() or source.resolve()!=source:
        raise ValueError('EPOCH_BRAIN_CREDENTIAL_PATH')
    fd=os.open(source,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    with os.fdopen(fd,'r',encoding='utf-8') as stream:
        entry=os.fstat(stream.fileno())
        if not stat.S_ISREG(entry.st_mode) or entry.st_uid!=os.getuid() or entry.st_mode&0o077 or entry.st_size>32768:
            raise ValueError('EPOCH_BRAIN_CREDENTIAL_FILE')
        values={}
        for line in stream:
            key,sep,raw=line.partition('=')
            if sep and key in ('BRAIN_INTERNAL_TOKEN','CECELIA_INTERNAL_TOKEN') and key not in values:
                raw=raw.strip()
                try: values[key]=json.loads(raw)
                except ValueError: values[key]=raw.strip("'\"")
        token=values.get('BRAIN_INTERNAL_TOKEN') or values.get('CECELIA_INTERNAL_TOKEN')
        if not isinstance(token,str) or not token or any(ch in token for ch in '\r\n\0'):
            raise ValueError('EPOCH_BRAIN_CREDENTIAL_REQUIRED')
    try:
        policy=json.loads((run/'run-definition.json').read_bytes()).get('discovery_phone_scope',{}).get('policy',{})
        managed_ui=policy.get('transport')=='tcp'
    except (OSError, ValueError, AttributeError):
        managed_ui=False
    return {'WFR_RUN_DIR':str(run),'BRAIN_INTERNAL_TOKEN':token,'DOUYIN_MANAGED_PNG_CAPTURE':'1',
            'DOUYIN_MANAGED_NATIVE_UI':'1' if managed_ui else '0'}
`;
 files['epoch_phone_environment.py']=source;
 files['local_transport.py']='from epoch_phone_environment import epoch_phone_environment\n'+replaceRequired(files['local_transport.py'],
  "return {**os.environ,'ZJ_ADB_HOST_CONFIG':p['adb_host_config'],'DOUYIN_PHONE_REGISTRY':p['phone_registry']}",
  "return {**os.environ,**epoch_phone_environment(c),'ZJ_ADB_HOST_CONFIG':p['adb_host_config'],'DOUYIN_PHONE_REGISTRY':p['phone_registry']}");
 files['tools.py']='from local_transport import local_environment\n'+files['tools.py'];
 files['tools.py']=replaceRequired(files['tools.py'],
  '  return subprocess.run(ssh(c,approved),capture_output=True,text=True,timeout=min(420,remaining))',
  `  if cmd=='open-app' and args==['open-app']:
   # Startup only establishes foreground. The Activity separately reads the account.
   result=subprocess.run(ssh(c,[*approved,'--foreground-only']),capture_output=True,text=True,env=local_environment(c),timeout=min(420,remaining))
   if result.returncode==0 and result.stdout.strip()!='open_app=app_foreground':
    return subprocess.CompletedProcess(result.args,2,result.stdout,result.stderr+'APP_FOREGROUND_UNVERIFIED\\n')
   return result
  if key=='preflight' and cmd=='account-current':
   account_args=[*approved,'--single-dump'] if len(args)==2 else approved
   result=subprocess.run(ssh(c,account_args),capture_output=True,text=True,env=local_environment(c),timeout=min(420,remaining))
   status=result.stdout.strip()
   if result.returncode==0 and status in ('account_status=visual_required','account_status=own_profile_unverified'):
    return {'exit_code':2,'stdout':result.stdout,'stderr':result.stderr,
            'data':{'account_status':status.split('=',1)[1],'account_verified':False}}
   return result
  return subprocess.run(ssh(c,approved),capture_output=True,text=True,env=local_environment(c),timeout=min(420,remaining))`);
 files['native-probe.py']=wireManagedNativeReadback(files['native-probe.py']);
 files['tool_scope.py']=replaceRequired(files['tool_scope.py'],'def phone_args(c,activity,args):',
  "def phone_args(c,activity,args):\n if args and args[0]=='checker-native-readback':raise ValueError('CHECKER_NATIVE_READBACK_SCOPE')");
 const manifest=JSON.parse(files['activity-host-tools.json']);
 for(const name of Object.keys(manifest.sha256))manifest.sha256[name]=hash(files[name]);
 files['activity-host-tools.json']=JSON.stringify(manifest,null,2)+'\n';
}
export function prepareProof(context,{initialize=false}={}){
 const file=context.verification.proof_manifest_path,identity={...context.tasks[context.assigned_workflow],workflow:context.assigned_workflow};
 if(fs.existsSync(file)){
  const s=fs.lstatSync(file);need(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&!(s.mode&0o022),'PROOF_SOURCE');
  const p=JSON.parse(fs.readFileSync(file));need(p.schema==='activity-evidence/v1'&&canonical(p.identity)===canonical(identity),'PROOF_IDENTITY');
 }else{
  need(initialize,'PROOF_MISSING');fs.writeFileSync(file,JSON.stringify({schema:'activity-evidence/v1',identity,fields:{}},null,2)+'\n',{flag:'wx',mode:0o600});
 }
}
/** Only assembles frozen source. No phone, database, model or message operation occurs here. */
export async function assembleSources({context:c,profile,contract,input,hostRoot,identity,bindingKey,initializeProof=true}){
 const workflow=c.assigned_workflow,files=sourceArchive(path.join(HERE,'sources',workflow+'.json'));
 const scriptEntry=lightweight101Entry(profile,contract.workflow);
 if(scriptEntry)need(workflow==='101'&&profile.skill_runtime.host_tools.kinds.includes(lightweight101Tool),'LIGHT101_PROFILE');
 if(workflow==='103'){
  delete c.verification.agent_score_mode;
  const scoreMode=profile.leadgen.agent_score_mode;
  if(scoreMode!==undefined){
   need(scoreMode==='activity-agent-v1','AGENT_SCORE_MODE');
   c.verification.agent_score_mode=scoreMode;
  }
 }
 for(const [name,expected]of Object.entries(profile.files).filter(([name])=>name.startsWith('services/phone-adb-controller/skills/'))){
  const bytes=fs.readFileSync(path.join(profile.cwd,name),'utf8');need(hash(bytes)===expected,'SKILL_SOURCE');files[name]=bytes;
 }
 if(workflow==='102'){
  const name='native-identity.py',bytes=fs.readFileSync(path.join(HERE,'../activity-native-identity.py'),'utf8');files[name]=bytes;
  c.verification.native_identity_reader={command:[c.python,path.join(hostRoot,name)],sha256:{[c.python]:hash(fs.readFileSync(c.python)),[path.join(hostRoot,name)]:hash(bytes)}};
 }
 const temporary=fs.mkdtempSync(path.join(path.dirname(hostRoot),'.leadgen-assembly-'));
 try{
  const base=path.join(temporary,'base');writeSources(base,files);prepareProof(c,{initialize:initializeProof});
  if(workflow==='104'){
   const target=path.join(temporary,'outreach');await assembleActivity104Host({baseRoot:base,localBaseRoot:base,targetRoot:target,context:c,
    pgHelper:{path:path.join(HERE,'../activity-host-pg.mjs'),sha256:hash(fs.readFileSync(path.join(HERE,'../activity-host-pg.mjs')))}});
   Object.assign(files,directoryFiles(target));
   files['TOOLS.txt']+='\n本正式profile由宿主固定为exact范围：outreach-scope.json为原runtime-definition读取的7字段私有文件；精确范围仅由受管宿主工具启动入口绑定，唯一原订单及来源与context.verification[104]一致，批准正文和额度由context.authorization_asset校验。禁止Agent改环境、切company_queue或另选订单；不因Skill的一般示例扩充宿主工具权限。prepared或未知结果仍仅原动作读回，不另用text-input/tap-evidence补发。\n';
  }else{
   const target=path.join(temporary,'pg');need(c.verification.pg_deployment,'PG_DEPLOYMENT_REQUIRED');
   const pg=await assembleActivityPgHost({baseRoot:base,targetRoot:target,runtimeRoot:c.runtime_root,sourceCommit:c.source_commit,
    expectedSource:c.verification.runtime_sha256,expectedDeployment:c.verification.pg_deployment,workflow,checkerMode:'agent'});
   need(canonical(pg.pg)===canonical(c.verification.pg),'PG_CONTEXT_CHANGED');Object.assign(files,directoryFiles(target));
   const input=path.join(temporary,'context.json');fs.writeFileSync(input,JSON.stringify(c),{mode:0o600});
   const typed=path.join(temporary,'typed');const argv=[path.join(HERE,'../activity-host-tools.py'),base,typed,...(workflow==='101'?[]:[input])];
   const result=spawnSync(c.python,argv,{encoding:'utf8',timeout:15000,maxBuffer:1024*1024,env:{PATH:process.env.PATH,HOME:process.env.HOME,PYTHONDONTWRITEBYTECODE:'1'}});
   need(result.status===0,'TYPED_ASSEMBLY');Object.assign(files,directoryFiles(typed));
   if(scriptEntry){
    const blocked=" if c['assigned_workflow']=='101' and activity=='collect_videos' and args[0] in {'search-video-tab','search-video-cards'}:raise ValueError('DISCOVERY_VISUAL_OPERATION_REQUIRED')\n";
    files['tool_scope.py']=replaceRequired(files['tool_scope.py'],blocked,
     ' import os\n'+blocked.replace("and args[0] in","and os.environ.get('LEADGEN_LIGHT101_HOST_CALL')!='1' and args[0] in"));
   }
   localCredentials(files,c);
   if(workflow==='102')for(const [name,bytes]of Object.entries(sourceArchive(path.join(HERE,'sources/asr.json'))))files['asr-runtime/'+name]=bytes;
  }
  const managedAccountVisual=c.adb_epoch!==undefined&&c.transport==='local'&&profile.skill_runtime.activities.preflight?.skill===
   'services/phone-adb-controller/skills/douyin-leadgen-activity-102-preflight/SKILL.md';
  if(managedAccountVisual)wireAccountVisualTools(files);
  if(c.adb_epoch!==undefined)wireEpochPhoneEnvironment(files);
  if(workflow!=='104'){
   Object.assign(files,businessModuleSources(c));
   files['business.mjs']=replaceRequired(files['business.mjs'],"createRequire(path.join(c.runtime_root,'package.json'))","createRequire(path.join(root,'business-runtime/package.json'))");
  }
  if(workflow==='103'){
   files['business.mjs']=replaceRequired(files['business.mjs'],
    " const result=await require('./leadgen-queue.js').queueRequest(pool,input,{sourceCommit:c.source_commit,execution});",
    ` const scope={sourceCommit:c.source_commit,execution};
 if(['score_input','score_submit'].includes(input.op))
  scope.agentScoreIdentity=JSON.parse(process.env.ZJ_103_AGENT_SCORE_IDENTITY??'null');
 const result=await require('./leadgen-queue.js').queueRequest(pool,input,scope);`);
  }
  if(workflow==='102'){
   const baseOptions='{sourceCommit:c.source_commit,execution}';
   const qualificationOptions="{sourceCommit:c.source_commit,execution,qualificationResultReadback:stage==='102'&&input.op==='inspect_videos'&&process.argv[2]==='--qualification-result-readback'}";
   files['business.mjs']=replaceRequired(files['business.mjs'],baseOptions,qualificationOptions);
   const file='collection-evidence/runtime-deps.mjs',legacy="path.join(profileRoot,'skills/douyin-leadgen-commander/scripts/native_artifacts.py')";
   need(files[file].split(legacy).length===2,'NATIVE_IDENTITY_LAYOUT');
   files[file]=files[file].replace(legacy,"path.join(profileRoot,'native-identity.py')").replace('c.verification.artifact_checker','c.verification.native_identity_reader');
   const scope=c.verification['102'];
   const handoff=readUpstreamHandoff(c);
   const claim={op:'claim_videos',video_ids:scope.video_ids,limit:c.max_candidates,config_required:true,source_run:null,
    line:c.line,run:c.run_tag};
   files['checker-input/upstream.json']=JSON.stringify({handoff,claim},null,2)+'\n';
  }
  files['agent-tools.txt']=files['TOOLS.txt']+'\n交付协议：最终只输出一个 JSON 对象，成功提案必须包含顶层 `outputs`。\n'
   +'`outputs` 的键是合同声明的对象类型，值按 cardinality 提交单对象或数组；字段使用当前合同中的原名。把已核实的字段放进对象，禁止只写在提案顶层、解释文字或 metrics。\n'
   +'按工具实际回执填写 `evidence`：列出本次真实文件的相对路径及其用途，例如从工具响应 receipt 得到的 receipts/ 实际文件名。不要猜测路径或用旧运行证据；外部原件说明实际工具和证据标识。交付不齐时如实报告，独立 Checker 仍逐项核验。\n'
   +'收尾若契约需要本轮桌面截图，归位后、释放设备资源前，使用已注册的 snapshot-evidence 生成以本轮 run_tag 加连字符开头的原图，再用 fetch-native 归档到 native。用工具实际返回的路径交件。\n';
  if(c.adb_epoch!==undefined&&workflow!=='103'){
   files['agent-tools.txt']=files['agent-tools.txt'].replace(
    'account-current必须是最后一次设备操作，返回成功后',
    '最后一次设备操作是成功的 account-current，随后');
   files['agent-tools.txt']+='\n预检先拿租约：先用 Brain 确认冻结硬件编号的中央锁并为本轮领取，然后为 context.local_owner 执行 lock-acquire-new，确认两把锁都归本轮后再执行手机 preflight、读取前台或检查原生账号。开工检查使用冻结设备绑定。\n';
   if(managedAccountVisual)files['agent-tools.txt']+='预检首次 account-current 只填本轮 EID，宿主追加受管读取模式。仅在调用终态明确返回 visual_required 且当前 Activity Skill 声明视觉分支时，使用 snapshot-evidence <local_owner>-account-view 并以 fetch-native 读取该次回执里的 PNG 文件名。看清当前本人入口后仅用 account-visual-tap X Y <local_owner>-account-view <local_owner>-account-tap 一次，再用 account-current EID --verify-own-profile 只读复核。取图、读图和点击用同一真实原件，截图完成后 120 秒内且期间没有其他设备动作。原图不可见、超时、终态未知或 own_profile_unverified 时，按原合同提交实际原因。\n';
  }
  if(workflow==='101')files['agent-tools.txt']+='\n本101冻结业务工具支持以下只读参数。discover_readback 加 include_handoff:true，返回该VID的真实持久 handoff（含comment_count和完整discovery_metrics）。'
   +'inspect_videos 加 include_discovery_protection:true，只读同一已取链VID的原前后保护字段、转写SHA256与 discovery_metrics_observed_at。保留原生 null，省略缺失不等于0。\n'
   +'invoke 返回 state=terminal、exit_code=0 和实际 evidence_ref 时，保留结果与回执名。在同一101宿主内，该 evidence_ref 的实际文件名对应独立Checker可读的 receipts/ 文件。'
   +'搜索入口、视频页签、筛选和卡片均按各自调用实际返回的文件名引用。执行Agent不必重新读取原回执，也不为补引用重做搜索、筛选或写入。'
   +'按已返回的真实证据和合同判断完成状态，已有视频的本轮观测写入和读回也可以完成；是否新增单独据原写入回执计数。\n'
   +'run.progress 是独立Checker的只读核对入口；执行Agent根据本轮收尾工具结果交付Run状态，不要求提前读取该活动或Workflow的验收终态。\n';
  if(workflow==='102')files['agent-tools.txt']+='\n判重原始来源和本 run 普通认领范围已经冻结到 checker-input/upstream.json。读取该文件和当前数据库事实；其中 claim 是开工输入，不是已认领的回执。\n'
   +'qualification 在已完成主判后通过 business 的 inspect_videos 查询本轮已认领的同一 VID，真实返回 judgment_status、judgment_reason、transcript。\n'
   +'将三字段填进 outputs.Video 并引用实际工具返回的读回回执。仅补读回和交付，不重复录制、ASR 或主判。\n';
  delete c.checker_media_tool;
  const probe=['/opt/homebrew/bin/ffprobe','/usr/bin/ffprobe'].find(p=>fs.existsSync(p));
  if(probe){const executable=fs.realpathSync(probe);c.checker_media_tool={path:executable,sha256:hash(fs.readFileSync(executable))};}
  files['context.json']=JSON.stringify(c,null,2)+'\n';
  for(const name of ['checker-facts.mjs','checker-facts-runtime.mjs','checker-file-facts.mjs'])files[name]=fs.readFileSync(path.join(HERE,name),'utf8');
  const authority="const contextFile=new URL('./context.json',import.meta.url).pathname,contextSha256="+JSON.stringify(hash(files['context.json']))+";\n";
  const ledgerModule=pathToFileURL(path.join(profile.runtimeRoot,'src/orchestrator/commander-usage-ledger.js')).href;
  // The kernel ledger is outside the mutable evidence roots offered to the Checker.
  const boundLedger=path.join(profile.cwd,relative(profile.skill_runtime.control_dir),identity.run_id,'ledger');
  files['checker-facts-entry.mjs']="import {serveFacts} from './checker-facts.mjs';\n"+authority+
   `const readLedger=async identity=>{const {readRunLedger}=await import(${JSON.stringify(ledgerModule)});return readRunLedger({directory:${JSON.stringify(boundLedger)},identity});};\n`+
   "await serveFacts({contextFile,contextSha256,readLedger});\n";
  if(workflow==='102'&&profile.skill_runtime.activities.collection.stop_checker){
   files['collection-stop.mjs']=fs.readFileSync(path.join(HERE,'collection-stop.mjs'),'utf8');
   files['collection-stop-entry.mjs']="import fs from 'node:fs';import {attestCollectionStopped} from './collection-stop.mjs';import {factDependencies,readFrozenContext} from './checker-facts-runtime.mjs';\n"+authority+
    "const context=readFrozenContext(contextFile,contextSha256);const request=JSON.parse(fs.readFileSync(0,'utf8'));console.log(JSON.stringify(await attestCollectionStopped(request,context,factDependencies)));\n";
  }
  for(const [name,operation,args]of [['native-inspect.mjs','native.read',{}],['collection-readback.mjs','pg.rows',{relation:'comments'}]]){
   files[name]="import fs from 'node:fs';import {readFacts} from './checker-facts.mjs';import {factDependencies,readFrozenContext} from './checker-facts-runtime.mjs';\n"+authority+
    "const c=readFrozenContext(contextFile,contextSha256),input=JSON.parse(fs.readFileSync(0,'utf8')),t=c.tasks[c.assigned_workflow];const r=await readFacts({identity:t,nonce:'executor-fact-read',context:input,operation:"+JSON.stringify(operation)+",args:"+JSON.stringify(args)+"},{...factDependencies,readAuthority:async()=>c});console.log(JSON.stringify(r));if(r.status!=='available')process.exitCode=2;\n";
  }
  for(const directory of ['native','receipts','qualification-receipts','collection-evidence-receipts','outreach-receipts'])files[directory+'/.keep']='';
  files['checker-input/contract.json']=JSON.stringify(contract,null,2)+'\n';
  const evidence={binding:identity,binding_key:bindingKey,tasks:c.tasks,line:c.line,company_id:c.company_id,tenant_id:c.tenant_id,
   profile:c.profile,host:c.host,serial:c.serial,adb_serial:c.adb_serial,expected_sender_id:c.sender_id??c.account,
   business_deadline_ms:c.business_deadline_ms,cleanup_deadline_ms:c.cleanup_deadline_ms};
  if(workflow==='104'){
   const approved=validateAuthorization(c);
   const fields=['root_task_id','decision_id','company_id','tenant_id','sender_id','record_id','comment_id','lead_id','message_sha256','max_new_recipients','max_send_attempts','test_execution_daily_cap'];
   evidence.approved_send={asset_sha256:c.authorization_asset.sha256,...Object.fromEntries(fields.map(key=>[key,approved[key]]))};
  }
  files['checker-input/identity.json']=JSON.stringify(evidence,null,2)+'\n';
  if(workflow==='101'){
   const request={task_id:identity.task_id,run_id:identity.run_id,line:c.line,...input};
   files['checker-input/input.json']=canonical(request)+'\n';
  }
  const kernel=path.join(profile.runtimeRoot,'scripts/commander-workflow/skill-worker.mjs');
  let exactEnv=c.adb_epoch===undefined?{}:{WFR_RUN_DIR:path.join(c.foundation_state_root,c.run_tag)};
  if(workflow==='104'){
   const s=c.verification['104'],scope={record_id:s.record_id,comment_id:s.comment_id,company_id:c.company_id,source_run:s.source_102_run,mark_run:s.source_103_run,target_douyin_id:s.target_douyin_id,line_key:c.line};
   validateOutreachScope({schema_version:1,...scope,run_tag:c.tasks['104'].run_tag,profile:c.profile,serial:c.serial});
   files['outreach-scope.json']=JSON.stringify(scope,null,2)+'\n';
   exactEnv={...exactEnv,LEADGEN_OUTREACH_MODE:'exact',LEADGEN_OUTREACH_SCOPE_FILE:path.join(hostRoot,'outreach-scope.json'),WF_BRAIN_WORKFLOW:'douyin_lead_outreach',WFR_TAG:c.tasks['104'].run_tag,P:c.profile,SERIAL:c.serial,LEADGEN_LINE:c.line};
  }
  const worker='await import('+JSON.stringify(pathToFileURL(kernel).href)+');\n';
  files['worker.mjs']=worker;
  for(const entry of profile.leadgen.worker_entries??[])files[relative(entry)]=worker;
  let lightweightDispatch='';
  if(scriptEntry){
   const source=pathToFileURL(path.join(profile.cwd,scriptEntry)).href;
   lightweightDispatch="if(process.argv[2]==="+JSON.stringify(lightweight101Tool)+"){const {runLightweight101HostTool}=await import("+
    JSON.stringify(source)+");const result=await runLightweight101HostTool(root,process.argv.slice(3));console.log(JSON.stringify(result));process.exit(result.result.exit_code);}";
   lightweightDispatch+="if(process.env.COMMANDER_ACTIVITY_KEY==='collect_videos'&&process.env.LEADGEN_LIGHT101_HOST_CALL!=='1'){"+
    "console.log(JSON.stringify({state:'terminal',result:{exit_code:2,error:'LIGHT101_SCRIPT_REQUIRED',data:{phase:'pre_dispatch',dispatched:false}}}));process.exit(2);}";
   files['agent-tools.txt']+='\n此 101 独立运行方式的 collect_videos 请调用工具 '+lightweight101Tool+
    ' 一次，action_name 设为 light101，args 为空。只把本次确认并可读回的交付对象和原件引用提交给独立 Checker。脚本拒绝或未知时报告原因，不要改名重做。\n';
  }
  files['invoke.mjs']="import fs from 'node:fs';import {spawnSync} from 'node:child_process';import {fileURLToPath} from 'node:url';import path from 'node:path';const root=path.dirname(fileURLToPath(import.meta.url)),c=JSON.parse(fs.readFileSync(path.join(root,'context.json')));"+lightweightDispatch+"const r=spawnSync(c.python,[path.join(root,'tools.py'),...process.argv.slice(2)],{stdio:'inherit',env:{...process.env,..."+JSON.stringify(exactEnv)+"}});process.exit(r.status??1);\n";
  const hostTools = profile.skill_runtime.host_tools;
  if (hostTools?.kinds?.some(kind => kind === 'qualify-prepare' || kind === 'qualify-submit')) {
   const {deriveQualificationAgentHost} = await import('../qualification-agent-candidate.mjs');
   const decisionSource = 'services/phone-adb-controller/qualification-agent-decision.mjs';
   const expected = Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, hash(bytes)]));
   return deriveQualificationAgentHost({
    files, expected, frozenContract: contract,
    candidateSource: fs.readFileSync(path.join(profile.cwd, decisionSource), 'utf8'),
    candidateSha256: profile.files[decisionSource], hostTools,
   }).files;
  }
  return files;
 }finally{fs.rmSync(temporary,{recursive:true,force:true});}
}
