#!/usr/bin/env python3
"""只读实际发布skill及xian控制器；原安装revision与最终源码等价分别记录。"""
import hashlib,json,re,shlex,subprocess
from pathlib import Path

ATTACHMENTS = (
 '.agents/skills/multi-platform-publish/SKILL.md',
 '.agents/skills/multi-platform-publish/scripts/publish_catalog.py',
 '.agents/skills/multi-platform-publish/scripts/test_publish_catalog.py',
 '.github/workflows/scripts/smoke/codex-publish-catalog-smoke.sh',
 'services/phone-adb-controller/__tests__/media-push-text-input.test.mjs',
 'services/phone-adb-controller/__tests__/text-input-focus.test.mjs',
)
CONTROLLERS = ('services/phone-adb-controller/douyin-phone-adb','services/phone-adb-controller/text-input-focus.py')
REMOTE = r'''
import json,hashlib,socket
from pathlib import Path
home=Path.home();root=home/'bin-harvest';p=root/'deployment-manifest.json';raw=p.read_bytes();m=json.loads(raw)
if socket.gethostname().split('.')[0]!='mac-mini-m4-xian':raise ValueError('错误xian hostname')
rows=[]
for f in m['files']:
 relative=Path(f['deployed_path'])
 if relative.is_absolute() or '..' in relative.parts:raise ValueError('manifest路径越界')
 path=root/relative
 if path.is_symlink():raise ValueError('runtime文件不应是链接')
 h=hashlib.sha256(path.read_bytes()).hexdigest()
 if h!=f['content_sha256']:raise ValueError('现有xian正式manifest漂移: '+f['path'])
 rows.append(dict(f,actual_path=str(path),actual_sha256=h))
pairs=[]
for name in ('douyin-phone-adb','text-input-focus.py'):
 for folder in ('bin-harvest','.local/bin'):
  f=home/folder/name
  if f.is_symlink():raise ValueError('controller执行路径不应是链接')
  pairs.append(dict(path=str(f),repo_path='services/phone-adb-controller/'+name,sha256=hashlib.sha256(f.read_bytes()).hexdigest()))
if p.read_bytes()!=raw:raise ValueError('采集期间xian manifest切换')
print(json.dumps(dict(hostname=socket.gethostname(),manifest=m,manifest_sha256=hashlib.sha256(raw).hexdigest(),installed_files=rows,execution_copies=pairs)))
'''

# 只问同一 Codex Home 的实际技能目录，不开线程、不调用模型。
def codex_skills(home,cwd):
 import os,selectors,time
 home=home.resolve(strict=True);cwd=cwd.resolve(strict=True)
 codex=home/'.codex-team1'
 if not codex.is_dir() or codex.is_symlink():raise ValueError('Codex Home 不存在或为链接')
 env={'HOME':str(home),'CODEX_HOME':str(codex),'PATH':'/opt/homebrew/bin:/usr/bin:/bin'}
 with subprocess.Popen(['/opt/homebrew/bin/codex','app-server','--listen','stdio://'],cwd=cwd,env=env,
      stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,bufsize=0) as client,selectors.DefaultSelector() as sel:
  deadline=time.monotonic()+20;buf=b'';total=0
  sel.register(client.stdout,selectors.EVENT_READ)
  def call(number,method,args):
   nonlocal buf,total
   data=dict(method=method,params=args)
   if number:data['id']=number
   client.stdin.write((json.dumps(data)+'\n').encode())
   if not number:return
   while True:
    while b'\n' not in buf:
     if not sel.select(max(0,deadline-time.monotonic())):raise ValueError('Codex 技能读取超时')
     chunk=os.read(client.stdout.fileno(),65536);total+=len(chunk)
     if not chunk or total>8*1024*1024:raise ValueError('Codex 返回不完整或超限')
     buf+=chunk
    line,buf=buf.split(b'\n',1);result=json.loads(line)
    if 'id' not in result:continue
    if result['id']!=number or 'error' in result or not isinstance(result.get('result'),dict):raise ValueError('Codex 技能读取失败')
    return result['result']
  try:
   handshake=call(1,'initialize',dict(clientInfo=dict(name='zenithjoy_release',version='1.0.0')))
   if handshake.get('codexHome')!=str(codex):raise ValueError('Codex Home 不匹配')
   call(None,'initialized',{})
   entries=call(2,'skills/list',dict(cwds=[str(cwd)],forceReload=True))['data']
   if len(entries)!=1 or entries[0].get('cwd')!=str(cwd) or entries[0].get('errors') or not isinstance(entries[0].get('skills'),list):raise ValueError('Codex 技能目录不完整')
   return entries[0]['skills']
  finally:
   client.terminate()
   try:client.wait(timeout=3)
   except subprocess.TimeoutExpired:client.kill();client.wait(timeout=3)

