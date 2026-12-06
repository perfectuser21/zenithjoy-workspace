import fs from 'node:fs';
import path from 'node:path';
import {homedir} from 'node:os';
import pending from '../next-outreach-lib.js';
import {need,uuid} from './business-scope.mjs';
import {privateDirectory,readLocalFile} from '../registered-phone-evidence.mjs';

const shanghai=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai'});
const today=stamp=>shanghai.format(new Date(stamp));
function inspectDirectory(dir) {
  try {privateDirectory(dir);return true;}
  catch(error){if(error.code==='ENOENT')return false;throw error;}
}
// 新版手机工具的原件目录按 run 固定。只读取当前设备的 DM 尝试。
export function managedDay(c,now,root=path.join(homedir(),'.local/share/zenithjoy/registered-phone-evidence')) {
  privateDirectory(root);
  const result=[];
  for(const item of fs.readdirSync(root,{withFileTypes:true})){
    if(!uuid.test(item.name))continue;
    need(item.isDirectory(),'MANAGED_DAY_PATH');
    const runDir=path.join(root,item.name);
    privateDirectory(runDir);
    const dir=path.join(runDir,'capture','evidence',c.profile);
    if(!inspectDirectory(dir))continue;
    const owner='registered-'+item.name, file=path.join(dir,owner+'-outward-ledger.jsonl');
    let raw;try {raw=readLocalFile(file,8*1024*1024);}catch(error){if(error.code==='ENOENT')continue;throw error;}
    for(const line of raw.toString().trim().split('\n')) {
      const row=JSON.parse(line);
      if(row.event!=='attempt' || row.action!=='dm')continue;
      need(row.schema==='outward_ledger_v1' && row.run_id===owner && row.lock_owner===owner && row.profile===c.profile &&
        [c.serial,c.adb_serial].includes(row.serial) && Number.isSafeInteger(row.at_epoch_ms),'MANAGED_DAY_LEDGER');
      if(today(row.at_epoch_ms)===today(now))result.push(item.name);
    }
  }
  return result;
}
export function sentOrderRuns(orders,c,now) {
  const terminal=[];
  for(const order of orders) {
    const f=order.fields??{},status=pending.txt(f['发送状态']),marker=pending.txt(f['回复结果']);
    if(status!=='已发送' && pending.txt(f['状态'])!=='已触达' && !/^\[104 sent:/.test(marker))continue;
    const raw=f['触达时间'],stamp=typeof raw==='number'?new Date(raw):new Date(pending.txt(raw));
    need(Number.isFinite(stamp.valueOf()),'ORDER_DATE');
    if(today(stamp)!==today(now))continue;
    const match=/^\[104 sent:([a-f0-9-]{36}):[a-f0-9]{40}\]/i.exec(marker);
    const sender=pending.txt(f['实际分发号']);
    const same=[c.sender_id??c.account,c.profile+'('+(c.sender_id??c.account)+')'].includes(sender);
    terminal.push(match && uuid.test(match[1]) && same ? match[1]:null);
  }
  return terminal;
}
export function reconciledUsage(legacy,managed,orderRuns,pg) {
  const set=new Set(managed),native=legacy+managed.length;
  const overlap=orderRuns.filter(run=>run && set.has(run));
  if(new Set(overlap).size!==overlap.length || overlap.some(run=>managed.filter(v=>v===run).length!==1))return null;
  const loose=orderRuns.length-overlap.length;
  if(loose && native>overlap.length)return null;
  const used=native+loose;
  // PG结果没有run身份。只有两边均有活动时，其重合关系才不确定。
  return used && pg?null:Math.max(used,pg);
}
