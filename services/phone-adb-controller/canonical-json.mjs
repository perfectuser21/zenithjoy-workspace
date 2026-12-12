import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';

export const canonical = value => JSON.stringify(value, (_, v) => v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map(k => [k,v[k]])) : v);
export const digest = value => createHash('sha256').update(Buffer.isBuffer(value) || typeof value === 'string' ? value : canonical(value)).digest('hex');

export function readFrozen(runDir) {
  const snapshot=JSON.parse(readFileSync(resolve(runDir,'run-definition.json'),'utf8'));
  const {snapshot_sha256,...body}=snapshot;
  if (digest(body)!==snapshot_sha256) throw Error('运行快照digest不符');
  for (const [file,hash] of Object.entries(snapshot.files)) if (digest(readFileSync(resolve(runDir,file)))!==hash) throw Error(`冻结文件digest不符: ${file}`);
  return snapshot;
}

// Syntax only: a TCP serial still needs the exact frozen host/profile resource binding.
export function isCanonicalTcpDeviceSerial(value){
 if(typeof value!=='string'||value.length>21)return false;
 const match=/^((?:[0-9]{1,3}\.){3}[0-9]{1,3}):([1-9][0-9]{0,4})$/.exec(value);
 return Boolean(match&&match[1].split('.').every(part=>String(Number(part))===part&&Number(part)<=255)&&Number(match[2])<=65535);
}