def require_skill(skills,key,scope,target):
 rows=[info for info in skills if info.get('name')==key]
 if len(rows)!=1:raise ValueError('Codex 技能缺失或存在重名: '+key)
 info=rows[0]
 if info.get('scope')!=scope or info.get('enabled') is not True or info.get('pluginId') is not None or info.get('path')!=str(target) or target.resolve(strict=True)!=target:
  raise ValueError('官方实际skill来源、授权或安装根不符: '+key)
 return info

def loaded_publish(home):
 link=home/'.codex-team1/skills/multi-platform-publish'
 if not link.is_symlink():raise ValueError('Codex 发布技能必须指向安装包')
 target=link.resolve(strict=True)/'SKILL.md'
 return require_skill(codex_skills(home,home),'multi-platform-publish','user',target)

def codex_publish_identity(home, revision, read_regular):
 if not isinstance(revision,str) or not re.fullmatch('[0-9a-f]{40}',revision):
  raise ValueError('缺少固定发布版本')
 package=home/'.local/share/zenithjoy/publish-releases'/revision
 suffix=Path('.agents/skills/multi-platform-publish')
 root=package/suffix
 entry=home/'.codex-team1/skills/multi-platform-publish'
 if any(parent.is_symlink() for parent in (entry.parent,entry.parent.parent)) or not entry.is_symlink():
  raise ValueError('Codex 发布入口不是独立链接')
 if entry.readlink()!=root:
  raise ValueError('Codex 发布入口不是固定版本')
 skill=root/'SKILL.md'
 content=read_regular(home,skill.relative_to(home))
 if not content.strip():raise ValueError('Codex 技能正文为空')
 loaded=loaded_publish(home)
 if loaded['path']!=str(skill):raise ValueError('Codex 技能实际来源与固定版本不符')
 info=dict(loaded,source='codex',baseDir=str(root),filePath=str(skill),entry=str(entry),sha256=hashlib.sha256(content).hexdigest())
 return package,info

def v1_publish_identity(home):
 info=loaded_publish(home)
 root=Path(info['path']).parent;suffix=Path('.agents/skills/multi-platform-publish');package=root.parents[2]
 if root!=package/suffix or package.parent!=home/'.local/share/zenithjoy/publish-releases' or not re.fullmatch('[0-9a-f]{40}',package.name):raise ValueError('managed发布安装根不合法')
 return package,info

