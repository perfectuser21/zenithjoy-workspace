import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
const root=new URL('../',import.meta.url).pathname;
const setup=`import os,json,tempfile,pathlib,hashlib,importlib.util,shutil,socket,stat\nSOURCE=pathlib.Path(${JSON.stringify(root)})\ndef load(root,name):\n spec=importlib.util.spec_from_file_location(name.replace('-','_'),root/(name+'.py'));mod=importlib.util.module_from_spec(spec);spec.loader.exec_module(mod);return mod\ndef rejected(fn,code):\n try: fn()\n except (ValueError,RuntimeError,OSError) as e: assert code in str(e),str(e)\n else: raise AssertionError('expected '+code)\ndef fixture(d):\n r=pathlib.Path(d).resolve();(r/'config').mkdir();binary=r/'adb';binary.write_text('fixture fixed adb bytes');binary.chmod(0o700)\n sock=socket.socket();sock.bind(('127.0.0.1',0));port=sock.getsockname()[1];sock.close()\n p={'schema_version':2,'instance_id':'fixture-epoch','host_id':'mmv','transport':'tcp','endpoint':'tcp:127.0.0.1:'+str(port),'forbidden_ports':[],'adb_bin':str(binary),'adb_realpath':str(binary),'adb_sha256':hashlib.sha256(binary.read_bytes()).hexdigest()}\n policy=r/'policy.json';policy.write_text(json.dumps(p));policy.chmod(0o600)\n node=r/'node';node.write_text('fixed verifier bytes');node.chmod(0o700);(r/'device-epoch-fence-review.mjs').write_text('// fixed verifier fixture')\n registry={'schema_version':1,'startup_verifier':{'module':'device-epoch-fence-review.mjs','node':{'path':str(node),'sha256':hashlib.sha256(node.read_bytes()).hexdigest()}},'instances':[{'instance_id':p['instance_id'],'kind':'managed','policy_path':str(policy),'policy':p,'coexists_with':['legacy-external']},{'instance_id':'legacy-external','kind':'external_existing','policy_path':'/fixed/legacy.json','policy':{**{k:v for k,v in p.items() if k!='instance_id'},'schema_version':1,'endpoint':'tcp:127.0.0.1:5041'},'coexists_with':['fixture-epoch']}]}\n for f in ['adb-host-service.py','adb-existing-route.py','adb-host-instance-policy.py','adb-managed-client.py']:\n  if (SOURCE/f).exists():shutil.copyfile(SOURCE/f,r/f)\n (r/'config/adb-host-instances.json').write_text(json.dumps(registry))\n files=[{'path':'services/phone-adb-controller/'+str(f.relative_to(r)),'deployed_path':str(f.relative_to(r)),'content_sha256':hashlib.sha256(f.read_bytes()).hexdigest()} for f in r.rglob('*') if f.is_file() and f!=policy and f!=binary]\n (r/'deployment-manifest.json').write_text(json.dumps({'source_repo':'perfectuser21/zenithjoy-workspace','source_commit':'a'*40,'target':'mmv','files':files}))\n return r,p,policy\n`;
function py(body){const r=spawnSync('python3',['-c',setup+body],{env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'},encoding:'utf8',timeout:10000});assert.equal(r.status,0,r.stderr||r.stdout);}
test('schema2显式instance仅接纳受审registry固定路径/字节，缺registry或漂移不回退schema1',()=>py(`with tempfile.TemporaryDirectory() as d:\n r,p,path=fixture(d);s=load(r,'adb-host-service');v=s.load_policy(str(path));assert v['instance_id']=='fixture-epoch' and v['port']==int(p['endpoint'].split(':')[-1])\n changed={**p,'instance_id':'other'};path.write_text(json.dumps(changed));rejected(lambda:s.load_policy(str(path)),'INSTANCE')\n path.write_text(json.dumps(p));(r/'config/adb-host-instances.json').write_text('{}');rejected(lambda:s.load_policy(str(path)),'INSTANCE')\n`));
test('schema2服务持global共享+instance独占+port独占，换id或端口不能绕锁，schema1全局独占仍拒新模式',()=>py(`with tempfile.TemporaryDirectory() as d:\n r,p,path=fixture(d);s=load(r,'adb-host-service');p=s.load_policy(str(path));base=r/'locks';base.mkdir(mode=0o700)\n with s.instance_service_locks(base,p):\n  rejected(lambda:s.instance_service_locks(base,p).__enter__(),'LOCKED')\n  rejected(lambda:s.instance_service_locks(base,{**p,'instance_id':'different'}).__enter__(),'LOCKED')\n  rejected(lambda:s.instance_service_locks(base,{**p,'port':p['port']+1}).__enter__(),'LOCKED')\n  rejected(lambda:s.service_lock(str(base/'adb-host.lock')).__enter__(),'LOCKED')\n with s.service_lock(str(base/'adb-host.lock')):rejected(lambda:s.instance_service_locks(base,p).__enter__(),'LOCKED')\n assert (base/('adb-host.instance-'+p['instance_id']+'.lock')).exists()\n assert (base/('adb-host.port-'+str(p['port'])+'.lock')).exists()\n`));
test('schema2只probe自身endpoint、不扫描旧port；固定binary loopback server命令不含connect或-a',()=>py(`with tempfile.TemporaryDirectory() as d:\n r,p,path=fixture(d);s=load(r,'adb-host-service');p=s.load_policy(str(path));s.validate_host(p,'r10-7',501)\n calls=[];s.ensure_absent(p,lambda port,*a:calls.append(port) or None);assert calls==[p['port']]\n assert s.foreground_command(p)==[p['adb_realpath'],'-L','tcp:'+str(p['port']),'server','nodaemon']\n rejected(lambda:s.validate_host({**p,'endpoint':'tcp:0.0.0.0:'+str(p['port'])},'r10-7',501),'INSTANCE')\n (r/'adb').write_text('tampered');rejected(lambda:s.foreground_command(p),'INSTANCE')\n`));

test('startup只消费固定Node只读验证单JSON；缺receipt、假授权、污染源码/Node均拒绝',()=>py(`with tempfile.TemporaryDirectory() as d:
 r,p,path=fixture(d);s=load(r,'adb-host-service');p=s.load_policy(str(path));i=s.route.instance_module();os.environ['BRAIN_INTERNAL_TOKEN']='FIXTURE_PRIVATE_TOKEN';receipt=r/'startup.json';receipt.write_text('{}');receipt.chmod(0o600)
 rejected(lambda:i.authorize_start(p,str(path),None),'RECEIPT_REQUIRED')
 expected={'protocol':'device-epoch-fence-startup-verification/v1','authorized':True,'action':'start_private_server','instance_id':p['instance_id'],'endpoint':p['endpoint'],'source_commit':'a'*40,'registry_sha256':hashlib.sha256((r/'config/adb-host-instances.json').read_bytes()).hexdigest(),'policy_sha256':hashlib.sha256(path.read_bytes()).hexdigest()}
 import subprocess
 calls=[]
 def run(args,**kw):
  calls.append(args);assert args[2]=='verify-startup' and args[4]==str(receipt) and kw['timeout']==15;return subprocess.CompletedProcess(args,0,json.dumps(expected),'')
 assert i.authorize_start(p,str(path),str(receipt),run)==expected and len(calls)==1
 rejected(lambda:i.authorize_start(p,str(path),str(receipt),lambda *a,**k:subprocess.CompletedProcess(a,0,json.dumps({**expected,'authorized':False}),'')),'AUTHORITY')
 (r/'node').write_text('changed verifier');rejected(lambda:i.authorize_start(p,str(path),str(receipt),run),'VERIFIER_BINARY')
`));
test('version检查后必须再fresh授权，lease变化时不得启动任何daemon且留原锁文件',()=>py(`from types import SimpleNamespace
with tempfile.TemporaryDirectory() as d:
 r,p,path=fixture(d);s=load(r,'adb-host-service');p=s.load_policy(str(path));events=[]
 s.validate_host=lambda *a:None;s.pwd.getpwuid=lambda *a:SimpleNamespace(pw_dir=str(r));os.environ['HOME']=str(r)
 s.load_policy=lambda *a:p
 def auth(*a):
  events.append('fresh')
  if events.count('fresh')==2:raise ValueError('ADB_INSTANCE_STARTUP_AUTHORITY')
 s.route.instance_module=lambda:SimpleNamespace(authorize_start=auth,adb_environment=lambda env:{'HOME':env['HOME']})
 s.ensure_absent=lambda *a:events.append('absent');s.check_client=lambda *a:events.append('version')
 s.subprocess.Popen=lambda *a,**k:(_ for _ in ()).throw(AssertionError('DAEMON_MUST_NOT_START'))
 rejected(lambda:s.run_service(p,str(path),str(r/'receipt')),'AUTHORITY')
 assert events==['fresh','absent','version','absent','fresh']
 assert (r/'.config/zenithjoy'/('adb-host.port-'+str(p['port'])+'.lock')).exists()
`));
test('普通managedclient的connect/disconnect禁令在schema2保持',()=>py(`with tempfile.TemporaryDirectory() as d:
 r,p,path=fixture(d);m=load(r,'adb-managed-client')
 for command in ['connect','disconnect','start-server','kill-server','reconnect','tcpip','usb']:
  rejected(lambda:m.parse_args([command],int(p['endpoint'].split(':')[-1])),'LIFECYCLE_REFUSED')
`));

test('schema2 managedclient初读及version重核都仅当前instance，target消失不扫旧port',()=>py(`from types import SimpleNamespace
with tempfile.TemporaryDirectory() as d:
 r,p,path=fixture(d);s=load(r,'adb-host-service');p=s.load_policy(str(path));m=load(r,'adb-managed-client');seen=[];sent=[]
 def inspect(q):seen.append(q['port']);return {'devices':[{'serial':'fixture-serial','state':'device'}]}
 def scan(*a):raise AssertionError('NO_PORT_SCAN_OR_DEFAULT_FALLBACK')
 m.route_module=lambda:SimpleNamespace(read_host_policy=lambda *a:p,instance_module=lambda:SimpleNamespace(verify_binary=s.route.instance_module().verify_binary,adb_environment=s.route.instance_module().adb_environment,authorize_epoch=lambda *a:None),inspect_managed_host=inspect,select_existing_unique_route=scan,select_route=scan)
 os.environ['WFR_COLLECTION_LEAF_SOCKET']='/fixture/socket';os.environ['WFR_COLLECTION_POLICY_FILE']=str(path)
 for key in ['ADB_SERVER_SOCKET','ANDROID_ADB_SERVER_PORT','ANDROID_ADB_SERVER_ADDRESS','DOUYIN_ADB_PORT']:os.environ.pop(key,None)
 m.client_version=lambda binary,recheck=None,**kw:recheck()
 m.parent_leaf=lambda argv:sent.append(argv) or (0,b'',b'')
 assert m.main(['-s','fixture-serial','shell','true'])==0 and seen==[p['port'],p['port']] and len(sent)==1
 m.route_module=lambda:SimpleNamespace(read_host_policy=lambda *a:p,instance_module=lambda:SimpleNamespace(verify_binary=s.route.instance_module().verify_binary,adb_environment=s.route.instance_module().adb_environment,authorize_epoch=lambda *a:None),inspect_managed_host=lambda *a:{'devices':[]},select_existing_unique_route=scan,select_route=scan)
 rejected(lambda:m.main(['-s','fixture-serial','shell','true']),'INSTANCE_TARGET_UNAVAILABLE');assert len(sent)==1
`));

test('污染schema2 binary在version或execve前拒绝，零binary执行',()=>py(`with tempfile.TemporaryDirectory() as d:
 r,p,path=fixture(d);s=load(r,'adb-host-service');p=s.load_policy(str(path));m=load(r,'adb-managed-client');(r/'adb').write_text('poisoned bytes')
 def forbidden(*a,**k):raise AssertionError('BINARY_MUST_NOT_EXECUTE')
 rejected(lambda:s.check_client(p,{},forbidden),'INSTANCE_BINARY')
 os.environ['ZJ_ADB_HOST_CONFIG']=str(path)
 for key in ['WFR_COLLECTION_LEAF_SOCKET','ADB_SERVER_SOCKET','ANDROID_ADB_SERVER_PORT','ANDROID_ADB_SERVER_ADDRESS','DOUYIN_ADB_PORT']:os.environ.pop(key,None)
 m.client_version=forbidden;m.os.execve=forbidden
 rejected(lambda:m.main(['-s','fixture-serial','shell','true']),'INSTANCE_BINARY')
`));

test('显式Brain token仅送固定Node verifier；schema2 version与daemon不继承任何业务凭据',()=>py(`from types import SimpleNamespace\nimport subprocess\nwith tempfile.TemporaryDirectory() as d:\n r,p,path=fixture(d);s=load(r,'adb-host-service');p=s.load_policy(str(path));i=s.route.instance_module();receipt=r/'receipt';receipt.write_text('{}');receipt.chmod(0o600)\n secret_keys=['BRAIN_INTERNAL_TOKEN','CECELIA_INTERNAL_TOKEN','DATABASE_URL','DB_URL','OPENAI_API_KEY','OPENROUTER_API_KEY','ANTHROPIC_API_KEY']\n for key in secret_keys:os.environ[key]='FIXTURE_PRIVATE_'+key\n expected={'protocol':'device-epoch-fence-startup-verification/v1','authorized':True,'action':'start_private_server','instance_id':p['instance_id'],'endpoint':p['endpoint'],'source_commit':'a'*40,'registry_sha256':hashlib.sha256((r/'config/adb-host-instances.json').read_bytes()).hexdigest(),'policy_sha256':hashlib.sha256(path.read_bytes()).hexdigest()}\n node_calls=[]\n def verifier(args,**kw):\n  node_calls.append(kw['env']);assert kw['env'].get('BRAIN_INTERNAL_TOKEN')=='FIXTURE_PRIVATE_BRAIN_INTERNAL_TOKEN';assert not any(k in kw['env'] for k in secret_keys if k!='BRAIN_INTERNAL_TOKEN');return subprocess.CompletedProcess(args,0,json.dumps(expected),'')\n assert i.authorize_start(p,str(path),str(receipt),verifier)==expected\n os.environ.pop('BRAIN_INTERNAL_TOKEN');rejected(lambda:i.authorize_start(p,str(path),str(receipt),verifier),'CREDENTIAL_REQUIRED');assert len(node_calls)==1\n os.environ['BRAIN_INTERNAL_TOKEN']='FIXTURE_PRIVATE_BRAIN_INTERNAL_TOKEN';os.environ['HOME']=str(r)\n s.validate_host=lambda *a:None;s.pwd.getpwuid=lambda *a:SimpleNamespace(pw_dir=str(r));s.load_policy=lambda *a:p;s.ensure_absent=lambda *a:None\n s.route.instance_module=lambda:SimpleNamespace(authorize_start=lambda *a:expected,verify_binary=lambda *a:None,adb_environment=i.adb_environment)\n calls=[]\n def version(policy,env):calls.append('version');assert not any(k in env for k in secret_keys)\n s.check_client=version\n class Child:\n  pid=987\n  def poll(self):return 0\n  def wait(self,timeout=None):return 0\n def popen(args,**kw):calls.append('daemon');assert not any(k in kw['env'] for k in secret_keys);return Child()\n s.subprocess.Popen=popen;s.run_service(p,str(path),str(receipt));assert calls==['version','daemon']\n`));

test('schema2每个真实phone dispatch前消费唯一epoch准入；失败不得parent_leaf或exec',()=>py(`from types import SimpleNamespace\nwith tempfile.TemporaryDirectory() as d:\n r,p,path=fixture(d);s=load(r,'adb-host-service');p=s.load_policy(str(path));m=load(r,'adb-managed-client');events=[]\n def admission(policy,serial,run_dir):\n  events.append('fence');assert serial=='fixture-serial' and run_dir==str(r)\n guard=SimpleNamespace(verify_binary=lambda *a:None,adb_environment=lambda env:{},authorize_epoch=admission)\n m.route_module=lambda:SimpleNamespace(read_host_policy=lambda *a:p,instance_module=lambda:guard,inspect_managed_host=lambda *a:{'devices':[{'serial':'fixture-serial','state':'device'}]})\n os.environ['WFR_COLLECTION_LEAF_SOCKET']='/fixture/socket';os.environ['WFR_COLLECTION_POLICY_FILE']=str(path);os.environ['WFR_RUN_DIR']=str(r)\n for k in ['ADB_SERVER_SOCKET','ANDROID_ADB_SERVER_PORT','ANDROID_ADB_SERVER_ADDRESS','DOUYIN_ADB_PORT']:os.environ.pop(k,None)\n m.client_version=lambda *a,**k:None;m.parent_leaf=lambda *a:events.append('dispatch') or (0,b'',b'')\n assert m.main(['-s','fixture-serial','shell','true'])==0;assert events==['fence','dispatch']\n def revoked(*a):raise ValueError('ADB_INSTANCE_EPOCH_AUTHORITY')\n guard.authorize_epoch=revoked;rejected(lambda:m.main(['-s','fixture-serial','shell','true']),'EPOCH_AUTHORITY');assert events==['fence','dispatch']\n`));

test('轻盈底座私有代理只向父进程发送固定ADB请求，父拒绝时无本地回退',()=>py(`from types import SimpleNamespace
with tempfile.TemporaryDirectory() as d:
 r,_,path=fixture(d);s=load(r,'adb-host-service');p=s.load_policy(str(path));m=load(r,'adb-managed-client');requests=[]
 def forbidden(*args,**kwargs):raise AssertionError('CHILD_MUST_NOT_READ_EPOCH_OR_EXEC_ADB')
 i=SimpleNamespace(verify_binary=s.route.instance_module().verify_binary,adb_environment=s.route.instance_module().adb_environment,authorize_epoch=forbidden)
 m.route_module=lambda:SimpleNamespace(read_host_policy=lambda *args:p,instance_module=lambda:i,inspect_managed_host=forbidden)
 os.environ.update(WFR_COLLECTION_LEAF_SOCKET='/fixture/socket',WFR_COLLECTION_POLICY_FILE=str(path),WFR_COLLECTION_PARENT_EPOCH='1')
 for key in ['ADB_SERVER_SOCKET','ANDROID_ADB_SERVER_PORT','ANDROID_ADB_SERVER_ADDRESS','DOUYIN_ADB_PORT']:os.environ.pop(key,None)
 m.os.execve=forbidden
 expected=['-H','127.0.0.1','-P',str(p['port']),'-s','fixture-serial','get-state']
 def parent(args):
  requests.append(args)
  return 0,b'Android Debug Bridge version 1.0.41\\n' if args==['version'] else b'device\\n',b''
 m.parent_leaf=parent
 assert m.main(['-s','fixture-serial','get-state'])==0
 assert requests==[['version'],expected]
 def revoked(args):
  if args==['version']:return parent(args)
  raise ValueError('ADB_MANAGED_COLLECTION_PARENT_REJECTED')
 m.parent_leaf=revoked
 rejected(lambda:m.main(['-s','fixture-serial','get-state']),'COLLECTION_PARENT_REJECTED')
`));

test('固定Node epoch答复12字段严核同serial/source/instance，保留原stoppedfalse不伪Android证明',()=>py(`import subprocess\nwith tempfile.TemporaryDirectory() as d:\n r,p,path=fixture(d);s=load(r,'adb-host-service');p=s.load_policy(str(path));i=s.route.instance_module();os.environ['BRAIN_INTERNAL_TOKEN']='FIXTURE_PRIVATE_TOKEN'\n expected={'protocol':'device-epoch-fence-admission/v1','authorized':True,'epoch_id':'fixture-epoch-2','task_id':'11111111-1111-4111-8111-111111111111','run_id':'fixture-run','source_commit':'a'*40,'instance_id':p['instance_id'],'endpoint':p['endpoint'],'serial':'fixture-serial','old_route_absent':True,'original_execution_stopped':False,'android_internal':'not_attested'}\n def runner(value):\n  def run(args,**kw):\n   assert args[2:]==['verify-epoch','--run-dir',str(r)] and kw['env']['BRAIN_INTERNAL_TOKEN']=='FIXTURE_PRIVATE_TOKEN';return subprocess.CompletedProcess(args,0,json.dumps(value),'')\n  return run\n assert i.authorize_epoch(p,'fixture-serial',str(r),runner(expected))==expected
 mapped={**expected,'adb_serial':'127.0.0.1:15555'}
 assert i.authorize_epoch(p,'fixture-serial',str(r),runner(mapped))==mapped
 for locator in ['127.0.0.1:0','127.0.0.1:65536','bad:5555','127.0.0.1:15555; ls','fixture-serial', None]:
  rejected(lambda:i.authorize_epoch(p,'fixture-serial',str(r),runner({**mapped,'adb_serial':locator})),'AUTHORITY')\n for change in [{'serial':'foreign'},{'source_commit':'b'*40},{'instance_id':'foreign'},{'endpoint':'tcp:127.0.0.1:5041'},{'old_route_absent':False},{'old_route_absent':1},{'original_execution_stopped':True},{'original_execution_stopped':0},{'authorized':1},{'android_internal':'attested'},{'extra':'not_allowed'}]:\n  rejected(lambda:i.authorize_epoch(p,'fixture-serial',str(r),runner({**expected,**change})),'AUTHORITY')\n rejected(lambda:i.authorize_epoch(p,'fixture-serial','relative',runner(expected)),'EPOCH_RUN_DIR')\n`));

test('epoch慢核验返回后重新pin；schema2普通client的version与exec均无业务凭据',()=>py(`from types import SimpleNamespace\nimport subprocess\nwith tempfile.TemporaryDirectory() as d:\n r,p,path=fixture(d);s=load(r,'adb-host-service');p=s.load_policy(str(path));m=load(r,'adb-managed-client');i=s.route.instance_module();events=[]\n for key in ['BRAIN_INTERNAL_TOKEN','CECELIA_INTERNAL_TOKEN','DATABASE_URL','DB_URL','OPENAI_API_KEY','OPENROUTER_API_KEY']:os.environ[key]='FIXTURE_PRIVATE_'+key\n os.environ['ZJ_ADB_HOST_CONFIG']=str(path);os.environ['WFR_RUN_DIR']=str(r)\n for key in ['WFR_COLLECTION_LEAF_SOCKET','ADB_SERVER_SOCKET','ANDROID_ADB_SERVER_PORT','ANDROID_ADB_SERVER_ADDRESS','DOUYIN_ADB_PORT']:os.environ.pop(key,None)\n secret_keys=['BRAIN_INTERNAL_TOKEN','CECELIA_INTERNAL_TOKEN','DATABASE_URL','DB_URL','OPENAI_API_KEY','OPENROUTER_API_KEY']\n def version(args,**kw):\n  assert not any(k in kw['env'] for k in secret_keys);return subprocess.CompletedProcess(args,0,'Android Debug Bridge version 1.0.41\\n','')\n s.route.subprocess.run=version\n guard=SimpleNamespace(verify_binary=i.verify_binary,adb_environment=i.adb_environment,authorize_epoch=lambda *a:events.append('fence'))\n m.route_module=lambda:SimpleNamespace(read_host_policy=lambda *a:p,instance_module=lambda:guard,select_route=lambda *a:p['port'],verified_client_version=s.route.verified_client_version)\n assert m.main(['version'])==0 and events==[]\n def execute(binary,args,env):events.append('exec');assert binary==p['adb_realpath'] and not any(k in env for k in secret_keys)\n m.os.execve=execute;m.main(['-s','fixture-serial','shell','true']);assert events==['fence','exec']\n def changed(*a):events.append('fence');(r/'adb').write_text('changed during verifier')\n guard.authorize_epoch=changed;rejected(lambda:m.main(['-s','fixture-serial','shell','true']),'INSTANCE_BINARY');assert events==['fence','exec','fence']\n`));

test('下达 ADB 命令前由冻结凭证选择网络地址，业务请求继续使用硬件编号',()=>py(`from types import SimpleNamespace
with tempfile.TemporaryDirectory() as d:
 r,p,path=fixture(d);s=load(r,'adb-host-service');p=s.load_policy(str(path));m=load(r,'adb-managed-client');adapter=load(r,'adb-existing-route');calls=[]
 hardware='fixture-serial';locator='127.0.0.1:15555'
 def select(serial,endpoint):
  assert endpoint==p['endpoint']
  if serial==hardware:raise ValueError('ADB_ROUTE_TARGET_UNAVAILABLE')
  assert serial==locator
  return p['port']
 def authorize(policy,serial,run_dir):
  assert policy==p and serial==hardware and run_dir==str(r)
  return {'adb_serial':locator}
 guard=SimpleNamespace(verify_binary=lambda *_:None,adb_environment=lambda env:{},authorize_epoch=authorize)
 os.environ['WFR_RUN_DIR']=str(r)
 os.environ['ZJ_ADB_HOST_CONFIG']=str(path)
 os.environ.pop('WFR_COLLECTION_LEAF_SOCKET',None)
 for k in ['ADB_SERVER_SOCKET','ANDROID_ADB_SERVER_PORT','ANDROID_ADB_SERVER_ADDRESS','DOUYIN_ADB_PORT']:os.environ.pop(k,None)
 m.route_module=lambda:SimpleNamespace(read_host_policy=lambda *_:p,instance_module=lambda:guard,select_route=select,
  inspect_managed_host=lambda _: {'devices':[{'serial':locator,'state':'device'}]})
 m.client_version=lambda *a,**kw:None
 m.os.execve=lambda binary,argv,env:calls.append(argv)
 m.main(['-s',hardware,'get-state'])
 assert len(calls)==1 and calls[0][6]==locator
 adapter.read_host_policy=lambda:p
 adapter.select_route=select
 adapter.instance_module=lambda:guard
 assert adapter.select_workflow_route(hardware,p['endpoint'])==p['port']
 guard.authorize_epoch=lambda *_:{}
 rejected(lambda:adapter.select_workflow_route(hardware,p['endpoint']),'ADB_ROUTE_TARGET_UNAVAILABLE')
`));

const diagnosticSetup=String.raw`
TASK='11111111-1111-4111-8111-111111111111';RUN='22222222-2222-4222-8222-222222222222'
def frozen_run(r):
 body={'metadata':{'label':'云手机诊断'},'files':{},'deployment':{'source_commit':'a'*40,'target':'mmv'},'public_domain':{'protocol':'workflow-domain/v1','task_id':TASK,'run_id':RUN},'collection_phone_scope':{'source_commit':'a'*40}}
 digest=lambda b:hashlib.sha256(json.dumps(b,sort_keys=True,separators=(',',':'),ensure_ascii=False).encode()).hexdigest()
 value={**body,'snapshot_sha256':digest(body)};p=r/'run-definition.json';p.write_text(json.dumps(value));p.chmod(0o600)
 return value,digest

def diagnostic_rows(r):
 path=r/'epoch-fence-admission/diagnostics'
 return sorted(path.glob('*.json')) if path.exists() else []

def safe_diagnostic(path):
 st=path.lstat();raw=path.read_bytes();assert stat.S_ISREG(st.st_mode) and not path.is_symlink() and st.st_uid==os.geteuid() and st.st_nlink==1 and stat.S_IMODE(st.st_mode)==0o600 and len(raw)<=4096
 assert not any(text in raw for text in [b'RAW_PRIVATE_FAILURE',b'private.invalid',b'Authorization',b'"stack"',b'"message"',b'"raw"',b'"stdout"',b'"stderr"',b'"env"'])
 proof=json.loads(raw);assert proof['task_id']==TASK and proof['run_id']==RUN and proof['source_commit']=='a'*40
 assert proof['protocol']=='epoch-verifier-diagnostic/v1' and proof['producer']=='python' and type(proof['pid']) is int and proof['pid']>0
 import uuid,datetime
 assert str(uuid.UUID(proof['attempt_id'],version=4))==proof['attempt_id'];datetime.datetime.fromisoformat(proof['observed_at'].replace('Z','+00:00'))
 assert proof['snapshot_sha256']==json.loads((path.parent.parent.parent/'run-definition.json').read_text())['snapshot_sha256']
 assert set(proof)=={'protocol','producer','attempt_id','observed_at','pid','run_id','task_id','source_commit','snapshot_sha256','fold_branch','returncode','stdout_bytes','stderr_bytes','stdout_sha256','stderr_sha256','node_error_code'}
 return proof
`;

test('standalone 外层只消费已冻结的当前阶段期限，并保留 timeout 原件',()=>py(diagnosticSetup+String.raw`
import subprocess
with tempfile.TemporaryDirectory() as d:
 r,p,path=fixture(d);i=load(r,'adb-host-instance-policy')
 value,digest=frozen_run(r)
 run_dir=r/RUN;run_dir.mkdir(mode=0o700)
 del value['snapshot_sha256'],value['public_domain']
 value.update(execution_mode='agent',primary_host='codex-exec-v1',run_identity={'tag':'direct101','run_id':RUN},agent_input={'task_id':TASK,'run_tag':'direct101'},
              standalone_skill={'protocol':'codex-exec-v1','task_id':TASK,'run_id':RUN,'deadline_ms':1004000,'cleanup_deadline_ms':1100000})
 frozen=run_dir/'run-definition.json'
 frozen.write_text(json.dumps({**value,'snapshot_sha256':digest(value)}));frozen.chmod(0o600)
 context={'node':{'path':'/fixed/node'},'module':'/fixed/verifier.mjs','manifest':{'source_commit':'a'*40},'env':{}}
 command=['verify-epoch','--run-dir',str(run_dir)]
 i.time.time=lambda:1000
 os.environ.pop('WFR_STANDALONE_EPOCH_READ_DEADLINE_MS',None)
 calls=[]
 def timeout_runner(args,**kw):
  calls.append(args);assert args[-2:]==['--read-deadline-ms','1004000'] and kw['timeout']==4
  raise subprocess.TimeoutExpired(args,4,b'RAW_PRIVATE_FAILURE')
 rejected(lambda:i.verifier_answer(context,command,timeout_runner),'ADB_INSTANCE_VERIFIER_TIMEOUT')
 assert len(calls)==1
 proof=safe_diagnostic(diagnostic_rows(run_dir)[0])
 assert proof['fold_branch']=='timeout' and proof['stdout_sha256']==hashlib.sha256(b'RAW_PRIVATE_FAILURE').hexdigest()
 def finish(args,**kw):
  assert args[-2:]==['--read-deadline-ms','1050000'] and kw['timeout']==45
  return subprocess.CompletedProcess(args,0,b'{"authorized":true}',b'')
 i.time.time=lambda:1005
 rejected(lambda:i.verifier_answer(context,command,lambda *a,**k:(_ for _ in ()).throw(AssertionError('NO_LATE_PROCESS'))),'ADB_INSTANCE_VERIFIER_TIMEOUT')
 os.environ['WFR_STANDALONE_EPOCH_READ_DEADLINE_MS']='1100000'
 rejected(lambda:i.verifier_answer(context,command,finish),'ADB_INSTANCE_VERIFIER_TIMEOUT')
 cwd_marker=run_dir/'standalone-cleanup-started'
 cwd_marker.write_text(digest(value)+'\n');cwd_marker.chmod(0o600)
 rejected(lambda:i.verifier_answer(context,command,finish),'ADB_INSTANCE_VERIFIER_TIMEOUT')
 i.pwd.getpwuid=lambda _:i.types.SimpleNamespace(pw_dir=str(r))
 registry=r/'.local/state/zenithjoy/standalone-skill-hosts';registry.mkdir(parents=True,mode=0o700)
 marker=registry/(RUN+'.cleanup')
 host=registry/(RUN+'.json')
 host_proof={'protocol':'standalone-skill-host-proof/v1','run_directory':str(run_dir),'snapshot_sha256':digest(value),
             'source_commit':'a'*40,'run_id':RUN,'task_id':TASK,'process_identity':{'pid':os.getpid()}}
 host.write_text(json.dumps(host_proof));host.chmod(0o600)
 marker.write_text('0'*64+'\n');marker.chmod(0o600)
 rejected(lambda:i.verifier_answer(context,command,finish),'EPOCH_AUTHORITY')
 host.write_text(json.dumps({**host_proof,'task_id':RUN}))
 marker.write_text(hashlib.sha256(host.read_bytes()).hexdigest()+'\n')
 rejected(lambda:i.verifier_answer(context,command,finish),'EPOCH_AUTHORITY')
 host.write_text(json.dumps(host_proof))
 marker.write_text(hashlib.sha256(host.read_bytes()).hexdigest()+'\n')
 assert i.verifier_answer(context,command,finish)['authorized'] is True
 i.time.time=lambda:1100
 rejected(lambda:i.verifier_answer(context,command,finish),'ADB_INSTANCE_VERIFIER_TIMEOUT')
`));

test('standalone 取证拒绝非原运行目录和身份混用',()=>py(diagnosticSetup+String.raw`
with tempfile.TemporaryDirectory() as d:
 r,p,path=fixture(d);i=load(r,'adb-host-instance-policy')
 value,digest=frozen_run(r)
 del value['snapshot_sha256']
 value.update(execution_mode='agent',primary_host='codex-exec-v1',run_identity={'tag':'direct101','run_id':RUN},agent_input={'task_id':TASK,'run_tag':'direct101'},
              standalone_skill={'protocol':'codex-exec-v1','task_id':TASK,'run_id':RUN})
 run_dir=r/RUN;run_dir.mkdir(mode=0o700)
 for target,body in [(r,value),(run_dir,value),(run_dir,{k:v for k,v in value.items() if k!='public_domain'}|{'agent_input':{'task_id':RUN,'run_tag':'direct101'}})]:
  path=target/'run-definition.json';path.write_text(json.dumps({**body,'snapshot_sha256':digest(body)}));path.chmod(0o600)
  i.preserve_verifier_diagnostic({'manifest':{'source_commit':'a'*40}},['verify-epoch','--run-dir',str(target)],'timeout',None)
  assert not diagnostic_rows(target)
`));

test('通用 Worker 的设备核验复用原运行的有界预算和私有诊断',()=>py(diagnosticSetup+String.raw`
import subprocess
with tempfile.TemporaryDirectory() as d:
 r,p,path=fixture(d);i=load(r,'adb-host-instance-policy')
 value,digest=frozen_run(r)
 del value['snapshot_sha256'],value['public_domain']
 identity={'protocol':'commander-foundation-v1','task_id':TASK,'run_id':RUN,'definition_sha256':'c'*64,
           'runtime_revision':'d'*64,'verifier_release':{'source_commit':'b'*40}}
 value['foundation_worker']=identity
 run_dir=r/RUN;run_dir.mkdir(mode=0o700)
 frozen=run_dir/'run-definition.json'
 frozen.write_text(json.dumps({**value,'snapshot_sha256':digest(value)}));frozen.chmod(0o600)
 manifest=run_dir/'manifest.json'
 body={'run':{'task_id':TASK,'run_id':RUN,'input':{'run_tag':RUN},'runtime_revision':'d'*64,
              'definition_sha256':'c'*64,'deadline_ms':1060000},'profile':{'cwd':str(run_dir/'bundle')}}
 manifest.write_text(json.dumps(body));manifest.chmod(0o600)
 context={'node':{'path':'/fixed/node'},'module':'/fixed/verifier.mjs','manifest':{'source_commit':'b'*40},'env':{}}
 command=['verify-epoch','--run-dir',str(run_dir)]
 i.time.time=lambda:1000
 def finish(args,**kw):
  assert args[2:]==command and kw['timeout']==45, kw['timeout']
  i.time.time=lambda:1016
  return subprocess.CompletedProcess(args,0,b'{"authorized":true}',b'')
 assert i.verifier_answer(context,command,finish)['authorized'] is True
 i.time.time=lambda:1056
 def timeout(args,**kw):
  assert kw['timeout']==4, kw['timeout']
  raise subprocess.TimeoutExpired(args,4,b'RAW_PRIVATE_FAILURE')
 rejected(lambda:i.verifier_answer(context,command,timeout),'ADB_INSTANCE_VERIFIER_TIMEOUT')
 assert safe_diagnostic(diagnostic_rows(run_dir)[0])['fold_branch']=='timeout'
 i.time.time=lambda:1060
 def forbidden(*_a,**_kw): raise AssertionError('NO_LATE_PROCESS')
 rejected(lambda:i.verifier_answer(context,command,forbidden),'ADB_INSTANCE_VERIFIER_TIMEOUT')
 body['run']['task_id']=RUN;manifest.write_text(json.dumps(body))
 rejected(lambda:i.verifier_answer(context,command,forbidden),'ADB_INSTANCE_EPOCH_AUTHORITY')
`));

for(const branch of ['timeout','nonzero_allowlisted','nonzero_unrecognized','nonzero_private','stdout_limit','json_invalid','not_object','not_authorized'])test('Python原epoch verifier保留有限fold原件且原拒绝不变 '+branch,()=>py(diagnosticSetup+String.raw`
import subprocess
with tempfile.TemporaryDirectory() as d:
 r,p,path=fixture(d);s=load(r,'adb-host-service');p=s.load_policy(str(path));i=s.route.instance_module();frozen_run(r);os.environ['BRAIN_INTERNAL_TOKEN']='RAW_PRIVATE_FAILURE_TOKEN'
 branch=${JSON.stringify(branch)};private=branch=='nonzero_private';branch='nonzero_unrecognized' if private else branch;calls=[];stdout=b'';stderr=b'';returncode=None
 if branch=='nonzero_allowlisted':returncode=2;stderr=b'EPOCH_BUSINESS_TASK\n'
 if branch=='nonzero_unrecognized':returncode=2;stderr=b'Authorization: RAW_PRIVATE_FAILURE https://private.invalid\n' if private else b'DEVICE_EPOCH_FENCE_UNKNOWN\n'
 if branch=='stdout_limit':returncode=0;stdout=b'RAW_PRIVATE_FAILURE'*1000
 if branch=='json_invalid':returncode=0;stdout=b'RAW_PRIVATE_FAILURE https://private.invalid'
 if branch=='not_object':returncode=0;stdout=b'[]'
 if branch=='not_authorized':returncode=0;stdout=b'{"authorized":false,"token":"RAW_PRIVATE_FAILURE"}'
 def runner(args,**kw):
  calls.append(args);assert args[2:]==['verify-epoch','--run-dir',str(r)] and kw['timeout']==15
  if branch=='timeout':raise subprocess.TimeoutExpired(args,15)
  return subprocess.CompletedProcess(args,returncode,stdout,stderr)
 expected='ADB_INSTANCE_VERIFIER_TIMEOUT' if branch=='timeout' else 'ADB_INSTANCE_VERIFIER_EPOCH_BUSINESS_TASK' if branch=='nonzero_allowlisted' else 'Expecting value' if branch=='json_invalid' else 'ADB_INSTANCE_VERIFIER_AUTHORITY'
 rejected(lambda:i.authorize_epoch(p,'fixture-serial',str(r),runner),expected)
 assert len(calls)==1,'诊断不能重调Node或业务'
 paths=diagnostic_rows(r);assert len(paths)==1,'Python折叠分支必须留有限本地原件'
 proof=safe_diagnostic(paths[0]);assert proof['fold_branch']==branch and proof['returncode']==returncode
 assert proof['node_error_code']==('EPOCH_BUSINESS_TASK' if branch=='nonzero_allowlisted' else 'DEVICE_EPOCH_FENCE_UNKNOWN' if branch=='nonzero_unrecognized' and not private else None)
 assert proof['stdout_bytes']==len(stdout) and proof['stderr_bytes']==len(stderr)
 assert proof['stdout_sha256']==hashlib.sha256(stdout).hexdigest() and proof['stderr_sha256']==hashlib.sha256(stderr).hexdigest()
 assert 'DEVICE_EPOCH_FENCE_UNKNOWN' not in i.VERIFIER_ERROR_CODES,'诊断码绝不能获得授权allowlist资格'
 for folder in [r/'epoch-fence-admission',r/'epoch-fence-admission/diagnostics']:
  st=folder.lstat();assert stat.S_ISDIR(st.st_mode) and not folder.is_symlink() and st.st_uid==os.geteuid() and stat.S_IMODE(st.st_mode)==0o700
`));

test('Python有限诊断按原run封顶32且原件不可覆盖，写满仍保持原拒绝',()=>py(diagnosticSetup+String.raw`
import subprocess
with tempfile.TemporaryDirectory() as d:
 r,p,path=fixture(d);s=load(r,'adb-host-service');p=s.load_policy(str(path));i=s.route.instance_module();frozen_run(r);os.environ['BRAIN_INTERNAL_TOKEN']='RAW_PRIVATE_FAILURE_TOKEN';calls=[]
 def runner(args,**kw):calls.append(args);return subprocess.CompletedProcess(args,2,b'',b'DEVICE_EPOCH_FENCE_UNKNOWN\n')
 for n in range(32):rejected(lambda:i.authorize_epoch(p,'fixture-serial',str(r),runner),'ADB_INSTANCE_VERIFIER_AUTHORITY')
 paths=diagnostic_rows(r);assert len(paths)==32
 before={str(path):(path.read_bytes(),path.stat().st_ino) for path in paths}
 rejected(lambda:i.authorize_epoch(p,'fixture-serial',str(r),runner),'ADB_INSTANCE_VERIFIER_AUTHORITY')
 assert len(calls)==33 and len(diagnostic_rows(r))==32
 for path in paths:assert before[str(path)]==(path.read_bytes(),path.stat().st_ino);safe_diagnostic(path)
`));

for(const variant of ['diagnostic-symlink','root-symlink','directory-mode','run-mode','frozen-mode','frozen-symlink','missing-source','wrong-source','invalid-task','frozen-digest'])test('Python折叠拒绝不能向不可信诊断目录写入 '+variant,()=>py(diagnosticSetup+String.raw`
import subprocess
with tempfile.TemporaryDirectory() as d:
 r,p,path=fixture(d);s=load(r,'adb-host-service');p=s.load_policy(str(path));i=s.route.instance_module();value,digest=frozen_run(r);os.environ['BRAIN_INTERNAL_TOKEN']='RAW_PRIVATE_FAILURE_TOKEN';variant=${JSON.stringify(variant)};outside=r/'outside';outside.mkdir(mode=0o700)
 root=r/'epoch-fence-admission';sink=root/'diagnostics'
 if variant=='diagnostic-symlink':root.mkdir(mode=0o700);sink.symlink_to(outside,target_is_directory=True)
 if variant=='root-symlink':root.symlink_to(outside,target_is_directory=True)
 if variant=='directory-mode':root.mkdir(mode=0o700);sink.mkdir(mode=0o755)
 if variant=='run-mode':r.chmod(0o755)
 if variant=='frozen-mode':(r/'run-definition.json').chmod(0o644)
 if variant=='frozen-symlink':saved=outside/'frozen.json';(r/'run-definition.json').rename(saved);(r/'run-definition.json').symlink_to(saved)
 if variant in ['missing-source','wrong-source','invalid-task','frozen-digest']:
  value.pop('snapshot_sha256')
  if variant=='missing-source':value.pop('deployment')
  if variant=='wrong-source':value['deployment']['source_commit']='b'*40
  if variant=='invalid-task':value['public_domain']['task_id']='RAW_PRIVATE_FAILURE'
  value['snapshot_sha256']='0'*64 if variant=='frozen-digest' else digest(value)
  (r/'run-definition.json').write_text(json.dumps(value))
 calls=[]
 def runner(args,**kw):calls.append(args);return subprocess.CompletedProcess(args,2,b'',b'DEVICE_EPOCH_FENCE_UNKNOWN\n')
 rejected(lambda:i.authorize_epoch(p,'fixture-serial',str(r),runner),'ADB_INSTANCE_VERIFIER_AUTHORITY')
 assert len(calls)==1 and diagnostic_rows(r)==[],'诊断失败仍须保留原拒绝，不写不可信目录'
 assert sorted(path.name for path in outside.iterdir())==(['frozen.json'] if variant=='frozen-symlink' else [])
`));

test('正常epoch授权和verify-startup均不创建失败诊断，不因日志增加Node调用',()=>py(diagnosticSetup+String.raw`
import subprocess
with tempfile.TemporaryDirectory() as d:
 r,p,path=fixture(d);s=load(r,'adb-host-service');p=s.load_policy(str(path));i=s.route.instance_module();frozen_run(r);os.environ['BRAIN_INTERNAL_TOKEN']='RAW_PRIVATE_FAILURE_TOKEN';calls=[]
 expected={'protocol':'device-epoch-fence-admission/v1','authorized':True,'epoch_id':'fixture-epoch-2','task_id':TASK,'run_id':RUN,'source_commit':'a'*40,'instance_id':p['instance_id'],'endpoint':p['endpoint'],'serial':'fixture-serial','old_route_absent':True,'original_execution_stopped':False,'android_internal':'not_attested'}
 def runner(args,**kw):calls.append(args);return subprocess.CompletedProcess(args,0,json.dumps(expected).encode(),b'')
 assert i.authorize_epoch(p,'fixture-serial',str(r),runner)==expected and len(calls)==1 and diagnostic_rows(r)==[]
 context=i.verifier_context(p,str(path))
 def denied(args,**kw):calls.append(args);return subprocess.CompletedProcess(args,2,b'',b'DEVICE_EPOCH_FENCE_UNKNOWN\n')
 rejected(lambda:i.verifier_answer(context,['verify-startup','--receipt',str(r/'unused')],denied),'ADB_INSTANCE_VERIFIER_AUTHORITY')
 assert len(calls)==2 and diagnostic_rows(r)==[]
`));

test('已批准清场启动只继承固定的已有 ADB 密钥，不继承进程凭据',()=>py(`from types import SimpleNamespace
import subprocess
with tempfile.TemporaryDirectory() as d:
 r,p,path=fixture(d);s=load(r,'adb-host-service');p=s.load_policy(str(path));i=s.route.instance_module()
 i.pwd.getpwuid=lambda *_:SimpleNamespace(pw_dir=str(r))
 os.environ['BRAIN_INTERNAL_TOKEN']='FIXTURE_PRIVATE_TOKEN';os.environ['HOME']=str(r)
 directory=r/'.credentials'/'aliyun-adb-reverse-20261113';directory.mkdir(mode=0o700,parents=True)
 key=directory/'adbkey';key.write_text('fixture private key');key.chmod(0o600)
 auth={'key_path':str(key),'key_sha256':hashlib.sha256(key.read_bytes()).hexdigest()}
 receipt=r/'startup-auth.json';receipt.write_text(json.dumps({'protocol':'device-epoch-clean-startup/v1','scope':{'existing_adb_auth':auth}}));receipt.chmod(0o600)
 expected={'protocol':'device-epoch-fence-startup-verification/v1','authorized':True,'action':'start_private_server',
  'instance_id':p['instance_id'],'endpoint':p['endpoint'],'source_commit':'a'*40,
  'registry_sha256':hashlib.sha256((r/'config/adb-host-instances.json').read_bytes()).hexdigest(),
  'policy_sha256':hashlib.sha256(path.read_bytes()).hexdigest(),'existing_adb_auth':auth}
 run=lambda *args,**kw:subprocess.CompletedProcess(args,0,json.dumps(expected),'')
 assert i.authorize_start(p,str(path),str(receipt),run)==expected
 assert i.clean_authenticated_environment(expected,{'HOME':str(r),'ADB_VENDOR_KEYS':'wrong','BRAIN_INTERNAL_TOKEN':'private'})=={'HOME':str(r),'ADB_VENDOR_KEYS':str(key)}
 s.validate_host=lambda *args:None;s.load_policy=lambda *args:p
 i.authorize_start=lambda *args:expected;s.route.instance_module=lambda:i
 s.ensure_absent=lambda *args:None;s.check_client=lambda *args:None
 seen=[]
 def daemon(*_args,**options):
  seen.append(options['env'])
  return SimpleNamespace(pid=99,wait=lambda:0,poll=lambda:0)
 s.subprocess.Popen=daemon;s.run_service(p,str(path),str(receipt))
 assert len(seen)==1 and seen[0]['ADB_VENDOR_KEYS']==str(key) and 'BRAIN_INTERNAL_TOKEN' not in seen[0]
 key.chmod(0o644);rejected(lambda:i.clean_authenticated_environment(expected,{}),'ADB_INSTANCE_FILE')
 key.chmod(0o600)
 key.write_text('changed');rejected(lambda:i.clean_authenticated_environment(expected,{}),'CLEAN_STARTUP_KEY')
`));

test('注册手机从硬件号进入固定 epoch verifier 时，控制器及校验子进程均无需继承 Brain 凭据',()=>py(diagnosticSetup+String.raw`
import subprocess,time
with tempfile.TemporaryDirectory() as d:
 r,p,policy=fixture(d);i=load(r,'adb-host-instance-policy')
 os.environ.pop('BRAIN_INTERNAL_TOKEN',None)
 run=r/RUN;run.mkdir(mode=0o700);_,digest=frozen_run(run)
 identity={'protocol':'commander-foundation-v1','task_id':TASK,'run_id':RUN,'verifier_release':{'source_commit':'a'*40},'definition_sha256':'c'*64,'runtime_revision':'d'*64}
 frozen={'foundation_worker':identity,'deployment':{'source_commit':'a'*40},'collection_phone_scope':{'source_commit':'a'*40},'files':{'registered-activity-binding.json':'e'*64}}
 def save():
  (run/'run-definition.json').write_text(json.dumps({**frozen,'snapshot_sha256':digest(frozen)}))
 save()
 manifest={'run':{**identity,'input':{'run_tag':RUN},'deadline_ms':int(time.time()*1000)+60000},'profile':{'cwd':str(run/'bundle')}}
 m=run/'manifest.json';m.write_text(json.dumps(manifest));m.chmod(0o600)
 answer={'protocol':'device-epoch-fence-admission/v1','authorized':True,'epoch_id':'current','task_id':TASK,'run_id':RUN,'source_commit':'a'*40,'instance_id':p['instance_id'],'endpoint':p['endpoint'],'serial':'hardware','adb_serial':'127.0.0.1:15555','old_route_absent':True,'original_execution_stopped':False,'android_internal':'not_attested'}
 def verifier(args,**kwargs):
  assert args[-3:]==['verify-epoch','--run-dir',str(run)] and 'BRAIN_INTERNAL_TOKEN' not in kwargs['env']
  return subprocess.CompletedProcess(args,0,json.dumps(answer),'')
 assert i.authorize_epoch(p,'hardware',str(run),verifier)==answer
 rejected(lambda:i.authorize_epoch(p,'wrong',str(run),verifier),'EPOCH_AUTHORITY')
 wrong=lambda a,**k:subprocess.CompletedProcess(a,0,json.dumps({**answer,'task_id':RUN}),'')
 rejected(lambda:i.authorize_epoch(p,'hardware',str(run),wrong),'EPOCH_AUTHORITY')

 # The recovery proof must cross the same fixed Python/Node boundary with the
 # real flock descriptor, and unauthorized handles must not spawn the verifier.
 from types import SimpleNamespace
 i.pwd.getpwuid=lambda *_:SimpleNamespace(pw_dir=str(r))
 lock_root=r/'.local/share/zenithjoy/phone-locks';lock_root.mkdir(parents=True,mode=0o700)
 guard=lock_root/'hardware.guard'
 fd=os.open(guard,os.O_RDWR|os.O_CREAT,0o600)
 os.environ['DOUYIN_LOCK_GUARD_FD']=str(fd)
 i.fcntl.flock(fd,i.fcntl.LOCK_EX|i.fcntl.LOCK_NB)
 def recovery_verifier(args,**kwargs):
  assert kwargs['pass_fds']==(fd,) and kwargs['env']['ZJ_REGISTERED_PREFLIGHT_FD']==str(fd)
  assert 0<int(kwargs['env']['ZJ_REGISTERED_PREFLIGHT_DEADLINE_MS'])-int(time.time()*1000)<=45000
  return verifier(args,**kwargs)
 assert i.authorize_epoch(p,'hardware',str(run),recovery_verifier,registered_preflight=True)==answer
 def recovery_timeout(args,**kwargs):
  raise subprocess.TimeoutExpired(args,kwargs['timeout'])
 rejected(lambda:i.authorize_epoch(p,'hardware',str(run),recovery_timeout,registered_preflight=True),
          'ADB_INSTANCE_VERIFIER_TIMEOUT')
 foreign_fd=os.open(guard,os.O_RDWR)
 os.environ['DOUYIN_LOCK_GUARD_FD']=str(foreign_fd)
 def no_verifier(*args,**kwargs): raise AssertionError('no verifier for wrong guard')
 rejected(lambda:i.authorize_epoch(p,'hardware',str(run),no_verifier,registered_preflight=True),
          'ADB_INSTANCE_VERIFIER_EPOCH_LOCAL_HANDOFF')
 os.close(foreign_fd);os.close(fd);os.environ.pop('DOUYIN_LOCK_GUARD_FD')

 frozen['files']={};save()
 rejected(lambda:i.authorize_epoch(p,'hardware',str(run),verifier),'CREDENTIAL_REQUIRED')
`));
