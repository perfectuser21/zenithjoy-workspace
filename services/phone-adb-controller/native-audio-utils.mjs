import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {durableFile,readLocalFile} from './registered-phone-evidence.mjs';
import {parseCompatibleTranscript} from './asr-protocol.mjs';
const maxProof=4*1024**2;
function need(condition,reason){if(!condition)throw Error('REGISTERED_ASR_'+reason);}
export function publishAsrReceipt(file,object){
  const data=Buffer.from(JSON.stringify(object));need(data.length<=maxProof,'RECEIPT_SIZE');
  const temp=path.join(path.dirname(file),'.new-'+randomUUID());
  durableFile(temp,data);
  try{
    try{fs.linkSync(temp,file);}catch(e){if(e.code!=='EEXIST')throw e;}
  }finally{fs.unlinkSync(temp);}
  const fd=fs.openSync(path.dirname(file),'r');try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  need(readLocalFile(file,maxProof).equals(data),'RECEIPT_CONFLICT');
}
export function wavDuration(bytes,maximum=185){
  need(bytes.length>=44 && bytes.readUInt32LE(4)+8===bytes.length,'WAV_LENGTH');
  let size,format=false;
  for(let i=12;i<bytes.length;){
    need(i+8<=bytes.length,'WAV_CHUNK');
    const n=bytes.readUInt32LE(i+4),tag=bytes.toString('ascii',i,i+4),start=i+8;
    i=start+n+(n%2);need(i<=bytes.length,'WAV_CHUNK');
    if(tag==='fmt '){
      need(!format && n>=16 && bytes.readUInt16LE(start)===1 && bytes.readUInt16LE(start+2)===1
        && bytes.readUInt32LE(start+4)===16000 && bytes.readUInt32LE(start+8)===32000
        && bytes.readUInt16LE(start+12)===2 && bytes.readUInt16LE(start+14)===16,'WAV_FORMAT');format=true;
    }
    if(tag==='data'){need(size===undefined && n%2===0,'WAV_DATA');size=n;}
  }
  need(format && size>=32000 && size<=maximum*32000,'WAV_DURATION');
  return size/32000;
}
export function validateProviderReceipt(raw){
  need(raw?.http_status===200 && /^[a-f0-9]{64}$/.test(raw.raw_sha256??'') && Number.isSafeInteger(raw.raw_bytes)
    && raw.raw_bytes>0 && (!raw.body?.code||['Success','SUCCESS'].includes(raw.body.code)),'PROVIDER');
  const text=parseCompatibleTranscript(raw.body);
  need(text && Buffer.byteLength(text)<=256*1024,'TRANSCRIPT');
  return {text,provider_sha256:raw.raw_sha256,provider_bytes:raw.raw_bytes,request_id:raw.request_id??null};
}