def collect_publish(home, entries, read_regular, expected_revision=None, *, protocol='phone-package-transaction-v1'):
 if protocol=='phone-package-transaction-v2':
  package,info=codex_publish_identity(home,expected_revision,read_regular)
  verifier=home/'.local/share/zenithjoy/leadgen-scripts/deployment-publish-release.mjs'
  read_regular(home,verifier.relative_to(home))
 elif protocol=='phone-package-transaction-v1':
  package,info=v1_publish_identity(home)
  verifier=home/'.openclaw/leadgen-scripts/deployment-publish-release.mjs'
 else:
  raise ValueError('未知发布观测协议')
 # 允许managed入口链接；落点与附件每段必须是真实普通文件，不能链接回checkout。
 current=home
 for part in package.relative_to(home).parts:
  current=current/part
  if current.is_symlink():raise ValueError('发布安装包落点不能经软链接')
 expected_revision=expected_revision or package.name
 if package.name!=expected_revision:raise ValueError('发布包不是本次固定业务版本')
 original_closure=read_regular(package,'publish-source-manifest.json')
 closure=json.loads(subprocess.check_output(['node',str(verifier),'verify',str(package),expected_revision],timeout=90))
 if closure.get('schema_version')!=1 or closure.get('source_repo')!='perfectuser21/zenithjoy-workspace' or closure.get('source_commit')!=expected_revision or not closure.get('files'):raise ValueError('发布闭包来源不符')
 closure_files={entry['path']:entry['sha256'] for entry in closure['files']}
 if len(closure_files)!=len(closure['files']) or not any(path.startswith('.skills-runtime/') for path in closure_files):raise ValueError('发布闭包缺少固定运行依赖')
 for path,expected in closure_files.items():
  if hashlib.sha256(read_regular(package,path)).hexdigest()!=expected:raise ValueError('发布依赖闭包漂移: '+path)
 remote=json.loads(subprocess.check_output(['ssh','-T','-o','BatchMode=yes','-o','ConnectTimeout=10','xian-m4','python3 -c '+shlex.quote(REMOTE)],timeout=30))
 measured={};locations={}
 for entry in entries:
  path=entry['path'];expected=entry['content_sha256']
  if path in closure_files and path not in CONTROLLERS:
   actual=hashlib.sha256(read_regular(package,path)).hexdigest()
   locations[path]=dict(kind='loaded_skill' if path.startswith('.agents/') else 'installed_verification_source',host='mmv',actual_path=str(package/path),installed_revision=package.name)
  elif path in CONTROLLERS:
   copies=[x for x in remote['execution_copies'] if x['repo_path']==path]
   if len(copies)!=2 or any(x['sha256']!=expected for x in copies):raise ValueError('两处真实controller执行字节与final binding不符: '+path)
   actual=copies[0]['sha256'];locations[path]=dict(kind='execution_copies',host='xian-m4',copies=copies,installed_revision=remote['manifest']['source_commit'])
  else:raise ValueError('未知发布binding路径')
  if actual!=expected:raise ValueError('发布安装文件与final binding不符: '+path)
  measured[path]=actual
  locations[path]['source_equivalence']=dict(expected_final_sha256=expected,actual_sha256=actual,matched=True)
 if read_regular(package,'publish-source-manifest.json')!=original_closure:raise ValueError('采集期间发布依赖闭包切换')
 if protocol=='phone-package-transaction-v2':
  if closure_files.get('.agents/skills/multi-platform-publish/SKILL.md')!=info['sha256']:
   raise ValueError('固定发布闭包与 Codex 技能不一致')
  if codex_publish_identity(home,expected_revision,read_regular)!=(package,info):
   raise ValueError('采集期间 Codex 发布入口发生变化')
 return dict(files=measured,locations=locations,official_skill_info=info,installed_package_revision=package.name,source_closure=dict(schema_version=1,source_repo=closure['source_repo'],source_commit=closure['source_commit'],skills_source=closure.get('skills_source'),file_count=len(closure_files),manifest_sha256=hashlib.sha256(original_closure).hexdigest()),xian_readback=remote)

import socket,sys

def read_regular(root, relative):
    parts = Path(relative).parts
    if not parts or Path(relative).is_absolute() or any(p in ('.', '..') for p in parts):
        raise ValueError('非法安装路径')
    current = root
    if current.is_symlink():
        raise ValueError('安装目录不能是软链接')
    for part in parts:
        current = current / part
        if current.is_symlink():
            raise ValueError('安装证据不能经软链接')
    if not current.is_file():
        raise ValueError('缺少已安装文件: ' + str(relative))
    return current.read_bytes()



