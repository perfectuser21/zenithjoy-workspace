import {execFile} from 'node:child_process';
import {lstatSync, realpathSync} from 'node:fs';
import {dirname, isAbsolute} from 'node:path';
import {promisify} from 'node:util';

const execute=promisify(execFile);
const failure=reason=>Error('NATIVE_MEDIA_WITNESS_'+reason);
const environment=['ADB','ADB_SERVER_SOCKET','SCRCPY_SERVER_PATH','DYLD_LIBRARY_PATH'];

// 系统 Python 只桥接 Darwin 的 libproc、sysctl 和 kqueue。仅检查指定文件的持有者，
// 不启动录制，不向录制进程发信号，不输出参数、环境、路径或进程标识。
const observer=String.raw`
import ctypes as c, errno, hashlib, json, os, select, signal, stat, struct, sys, time

lib=c.CDLL('/usr/lib/libproc.dylib',use_errno=True)
sysctl=c.CDLL('/usr/lib/libSystem.B.dylib').sysctl
cfg=json.load(sys.stdin)
signal.setitimer(signal.ITIMER_REAL,max(.001,cfg['deadline']/1000-time.time()))
media,command=cfg['media'],cfg['command']
uid=os.getuid()
limit=32*1024*1024

def need(ok,code):
    if not ok:
        print(json.dumps({'error':code}))
        sys.exit(0)

def identity(s):
    return s.st_dev,s.st_ino

def stamp(s):
    return identity(s),s.st_size,s.st_mtime_ns,s.st_ctime_ns

def digest(fd,s):
    need(0<s.st_size<=limit,'SIZE')
    result=hashlib.sha256()
    remaining=s.st_size
    while remaining:
        block=os.read(fd,min(remaining,262144))
        need(block,'FILE')
        remaining-=len(block)
        result.update(block)
    need(stamp(os.fstat(fd))==stamp(s),'FILE')
    return result.hexdigest()

def binary():
    need(os.path.realpath(command)==command,'BINARY')
    fd=os.open(command,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    try:
        s=os.fstat(fd)
        need(stat.S_ISREG(s.st_mode) and digest(fd,s)==cfg['sha256'],'BINARY')
        return stamp(s)
    finally:
        os.close(fd)

def holders():
    # PROC_ALL_PIDS；缓冲区满时无法证明单一写入者。
    buf=(c.c_int*16384)()
    n=lib.proc_listpidspath(1,0,os.fsencode(media),0,buf,c.sizeof(buf))
    need(0<=n<c.sizeof(buf) and n%4==0,'WRITER_LIST')
    ids=buf[:n//4]
    need(os.getpid() in ids,'FILE')
    return set(ids)-{os.getpid()}

def writing_fd(pid,target):
    buf=c.create_string_buffer(65536)
    n=lib.proc_pidinfo(pid,1,0,buf,len(buf)) # PROC_PIDLISTFDS
    if n==0 and c.get_errno()==errno.ESRCH:
        return None
    need(0<n<len(buf) and n%8==0,'WRITER_FD_LIST')
    matches=[]
    for fd,kind in struct.iter_unpack('=iI',buf.raw[:n]):
        if kind!=1: # PROX_FDTYPE_VNODE
            continue
        info=c.create_string_buffer(176) # Darwin vnode_fdinfo
        count=lib.proc_pidfdinfo(pid,fd,1,info,len(info))
        if count==0 and c.get_errno() in (errno.EBADF,errno.ESRCH):
            continue # 列出描述符之后正好关闭，需另行确认原件不再被持有
        need(count==len(info),'WRITER_FD_INFO')
        flags,shared,offset=struct.unpack_from('=IIq',info)
        dev,ino=struct.unpack_from('=I4xQ',info,24)
        if (dev,ino)==target and flags&2: # FWRITE
            need(not shared&1,'WRITER_SHARED')
            matches.append((fd,offset))
    need(len(matches)<=1,'WRITER_DUPLICATE')
    return matches[0] if matches else None

def process(pid):
    info=c.create_string_buffer(136) # PROC_PIDTBSDINFO / proc_bsdinfo
    need(lib.proc_pidinfo(pid,3,0,info,len(info))==len(info),'WRITER_PROCESS')
    actual,owner=struct.unpack_from('=I4xI',info,12)
    sec,usec=struct.unpack_from('=QQ',info,120)
    since=sec*1000000+usec
    need(actual==pid and owner==uid and since>=cfg['startedMs']*1000,'WRITER_IDENTITY')
    path=c.create_string_buffer(4096)
    need(lib.proc_pidpath(pid,path,len(path))>0 and path.value==os.fsencode(command),'BINARY')
    return since

def arguments(argv):
    aliases={'-s':'--serial','-r':'--record','-b':'--video-bit-rate','-m':'--max-size'}
    flags={'--no-window','--no-playback','--no-video-playback','--no-audio-playback',
           '--no-control','-n','--audio-dup','--require-audio','--force-adb-forward',
           '--no-clipboard-autosync','--no-mouse-hover','--no-cleanup','--no-power-on'}
    values={'--serial','--record','--time-limit','--audio-source','--video-source',
            '--video-bit-rate','--audio-bit-rate','--max-size','--max-fps','--video-codec',
            '--audio-codec','--record-format','--display-id','--verbosity','--crop'}
    opts={}
    args=iter(argv)
    for arg in args:
        if arg in flags:
            continue
        key,eq,value=arg.partition('=')
        key=aliases.get(key,key)
        need(key in values and key not in opts,'ARGS')
        value=value if eq else next(args,None)
        need(value and not value.startswith('-'),'ARGS')
        opts[key]=value
    expected={'--serial':cfg['serial'],'--record':media,'--time-limit':str(cfg['seconds']),
              '--audio-source':'playback'}
    need(all(opts.get(k)==v for k,v in expected.items()) and opts.get('--video-source','display')=='display','ARGS')

def binding(pid):
    # CTL_KERN / KERN_PROCARGS2；按 argc 拆分，环境只比对路由涉及的字段。
    mib=(c.c_int*3)(1,49,pid)
    buf=c.create_string_buffer(1024*1024)
    n=c.c_size_t(len(buf))
    need(sysctl(mib,3,buf,c.byref(n),None,0)==0 and 4<n.value<=len(buf),'ARGS')
    argc=struct.unpack_from('=i',buf)[0]
    raw=buf.raw[4:n.value]
    path,sep,rest=raw.partition(b'\0')
    need(path==os.fsencode(command) and sep and 1<argc<128,'BINARY')
    parts=rest.lstrip(b'\0').split(b'\0',argc)
    need(len(parts)==argc+1 and parts[0]==path,'ARGS')
    arguments([os.fsdecode(v) for v in parts[1:argc]])
    env={}
    for pair in parts[-1].split(b'\0'):
        key,eq,value=pair.partition(b'=')
        if os.fsdecode(key) in cfg['env']:
            need(eq and os.fsdecode(key) not in env,'ENV')
            env[os.fsdecode(key)]=os.fsdecode(value)
    need(env==cfg['env'],'ENV')
    return parts[:argc]

def checked_file(fd,locked=True):
    directory=os.path.dirname(media)
    parent=os.lstat(directory)
    need(stat.S_ISDIR(parent.st_mode) and not parent.st_mode&0o077 and parent.st_uid==uid
         and list(map(str,identity(parent)))==cfg['directory'] and os.path.realpath(media)==media,'FILE')
    s=os.fstat(fd)
    need(stat.S_ISREG(s.st_mode) and s.st_nlink==1 and s.st_uid==uid and not s.st_mode&0o022 and
         identity(s)==identity(os.lstat(media)) and s.st_birthtime*1000>=cfg['startedMs'],'FILE')
    need(not locked or stat.S_IMODE(s.st_mode)==0o400,'FILE_MODE')
    need(s.st_size<=limit,'SIZE')
    return s

def observe():
    original=binary()
    if cfg['notify']:
        print('R',end='',flush=True)
    while True:
        try:
            os.lstat(media)
            break
        except FileNotFoundError:
            time.sleep(.03)
    fd=os.open(media,os.O_RDONLY|os.O_NONBLOCK|os.O_NOFOLLOW)
    opened=time.monotonic()
    first=checked_file(fd,False)
    q=select.kqueue()
    changes=select.KQ_NOTE_DELETE|select.KQ_NOTE_RENAME|select.KQ_NOTE_LINK|select.KQ_NOTE_REVOKE
    q.control([select.kevent(fd,filter=select.KQ_FILTER_VNODE,flags=select.KQ_EV_ADD,fflags=changes)],0,0)
    ids=holders()
    need(len(ids)==1,'WRITER_INITIAL')
    pid=next(iter(ids))
    # NOTE_EXITSTATUS 让观察者获得非子进程的 wait 状态，不能仅凭 PID 消失判定成功。
    exit_flags=select.KQ_NOTE_EXIT|0x04000000
    q.control([select.kevent(pid,filter=select.KQ_FILTER_PROC,flags=select.KQ_EV_ADD,
                             fflags=exit_flags|select.KQ_NOTE_EXEC)],0,0)
    since=process(pid)
    need(first.st_birthtime*1000000>=since,'FILE')
    argv=binding(pid)
    # 先确认独占写句柄再收回新写入权限，已有录制句柄可以继续写。
    initial=writing_fd(pid,identity(first))
    need(initial,'WRITER_MISSING')
    checked_file(fd,False)
    os.fchmod(fd,0o400)
    changes|=select.KQ_NOTE_ATTRIB
    q.control([select.kevent(fd,filter=select.KQ_FILTER_VNODE,flags=select.KQ_EV_ADD,fflags=changes)],0,0)
    checked_file(fd)
    stopped=None
    samples=growth=0
    previous=closed=None
    size=first.st_size
    while True:
        # 列举持有者和读取文件描述符不是原子操作。两处都可能先看到关闭。
        writer=writing_fd(pid,identity(first)) if ids and closed is None else None
        if writer:
            need(process(pid)==since and binding(pid)==argv,'WRITER_CHANGED')
            need(stamp(os.lstat(command))==original,'BINARY')
            number,offset=writer
            need(number==initial[0],'WRITER_CHANGED')
            size=checked_file(fd).st_size
            if previous:
                old_number,old_offset,old_size=previous
                need(number==old_number and size>=old_size,'FILE_DRIFT')
                if size>old_size and offset>old_offset:
                    growth+=1
            previous=number,offset,size
            samples+=1
        else:
            # 录制器可先关文件再清理连接。冻结原件，直至绑定的进程正常退出。
            if closed is None:
                need(previous,'WRITER_MISSING')
                stopped=time.monotonic()
                closed=stamp(checked_file(fd))
                q.control([select.kevent(fd,filter=select.KQ_FILTER_VNODE,flags=select.KQ_EV_ADD,
                                         fflags=changes|select.KQ_NOTE_WRITE)],0,0)
                need(not holders(),'WRITER_REOPEN')
            need(stamp(checked_file(fd))==closed,'FILE_AFTER_CLOSE')
        events=q.control(None,2,.1)
        if not events:
            ids=holders()
            need(ids<={pid},'WRITER_MULTIPLE')
            need(not closed or not ids,'WRITER_REOPEN')
            events=q.control(None,2,0)
        if events:
            need(len(events)==1 and events[0].filter==select.KQ_FILTER_PROC,'FILE_EVENT')
            event=events[0]
            need(event.ident==pid and event.fflags==exit_flags and event.data==0,'EXIT')
            break
    need(growth>=(2 if cfg['seconds']>=3 else 1) and samples>=2,'GROWTH')
    # 仅计原件打开至关闭，排除准备阶段和连接清理。为首次发现及录制启动留有限误差。
    final=checked_file(fd)
    # 观察进程被调度挂起或写入者空等，均不能把末次写入以后的时间算进录制。
    observed=min((stopped or time.monotonic())-opened,final.st_mtime_ns/1e9-first.st_birthtime)
    need(observed>=cfg['seconds']-min(3,cfg['seconds']*.2),'DURATION')
    need(final.st_size>=size and (closed is None or stamp(final)==closed),'FILE_AFTER_CLOSE')
    need(not holders(),'WRITER_REMAINING')
    need(binary()==original,'BINARY')
    sha=digest(fd,final)
    need(stamp(checked_file(fd))==stamp(final) and not q.control(None,1,0),'FILE')
    print(json.dumps(dict(sha256=sha,bytes=final.st_size,samples=samples)))

observe()
`;

