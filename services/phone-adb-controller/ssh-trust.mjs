import {createHash,createHmac,timingSafeEqual,createPrivateKey,createPublicKey} from 'node:crypto';
const fail=code=>Object.assign(Error(code),{code});
const fingerprint=blob=>'SHA256:'+createHash('sha256').update(blob).digest('base64').replace(/=+$/,'');
function sshString(value){const length=Buffer.alloc(4);length.writeUInt32BE(value.length);return Buffer.concat([length,value]);}
export function preflightSshIdentityFingerprint(bytes){
 try{
  if(!Buffer.isBuffer(bytes)||bytes.length>128*1024)throw Error();const text=bytes.toString('ascii');
  const label=['OPENSSH','PRIVATE','KEY'].join(' '),begin=`-----BEGIN ${label}-----`,end=`-----END ${label}-----`;
  if(text.startsWith(begin)){
   const body=text.match(new RegExp(`^${begin}\\r?\\n([A-Za-z0-9+/=\\r\\n]+)${end}\\s*$`));if(!body)throw Error();
   const data=Buffer.from(body[1].replace(/\s/g,''),'base64'),magic=Buffer.from('openssh-key-v1\0');if(!data.subarray(0,magic.length).equals(magic))throw Error();let at=magic.length;
   const str=()=>{if(at+4>data.length)throw Error();const length=data.readUInt32BE(at);at+=4;if(length>data.length-at)throw Error();const out=data.subarray(at,at+length);at+=length;return out;};
   if(str().toString()!=='none'||str().toString()!=='none'||str().length!==0||at+4>data.length||data.readUInt32BE(at)!==1)throw Error();at+=4;
   const publicBlob=str();str();if(at!==data.length)throw Error();return fingerprint(publicBlob);
  }
  const privateKey=createPrivateKey(bytes);if(privateKey.asymmetricKeyType!=='rsa')throw Error();const publicKey=createPublicKey(privateKey).export({format:'jwk'});
  const mpint=key=>{const raw=Buffer.from(publicKey[key],'base64url');return raw[0]&0x80?Buffer.concat([Buffer.from([0]),raw]):raw;};
  return fingerprint(Buffer.concat([sshString(Buffer.from('ssh-rsa')),sshString(mpint('e')),sshString(mpint('n'))]));
 }catch{throw fail('PREFLIGHT_CONTROL_IDENTITY');}
}
function selectPreflightKnownHostKey(text,alias,expected){
 try{
  const matches=token=>{
   if(token===alias)return true;if(!token.startsWith('|1|'))return false;const parts=token.split('|');if(parts.length!==4)return false;
   const actual=createHmac('sha1',Buffer.from(parts[2],'base64')).update(alias).digest(),stored=Buffer.from(parts[3],'base64');return stored.length===actual.length&&timingSafeEqual(stored,actual);
  };
  const selected=[];
  for(const line of text.split(/\r?\n/)){
   const fields=line.trim().split(/\s+/);if(!line.trim()||line.trim().startsWith('#'))continue;
   const marked=fields[0].startsWith('@'),hosts=fields[marked?1:0],kind=fields[marked?2:1],blob=fields[marked?3:2];
   if(!hosts||!blob||!hosts.split(',').some(matches))continue;
   if(fingerprint(Buffer.from(blob,'base64'))!==expected)continue;
   if(marked||!['ssh-ed25519','ssh-rsa','ecdsa-sha2-nistp256'].includes(kind))throw Error();selected.push({kind,blob:Buffer.from(blob,'base64').toString('base64')});
  }
  if(selected.length!==1)throw Error();return selected[0];
 }catch{throw fail('PREFLIGHT_CONTROL_HOST_KEY');}
}

export function preflightKnownHostKey(text,alias,expected){return selectPreflightKnownHostKey(text,alias,expected).kind;}
export function preflightPinnedKnownHosts(text,alias,expected,kind){
 if(!/^[-A-Za-z0-9_.]{1,200}$/.test(alias||''))throw fail('PREFLIGHT_CONTROL_HOST_KEY');
 const entry=selectPreflightKnownHostKey(text,alias,expected);if(entry.kind!==kind)throw fail('PREFLIGHT_CONTROL_HOST_KEY');
 return Buffer.from(alias+' '+entry.kind+' '+entry.blob+'\n');
}