def collect(spec, home):
 if socket.gethostname().split('.')[0] not in ('aad17-2','r10-7'):raise ValueError('实际机器不是MMV')
 protocol=spec.get('protocol','phone-package-transaction-v1')
 retired=protocol=='phone-package-transaction-v2'
 if not retired and protocol!='phone-package-transaction-v1':raise ValueError('未知整包观测协议')
 if retired:
  if 'commander_files' in spec or 'commander_releases' in spec:raise ValueError('新版不得混入旧 Commander 证据')
  manifest=spec['manifest'];local=spec['local_manifest'];ack=spec['xian_ack']
  if not local['files'] or any(not manifest.get(k) or manifest[k]!=local.get(k) or manifest[k]!=ack.get(k)
                              for k in ('source_repo','source_commit')):
   raise ValueError('双端安装版本不符')
  if ack.get('target')!='xian-m4' or not all(ack.get(k) for k in ('release_id','observation_id','environment')):
   raise ValueError('远端安装回执缺失')
  for rows in (manifest['files'],local['files']):
   if len(set(x['path'] for x in rows))!=len(rows):raise ValueError('安装组件重复')
  if not set(x['path'] for x in local['files'])<=set(x['path'] for x in manifest['files']):
   raise ValueError('聚合清单缺少本机组件')
  folders=('bin-harvest','.local/share/zenithjoy/leadgen-scripts')
 else:
  folders=('bin-harvest','.openclaw/leadgen-scripts')
 measured={};locations={};official={}
 for entry in spec['local_manifest']['files']:
  path=entry['path'];values=[]
  for folder in folders:
   relative=Path(entry['deployed_path'])
   if relative.is_absolute() or '..' in relative.parts:raise ValueError('安装组件路径越界')
   actual=hashlib.sha256(read_regular(home,Path(folder)/relative)).hexdigest()
   if actual!=entry['content_sha256']:raise ValueError('MMV本机执行包漂移: '+path)
   values.append(dict(path=str(home/folder/entry['deployed_path']),sha256=actual))
  measured[path]=actual;locations[path]=dict(kind='local_execution_copies',host='mmv',copies=values)
 if not retired:
  runtime=home/'.openclaw/commander';workspace=home/'.local/share/zenithjoy/commander'
  original=read_regular(runtime,'runtime-manifest.json');installed=json.loads(original)
  if installed.get('protocol')!='commander-v2' or installed.get('files')!=spec['commander_files'] or installed.get('releases')!=spec['commander_releases']:raise ValueError('Commander安装manifest与完整release不同')
  skills=codex_skills(home,workspace)
  for name,expected in spec['commander_files'].items():
   actual=hashlib.sha256(read_regular(runtime,name)).hexdigest()
   if actual!=expected:raise ValueError('Commander实际文件漂移: '+name)
   path='services/phone-adb-controller/commander/'+name;measured[path]=actual;locations[path]=dict(kind='commander_runtime',host='mmv',path=str(runtime/name))
   if name=='AGENTS.md' or name.startswith('skills/'):
    if hashlib.sha256(read_regular(workspace,'.agents/'+name if name.startswith('skills/') else name)).hexdigest()!=expected:raise ValueError('Commander工作区实际字节漂移')
   if name.startswith('skills/') and name.endswith('/SKILL.md'):
    key=name.split('/')[1]
    official[key]=require_skill(skills,key,'repo',workspace/'.agents'/name)
  canonical=json.dumps(spec['commander_files'],sort_keys=True,ensure_ascii=False,separators=(',',':')).encode()
  if installed.get('runtime_snapshot_sha256')!=hashlib.sha256(canonical).hexdigest():raise ValueError('Commander runtime snapshot漂移')
 extra=[entry for entry in spec['manifest']['files'] if entry['path'] in ATTACHMENTS+CONTROLLERS or entry['path'].startswith(('.agents/skills/multi-platform-publish/','.skills-runtime/')) or entry['path']=='.skills-source.json']
 publishing=collect_publish(home,extra,read_regular,spec['manifest']['source_commit'],protocol=protocol)
 for path,value in publishing['files'].items():
  if path in measured and measured[path]!=value:raise ValueError('跨主机同component执行字节不同')
  measured[path]=value;locations[path]=dict(publishing['locations'][path],local_copies=locations.get(path))
 xian=publishing['xian_readback']['manifest'];ack=spec['xian_ack']
 if any(xian.get(k)!=ack.get(k) for k in ('release_id','observation_id','source_repo','source_commit','target','environment')):raise ValueError('手机正式ACK与实际manifest不一致')
 files=[]
 for entry in spec['manifest']['files']:
  if measured.get(entry['path'])!=entry['content_sha256']:raise ValueError('完整release缺实机component: '+entry['path'])
  files.append(dict(entry))
 result=dict(source_repo=spec['manifest']['source_repo'],source_commit=spec['manifest']['source_commit'],
             files=files,observed_hostname=socket.gethostname(),locations=locations,publish_readback=publishing)
 if retired:
  result['protocol']=protocol
 else:
  if read_regular(runtime,'runtime-manifest.json')!=original:raise ValueError('采集期间Commander安装变化')
  result.update(official_work_commander_skills=official,installed_runtime_manifest_sha256=hashlib.sha256(original).hexdigest())
 return result

if __name__=='__main__':
 try:
  if sys.argv[1:]==['verify-publish']:print(json.dumps(loaded_publish(Path.home())))
  elif len(sys.argv)==1:print(json.dumps(collect(json.load(sys.stdin),Path.home()),ensure_ascii=False))
  else:raise ValueError('未知核验命令')
 except (OSError,ValueError,KeyError,subprocess.SubprocessError) as error:print(str(error),file=sys.stderr);sys.exit(1)