export async function witnessRecording({route,media,seconds,deadline,signal,startedMs,onReady}){
  if(signal?.aborted) throw failure('ABORT');
  if(!Number.isSafeInteger(deadline) || deadline<=Date.now()) throw failure('DEADLINE');
  if(process.platform!=='darwin') throw failure('PLATFORM');
  if((onReady!==undefined && typeof onReady!=='function') || !Array.isArray(route?.args)) throw failure('INPUT');
  const index=route.args.indexOf('-s');
  const serial=route?.args?.[index+1];
  if(!Number.isSafeInteger(startedMs) || startedMs<=0 || startedMs>Date.now() ||
      !Number.isSafeInteger(seconds) || seconds<1 || seconds>300 ||
      !isAbsolute(media??'') || !media.endsWith('.mkv') || !isAbsolute(route?.command??'') ||
      !/^[a-f0-9]{64}$/.test(route.sha256) || index<0 ||
      route.args.lastIndexOf('-s')!==index || !/^[a-zA-Z0-9_.:][a-zA-Z0-9_.:-]*$/.test(serial??'') ||
      !environment.every(k=>typeof route.env?.[k]==='string' && route.env[k])) throw failure('INPUT');
  const env=Object.fromEntries(environment.map(k=>[k,route.env[k]]));
  const dir=dirname(media);
  let parent;
  try {
    parent=lstatSync(dir,{bigint:true});
    if(realpathSync(dir)!==dir || !parent.isDirectory() || (parent.mode&0o077n) ||
        parent.uid!==BigInt(process.getuid())) throw failure('DIRECTORY');
    if(lstatSync(media,{throwIfNoEntry:false})) throw failure('EXISTS');
  }catch(error){
    if(error.code) throw failure('DIRECTORY');
    throw error;
  }
  const input={media,seconds,startedMs,serial,env,command:route.command,sha256:route.sha256,
    deadline,notify:!!onReady,directory:[String(parent.dev),String(parent.ino)]};
  let result,readyFailed=false,readyDone=!onReady;
  try {
    const pending=execute('/usr/bin/python3',['-I','-S','-c',observer],{
      signal,timeout:Math.max(1,Math.min(2147483647,deadline-Date.now())),maxBuffer:4096,
      killSignal:'SIGKILL',env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},
    });
    pending.child.stdin.on('error',()=>pending.child.kill('SIGKILL'));
    if(onReady) pending.child.stdout.once('data',async chunk=>{
      if(chunk.toString()[0]!=='R') return;
      try {
        if(signal?.aborted || Date.now()>=deadline || lstatSync(media,{throwIfNoEntry:false})) throw failure('READY');
        await onReady();
        readyDone=true;
      }catch{
        readyFailed=true;
        pending.child.kill('SIGKILL');
      }
    });
    pending.child.stdin.end(JSON.stringify(input));
    const {stdout}=await pending;
    result=JSON.parse(onReady && stdout.startsWith('R')?stdout.slice(1):stdout);
  }catch(error){
    if(readyFailed && !signal?.aborted && Date.now()<deadline) throw failure('READY');
    throw failure(signal?.aborted?'ABORT':error.killed || error.signal==='SIGALRM' || Date.now()>=deadline?'DEADLINE':'UNKNOWN');
  }
  if(signal?.aborted) throw failure('ABORT');
  if(Date.now()>=deadline) throw failure('DEADLINE');
  if(result.error) throw failure(result.error);
  if(!readyDone || readyFailed) throw failure('READY');
  const {sha256,bytes,samples}=result;
  if(!/^[a-f0-9]{64}$/.test(sha256) || !Number.isSafeInteger(bytes) || bytes<1 ||
      !Number.isSafeInteger(samples) || samples<2) throw failure('UNKNOWN');
  return {sha256,bytes,samples,elapsedMs:Date.now()-startedMs};
}
