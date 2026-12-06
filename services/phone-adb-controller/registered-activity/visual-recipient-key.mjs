import fs from 'node:fs';
import path from 'node:path';
import {createPrivateKey,createPublicKey,generateKeyPairSync,randomUUID} from 'node:crypto';
import {durableFile,privateDirectory,readLocalFile,runRoot} from '../registered-phone-evidence.mjs';
// 一次102运行固定一把签名密钥。Agent只获得返回的业务回执，不能提交公钥或待签数据。
export function recipientKey(binding,{create=false}={}){
  const directory=privateDirectory(path.join(runRoot(binding),'.recipient-key'),create),file=path.join(directory,'key.der');
  if(create&&!fs.existsSync(file)){
    const {privateKey}=generateKeyPairSync('ed25519'),tmp=path.join(directory,randomUUID()+'.tmp');
    durableFile(tmp,privateKey.export({type:'pkcs8',format:'der'}));
    try{try{fs.linkSync(tmp,file);}catch(e){if(e.code!=='EEXIST')throw e;}}finally{fs.unlinkSync(tmp);}
    const fd=fs.openSync(directory,'r');try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  }
  const key=createPrivateKey({key:readLocalFile(file,512),format:'der',type:'pkcs8'});
  if(key.asymmetricKeyType!=='ed25519')throw Error('VISUAL_RECIPIENT_KEY_TYPE');
  return {key,publicKey:createPublicKey(key).export({type:'spki',format:'der'}).toString('base64')};
}
