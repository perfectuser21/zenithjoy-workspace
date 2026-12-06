import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const exec=promisify(execFile);
function trustedShort(value) {
  if(typeof value!=='string'||!/^https:\/\/v\.douyin\.com\/[A-Za-z0-9_-]+\/?(?:\?[^\s#]*)?(?:#[^\s]*)?$/.test(value))throw Error('RPC_SHARE_LINK_INVALID');
  return value;
}

// 只解析本次已复制的受信短链；不抓正文，不从标题猜ID，不动PG。
export async function resolveCopiedShareLink(value,{execute=exec}={}) {
  let url=trustedShort(value);
  for(let hop=0;hop<2;hop++){
    let stdout;
    try {({stdout}=await execute('curl',['-sS','-I','--connect-timeout','5','--max-time','10','-A','Mozilla/5.0',url],{timeout:12000,maxBuffer:1024*1024}));}
    catch {throw Error('RPC_SHARE_LINK_NETWORK');}
    const lines=stdout.split(/\r?\n/),statuses=lines.filter(s=>/^HTTP\//.test(s));
    const status=statuses.at(-1)?.match(/^HTTP\/\S+\s+(\d{3})/)?.[1];
    const location=lines.filter(s=>/^location:/i.test(s)).at(-1)?.replace(/^location:\s*/i,'').trim();
    if(!/^3\d\d$/.test(status||'')||!location)throw Error('RPC_SHARE_LINK_HTTP');
    let next;try {next=new URL(location);}catch {throw Error('RPC_SHARE_LINK_UNTRUSTED');}
    if(next.protocol!=='https:'||!['v.douyin.com','www.douyin.com','www.iesdouyin.com'].includes(location.split('/')[2])||next.username||next.password)throw Error('RPC_SHARE_LINK_UNTRUSTED');
    const match=next.pathname.match(/^\/(?:share\/)?(video|note)\/([0-9]{16,24})\/?$/);
    if(match&&['www.douyin.com','www.iesdouyin.com'].includes(next.hostname))return {resolved_url:`https://www.douyin.com/${match[1]}/${match[2]}`,content_id:match[2],content_type:match[1]};
    try {url=trustedShort(location);}catch {throw Error('RPC_SHARE_LINK_ID_MISSING');}
  }
  throw Error('RPC_SHARE_LINK_ID_MISSING');
}
