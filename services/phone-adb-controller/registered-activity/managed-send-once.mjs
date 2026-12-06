import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {isDeepStrictEqual} from 'node:util';

const uiHelper=fileURLToPath(new URL('./managed-send-ui.py',import.meta.url));
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const need=(value,why)=>{if (!value) throw Error('MANAGED_DM_'+why);};
const required=['task_id','run_id','record_id','sender_douyin_id','target_douyin_id','profile_url','message','message_sha256','expires_at','nonce'];
const actions=['observe','open_target','open_native','open_menu','enter_chat','type_message','send_once'];
function selection(action,args) {
  const keys=['observe','open_target'].includes(action)?[]:action==='send_once'?['avatar_bounds','send_bounds']:['bounds'];
  need(Array.isArray(args) && args.length===(keys.length?1:0),'SELECTION');
  if(!keys.length)return {};
  need(typeof args[0]==='string' && args[0].length<=200,'SELECTION_SIZE');
  const input=JSON.parse(args[0]);
  need(input && Object.getPrototypeOf(input)===Object.prototype && isDeepStrictEqual(Object.keys(input).sort(),keys)
    && keys.every(k=>typeof input[k]==='string' && /^\[\d{1,5},\d{1,5}\]\[\d{1,5},\d{1,5}\]$/.test(input[k])),'SELECTION');
  return input;
}
function selected(control,bounds) {
  need(control.bounds===bounds,'SELECTED_NODE_CHANGED');
  return control.point;
}
function trustedDir(dir) {
  need(typeof dir==='string' && path.isAbsolute(dir) && fs.realpathSync(dir)===dir,'DIRECTORY');
  const st=fs.lstatSync(dir);
  need(st.isDirectory() && st.uid===process.getuid() && !(st.mode&0o022),'DIRECTORY_PERMISSIONS');
}
function files(binding) {
  trustedDir(binding.run_directory);
  const dir=path.join(binding.run_directory,'managed-dm-evidence');
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  trustedDir(dir);
  need(!(fs.lstatSync(dir).mode&0o077),'PRIVATE_DIRECTORY');
  return dir;
}
function regular(file,maximum=8*1024*1024) {
  need(fs.realpathSync(file)===file,'EVIDENCE_PATH');
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try {
    const st=fs.fstatSync(fd);
    need(st.uid===process.getuid() && st.isFile() && !(st.mode&0o022) && st.size>0 && st.size<=maximum,'EVIDENCE_SIZE');
    return fs.readFileSync(fd);
  }finally{fs.closeSync(fd);}
}
function write(dir,name,bytes,replace=false) {
  const staging=path.join(dir,randomUUID()+'.tmp'),dest=path.join(dir,name);
  const fd=fs.openSync(staging,'wx',0o600);
  try {
    try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
    if(replace)fs.renameSync(staging,dest);else fs.linkSync(staging,dest);
    const parent=fs.openSync(dir,fs.constants.O_RDONLY);
    try{fs.fsyncSync(parent);}finally{fs.closeSync(parent);}
  }finally{fs.rmSync(staging,{force:true});}
  return dest;
}
function artifact(dir,name,bytes) {
  write(dir,name,bytes);
  return {name,sha256:sha(bytes)};
}
function readArtifact(dir,asset) {
  need(asset && /^[a-z0-9.-]+$/.test(asset.name) && !asset.name.startsWith('.'),'ARTIFACT_NAME');
  const file=path.join(dir,asset.name);
  need(sha(regular(file,32*1024*1024))===asset.sha256,'ARTIFACT_CHANGED');
  return file;
}
function readOrder(order,binding,active=true) {
  need(order && required.every(k=>Object.hasOwn(order,k)) && order.task_id===binding.task_id && order.run_id===binding.run_id
    && order.record_id===binding.business.scope.record_id && typeof order.message==='string' && order.message.length>0
    && [...order.message].length<=600 && !/[\r\n"&<>]/.test(order.message) && sha(order.message)===order.message_sha256
    && typeof order.nonce==='string' && order.nonce.length>0 && [order.target_douyin_id,order.sender_douyin_id].every(x=>typeof x==='string' && /^[a-zA-Z0-9_.-]+$/.test(x))
    && order.sender_douyin_id.toLowerCase()!==order.target_douyin_id.toLowerCase()
    && /^https:\/\/(?:www\.douyin\.com\/user\/[a-zA-Z0-9_-]+\/?|v\.douyin\.com\/[a-zA-Z0-9_-]+\/?)$/.test(order.profile_url)
    && Number.isSafeInteger(order.expires_at) && Number.isSafeInteger(binding.deadline_ms),'ORDER_SCOPE');
  if(active) need(Math.min(binding.deadline_ms,order.expires_at)>Date.now(),'EXPIRED');
  return Object.fromEntries(required.map(k=>[k,order[k]]));
}
function inspect(mode,file,baseline,order) {
  const q={mode,current:file,baseline,target:order.target_douyin_id,message:order.message};
  const res=spawnSync('/usr/bin/python3',['-IB',uiHelper],{input:JSON.stringify(q),encoding:'utf8',timeout:5000,maxBuffer:65536});
  need(res.status===0,'UNVERIFIED_'+mode.toUpperCase());
  return JSON.parse(res.stdout);
}
function scope(binding) {
  const c=binding.resource.context;
  return {task_id:binding.task_id,run_id:binding.run_id,record_id:binding.business.scope.record_id,
    profile:c.profile,serial:c.serial,machine_id:binding.machine_id??null};
}
function statusOf(a,b) {
  return ['rate_limited','restricted','unknown','sent'].find(s=>a===s || b===s);
}
function senderProof(output,order) {
  const ids=output.trim().split('\n').filter(x=>x.startsWith('douyin_id='));
  need(isDeepStrictEqual(ids,['douyin_id='+order.sender_douyin_id]),'SENDER');
}
function ledgerProof(bytes,m,binding,point) {
  const rows=bytes.toString('utf8').trim().split('\n').map(line=>JSON.parse(line));
  const same=rows.filter(row=>row.run_id===m.owner && row.action==='dm');
  const attempts=same.filter(x=>x.event==='attempt'),results=same.filter(x=>x.event==='result');
  need(attempts.length===1 && results.length===1,'OUTWARD_COUNT');
  const [a]=attempts,[r]=results,id=m.evidence_id;
  need([a,r].every(row=>row.schema==='outward_ledger_v1' && row.lock_owner===m.owner &&
    row.command==='tap-evidence' && row.after_evidence_id===id) && a.profile===m.scope.profile &&
    [m.scope.serial,binding.resource.context.adb_serial].filter(Boolean).includes(a.serial) &&
    a.before_evidence_id===id+'-before' && a.allow_repeat===false && a.action_seq===1 && a.seq===r.attempt_seq &&
    a.x===point[0] && a.y===point[1] && Number.isSafeInteger(a.at_epoch_ms) && a.at_epoch_ms>=m.started_at_ms &&
    a.at_epoch_ms<Math.min(m.order.expires_at,binding.deadline_ms) &&
    r.tapped==='yes' && r.tap_rc===0 && r.evidence==='ok' && r.at_epoch_ms>=a.at_epoch_ms,'OUTWARD_LEDGER');
  return a.at_epoch_ms;
}
function picture(bytes) {
  need(bytes.length>40 && bytes.subarray(0,8).toString('hex')==='89504e470d0a1a0a' &&
    bytes.toString('ascii',12,16)==='IHDR' && bytes.readUInt32BE(16)>0 && bytes.readUInt32BE(20)>0 &&
    bytes.toString('ascii',bytes.length-8,bytes.length-4)==='IEND','OUTWARD_PICTURE');
}
function receipt(raw,id,owner){
  const lines=raw.trim().split('\n').filter(line=>line.startsWith('outward=ok '));
  need(lines.length===1,'OUTWARD_RECEIPT');
  const fields=Object.fromEntries(lines[0].split(' ').map(token=>token.split('=')));
  need(fields.action==='dm' && fields.run_id===owner && fields.tapped==='yes' && fields.evidence==='ok'
    && fields.before_evidence_id===id+'-before' && fields.after_evidence_id===id && fields.action_seq==='1','OUTWARD_SCOPE');
}
// 写回/独立 Checker 走同一读原件路径，不接受 Agent 自报或传入的文件路径。
async function read({binding}) {
  const dir=files(binding),m=JSON.parse(regular(path.join(dir,'attempt.json')));
  need(isDeepStrictEqual(scope(binding),m.scope),'ATTEMPT_SCOPE');
  const order=readOrder(m.order,binding,false);
  const {message,expires_at,profile_url,...publicFields}=order;
  const result={...publicFields,status:'unknown',delivery_verified:false,sent_at_ms:null,observed_at_ms:null,
    before_sha256:null,after_sha256:null,risk_sha256:null};
  const terminal=path.join(dir,'observed.json');
  if(!fs.existsSync(terminal))return result;
  const e=JSON.parse(regular(terminal));
  need(e.nonce===order.nonce && Number.isSafeInteger(e.observed_at_ms) && e.observed_at_ms>=m.started_at_ms,'OBSERVATION');
  const file=k=>readArtifact(dir,e[k]);
  const base=file('baseline');
  inspect('identity',file('recipient'),null,order);
  const point=inspect('ready',file('before'),base,order).point;
  senderProof(regular(file('sender')).toString(),order);
  const attemptedAt=ledgerProof(regular(file('ledger')),m,binding,point);
  for(const key of ['before_png','after_png'])picture(regular(file(key),32*1024*1024));
  receipt(regular(file('receipt')).toString(),m.evidence_id,m.owner);
  const after=inspect('after',file('after'),base,order).status,risk=inspect('after',file('risk'),base,order).status;
  const status=statusOf(after,risk);
  return {...result,status,observed_at_ms:e.observed_at_ms,sent_at_ms:status==='sent'?attemptedAt:null,
    before_sha256:e.before.sha256,after_sha256:e.after.sha256,risk_sha256:e.risk.sha256,
    before_png_sha256:e.before_png.sha256,after_png_sha256:e.after_png.sha256,ledger_sha256:e.ledger.sha256};
}
export function createSendTools({session,prepared,reserve,pause=delay}) {
  async function invoke({binding,kind,actionName:receiptName,args}) {
    // Kernel 以完整动作名寻址回执；新观察/已证未执行的选择须用独立序号。
    const actionName=typeof receiptName==='string'?receiptName.replace(/-(?:[2-9]|[1-9][0-9]{1,2})$/,''):'';
    need(kind==='outward_send_once' && actions.includes(actionName),'OPERATION');
    const input=selection(actionName,args);
    const dir=files(binding),stateFile=path.join(dir,'navigation.json'),lock=path.join(dir,'active');
    fs.mkdirSync(lock,{mode:0o700});
    try{
      const state=fs.existsSync(stateFile)?JSON.parse(regular(stateFile)):{phase:'new'};
      if(actionName==='observe')return {phase:state.phase,attempt_protected:fs.existsSync(path.join(dir,'attempt.json')),
        observation:'新观察可用 observe-2；只有已证未触机的导航可重新选节点并使用新动作名；未知发送只读独立证据。'};
      need(!fs.existsSync(path.join(dir,'attempt.json')),'ATTEMPT_EXISTS');
      const order=readOrder(await prepared(binding),binding);
      const key=sha(JSON.stringify([scope(binding),order]));
      need(!state.key || state.key===key,'ORDER_CHANGED');
      const save=(phase,extra={})=>{
        write(dir,'navigation.json',JSON.stringify({...state,...extra,key,phase}),true);
        return {phase};
      };
      return await session(binding,async({controller,evidenceRoot,owner})=>{
        trustedDir(evidenceRoot);
        async function foreground() {
          const raw=await controller(['foreground']);
          need(typeof raw==='string' && raw.trim().split('\n').length===1 &&
            /(?:^|\s)com\.ss\.android\.ugc\.aweme\/[A-Za-z0-9_.$]+(?=[\s}]|$)/.test(raw),'FOREGROUND');
          return raw.trim();
        }
        async function snap() {
          const id='dm-'+randomUUID();
          await foreground();await controller(['ui-tree-once',id]);await foreground();
          return artifact(dir,id+'.xml',regular(path.join(evidenceRoot,id+'.xml')));
        }
        const check=(mode,ref,baseline)=>inspect(mode,readArtifact(dir,ref),baseline?readArtifact(dir,baseline):null,order);
        const tap=async p=>{await foreground();await controller(['tap',...p.map(String)]);};
        if(actionName==='open_target'){
          need(state.phase==='new','PHASE');
          const id='dm-'+randomUUID();
          const output=await controller(['account-current',id,'--verify-own-profile']);
          senderProof(output,order);
          const sender=artifact(dir,id+'.txt',output);
          await controller(['open-bound-profile',order.profile_url]);
          return save('opened',{sender});
        }
        if(actionName==='open_native'||actionName==='open_menu'){
          need(state.phase==='opened','PHASE');
          const ref=await snap();
          await tap(selected(check(actionName==='open_native'?'web':'profile',ref),input.bounds));
          return save(actionName==='open_native'?'opened':'menu');
        }
        if(actionName==='enter_chat'){
          need(state.phase==='menu','PHASE');
          await tap(selected(check('menu',await snap()),input.bounds));await pause(900);
          const baseline=await snap();check('focus',baseline);
          return save('chat',{baseline});
        }
        if(actionName==='type_message'){
          need(state.phase==='chat','PHASE');
          await tap(selected(check('focus',await snap(),state.baseline),input.bounds));
          await controller(['text-input',order.message]);
          check('ready',await snap(),state.baseline);
          return save('typed');
        }
        need(state.phase==='typed','PHASE');
        // 聊天 XML 里没有收件人稳定号。临发时从该聊天的头像回到原生主页，核对号码后原路返回。
        const fromChat=await snap();
        selected(check('ready',fromChat,state.baseline),input.send_bounds);
        await tap(selected(check('avatar',fromChat,state.baseline),input.avatar_bounds));
        await pause(900);
        const recipient=await snap();check('identity',recipient);
        await controller(['back']);await pause(900);
        selected(check('ready',await snap(),state.baseline),input.send_bounds);
        const id='dm-'+randomUUID(),attempt={scope:scope(binding),owner,order,evidence_id:id,started_at_ms:Date.now()};
        // 外部订单可能已消耗 nonce 却丢失响应；先写本地独占意图，恢复只读证据。
        write(dir,'attempt.json',JSON.stringify(attempt));
        try{
          const reservation=await reserve(binding,order.nonce);
          need(reservation.reserved===true && isDeepStrictEqual(readOrder(reservation,binding),order),'RESERVATION_CHANGED');
          const before=await snap(),point=selected(check('ready',before,state.baseline),input.send_bounds);
          const expectedForeground=await foreground();readOrder(order,binding);
          const response=await controller(['tap-evidence',...point.map(String),id,'0','--outward','dm'],
            {outwardDeadlineMs:Math.min(order.expires_at,binding.deadline_ms),outwardForeground:expectedForeground});
          receipt(response,id,owner);
          const tapReceipt=artifact(dir,id+'.txt',response);
          const original=(name,suffix)=>artifact(dir,id+suffix,regular(path.join(evidenceRoot,name),32*1024*1024));
          const beforePng=original(id+'-before.png','-before.png'),afterPng=original(id+'.png','.png');
          const ledger=original(owner+'-outward-ledger.jsonl','.jsonl');
          await pause(1200);const after=await snap();await pause(1200);const risk=await snap();
          write(dir,'observed.json',JSON.stringify({baseline:state.baseline,sender:state.sender,recipient,before,after,risk,receipt:tapReceipt,
            ledger,before_png:beforePng,after_png:afterPng,
            nonce:order.nonce,observed_at_ms:Date.now()}));
        }catch{
          return {status:'unknown',attempt_protected:true,delivery_verified:false};
        }
        return read({binding});
      });
    }finally{fs.rmdirSync(lock);}
  }
  return {invoke,read};
}
async function production(){
  const [{withPhoneSession},{readPreparedOrder,reserveSendOnce}]=await Promise.all([
    import('../registered-phone-tools.mjs'),import('./managed-order-tools.mjs')]);
  return createSendTools({session:withPhoneSession,prepared:readPreparedOrder,reserve:reserveSendOnce});
}
export async function invokeCapability(request){return (await production()).invoke(request);}
export const readSendEvidence=read;
export async function readFact({kind,binding}){
  need(kind==='outward_send_evidence','FACT');
  const facts=await read({binding});
  return {status:'available',source:'managed_dm_device_evidence',facts};
}
