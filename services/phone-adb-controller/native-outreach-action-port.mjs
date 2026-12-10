// 宿主仅取当前原件和提交 Agent 已选的一次点击。没有导航、文本录入或整段手机流程。
import fs from 'node:fs';
import path from 'node:path';
import {homedir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {inspectLease} from './registered-phone-lease.mjs';
import {privateDirectory,readLocalFile} from './registered-phone-evidence.mjs';
import {artifact,commitPrepared,deviceReads,files,need,readArtifact,readOrder,readSendEvidence,regular,selected,senderProof,sha,write} from './registered-activity/managed-send-evidence.mjs';
const exec=promisify(execFile);
const roles=['sender','baseline','draft','recipient','returned'];
function withDirectory(binding,create) {
  need(typeof binding.resource.authorization_state_root==='string','NATIVE_ACTION_UNAVAILABLE');
  const root=privateDirectory(binding.resource.authorization_state_root);
  const base=privateDirectory(path.join(root,'native-outreach'),create);
  const run_directory=privateDirectory(path.join(base,binding.run_id),create);
  return {...binding,run_directory};
}
async function localPhone(binding,fn) {
  need(binding.requested_observation_mode!=='vision_only','PIXELS_ONLY_COMMIT_UNAVAILABLE');
  const c=binding.resource.context;
  need(c.transport==='local' && c.android_package==='com.ss.android.ugc.aweme' &&
    path.dirname(c.phone_controller)===c.runtime_root && /^[\w-]+$/.test(c.profile),'HOST');
  for(const key of ['phone_controller','phone_registry','adb_host_config','python'])
    need(sha(readLocalFile(c[key],32*1024*1024))===c[key+'_sha256'],'HOST_PIN');
  const capture=privateDirectory(path.join(binding.run_directory,'capture'),true);
  const evidenceRoot=privateDirectory(path.join(privateDirectory(path.join(capture,'evidence'),true),c.profile),true);
  const env={HOME:homedir(),PATH:'/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin',
    LANG:'en_US.UTF-8',DOUYIN_REGISTERED_GUARD:'1',DOUYIN_PHONE_TMP_ROOT:capture,
    DOUYIN_PHONE_REGISTRY:c.phone_registry,DOUYIN_PYTHON_BIN:c.python,ZJ_ADB_HOST_CONFIG:c.adb_host_config};
  const command=async(args,extra={})=>{
    const budget=binding.deadline_ms-Date.now();need(budget>0,'DEADLINE');
    const {stdout}=await exec(c.phone_controller,['--profile',c.profile,...args],{
      env:{...env,...extra},encoding:'utf8',timeout:Math.min(30000,budget),maxBuffer:1024*1024,killSignal:'SIGTERM'});
    return stdout.trim();
  };
  const lease=async()=>{
    const current=await inspectLease(binding,{context:c,call:args=>command(args)});
    need(current.central_owner===binding.task_id && Date.parse(current.expires_at)>Date.now() &&
      [binding.run_id,'native-'+binding.run_id,'registered-'+binding.run_id].includes(current.local_owner) &&
      current.local.startsWith('lock=held owner='+current.local_owner+' '),'NATIVE_DEVICE_OWNER');
    return current.local_owner;
  };
  const owner=await lease();
  return fn({owner,evidenceRoot,controller:async(args,options={})=>{
    const extra={};
    if(args[0]==='tap-evidence'){
      need(await lease()===owner && options.outwardDeadlineMs<=binding.deadline_ms && options.outwardDeadlineMs>Date.now() &&
        /^foreground=[^\r\n\0]+$/.test(options.outwardForeground) && /^[a-f0-9]{64}$/.test(options.outwardScreenSha256),'OUTWARD_BOUNDARY');
      Object.assign(extra,{DOUYIN_OUTWARD_DEADLINE_MS:String(options.outwardDeadlineMs),DOUYIN_OUTWARD_FOREGROUND:options.outwardForeground,
        DOUYIN_OBSERVATION_MODE:'vision_only',DOUYIN_OUTWARD_SCREEN_SHA256:options.outwardScreenSha256});
    }else need(['foreground','ui-tree-once','account-current','snapshot-evidence'].includes(args[0]),'READ_OPERATION');
    return command(['--lock-owner',owner,...args],extra);
  }});
}
function scoped(order,binding,active=true) {
  return sha(JSON.stringify([binding.tenant_id,binding.machine_id,binding.resource.context.company_id,readOrder(order,binding,active)]));
}
export function createOutreachActionPort({session=localPhone,pause=delay,revalidate}={}) {
  const request={activityKey:'send_dm'};
  function reader(b,order,host,dir) {
    return deviceReads({binding:b,dir,request,visual:false,controller:host.controller,evidenceRoot:host.evidenceRoot,order});
  }
  async function screen(host) {
    const name='native-'+randomUUID();
    await host.controller(['snapshot-evidence',name]);
    return sha(regular(path.join(host.evidenceRoot,name+'.png'),32*1024*1024));
  }
  function locked(dir,fn){
    const lock=path.join(dir,'native-active');
    fs.mkdirSync(lock,{mode:0o700});
    return Promise.resolve().then(fn).finally(()=>fs.rmdirSync(lock));
  }
  const read=async binding=>{
    const b=withDirectory(binding,false);
    const dir=privateDirectory(path.join(b.run_directory,'managed-dm-evidence'));
    const proof=await readSendEvidence({binding:b});
    if(proof.status==='unknown')return proof;
    const attempt=JSON.parse(regular(path.join(dir,'attempt.json')));
    const observed=JSON.parse(regular(path.join(dir,'observed.json')));
    const selection=JSON.parse(regular(path.join(dir,'native-submitted.json')));
    const stateBytes=regular(path.join(dir,'native-observations.json'));
    need(selection.originals_sha256===sha(stateBytes),'ORIGINALS_CHANGED');
    const state=JSON.parse(stateBytes);
    need(state.scope===scoped(attempt.order,b,false) && state.events.length===roles.length &&
      roles.every((role,i)=>role===state.events[i].role && selection.evidence[role]===state.events[i].id),'ORIGINALS_CHANGED');
    const [sender,baseline,draft,recipient,returned]=state.events.map(e=>e.ref);
    senderProof(regular(readArtifact(dir,sender)).toString(),attempt.order);
    const {check}=reader(b,attempt.order,{},dir);
    check('focus',baseline);check('ready',draft,baseline);check('identity',recipient);
    selected(check('ready',returned,baseline),selection.send_bounds,false);
    need(returned.sha256===observed.before.sha256 && state.events[4].screen_sha256===proof.before_png_sha256,'RETURNED_ORIGINAL_CHANGED');
    return {...proof,originals_sha256:selection.originals_sha256};
  };
  return {
    ready:async binding=>{
      need(binding.requested_observation_mode!=='vision_only','PIXELS_ONLY_COMMIT_UNAVAILABLE');
      const b=withDirectory(binding,true);
      await session(b,async host=>need(host.owner && typeof host.controller==='function','NATIVE_DEVICE_OWNER'));
      return true;
    },
    observe:async({binding,order,role})=>{
      const b=withDirectory(binding,true),dir=files(b),scope=scoped(order,b);
      need(roles.includes(role),'OBSERVATION_ROLE');
      return locked(dir,async()=>{
        need(!fs.existsSync(path.join(dir,'attempt.json')),'ATTEMPT_EXISTS');
        const statePath=path.join(dir,'native-observations.json');
        const state=fs.existsSync(statePath)?JSON.parse(regular(statePath)):{scope,events:[]};
        need(scope===state.scope,'ORDER_CHANGED');
        const index=roles.indexOf(role);
        need(index<=state.events.length,'OBSERVATION_SEQUENCE');
        return session(b,async host=>{
          const obs=reader(b,order,host,dir),id='native-'+randomUUID();
          await obs.foreground();
          let ref,screen_sha256;
          if(role==='sender'){
            const text=await host.controller(['account-current',id,'--verify-own-profile']);
            senderProof(text,order);ref=artifact(dir,id+'.txt',text);
          }else {
            const mode={baseline:'focus',draft:'ready',recipient:'identity',returned:'ready'}[role];
            if(role==='returned')screen_sha256=await screen(host);
            ref=await obs.snap(mode);
            obs.check(mode,ref,index>1?state.events[1].ref:null);
            if(role==='returned')need(screen_sha256===await screen(host),'RETURNED_SCREEN_CHANGED');
          }
          state.events.splice(index,Infinity,{id,role,ref,screen_sha256});
          write(dir,'native-observations.json',JSON.stringify(state),true);
          return {role,reference:id};
        });
      });
    },
    submit:async({binding,order,input,reserve})=>{
      const b=withDirectory(binding,true),dir=files(b);
      return locked(dir,async()=>{
        need(!fs.existsSync(path.join(dir,'attempt.json')),'ATTEMPT_EXISTS');
        const state=JSON.parse(regular(path.join(dir,'native-observations.json')));
        need(state.scope===scoped(order,b) && state.events.length===roles.length &&
          roles.every((role,i)=>state.events[i].role===role && state.events[i].id===input.evidence[role]),'ORIGINALS_CHANGED');
        const [sender,baseline,draft,recipient,returned]=state.events.map(e=>e.ref);
        return session(b,async host=>{
          const obs=reader(b,order,host,dir);
          senderProof(regular(path.join(dir,sender.name)).toString(),order);
          for(const [mode,ref] of [['focus',baseline],['ready',draft],['identity',recipient]])
            obs.check(mode,ref,mode==='ready'?baseline:null);
          selected(obs.check('ready',returned,baseline),input.send_bounds,false);
          need(await screen(host)===state.events[4].screen_sha256,'RETURNED_SCREEN_CHANGED');
          const current=await obs.snap('ready');
          need(current.sha256===returned.sha256,'RETURNED_TREE_CHANGED');
          const controller=async(argv,options)=>{
            if(argv[0]==='tap-evidence')await revalidate();
            return host.controller(argv,{...options,outwardScreenSha256:state.events[4].screen_sha256});
          };
          const bytes=regular(path.join(dir,'native-observations.json'));
          write(dir,'native-submitted.json',JSON.stringify({...input,originals_sha256:sha(bytes)}));
          return commitPrepared({binding:b,dir,request,owner:host.owner,order:readOrder(order,b),visual:false,returned,recipient,baseline,
            state:{sender},input,reserve,controller,evidenceRoot:host.evidenceRoot,foreground:obs.foreground,snap:obs.snap,check:obs.check,pause});
        });
      });
    },
    read
  };
}
