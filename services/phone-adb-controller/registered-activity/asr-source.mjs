import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {digest,readLocalFile} from '../registered-phone-evidence.mjs';

const archive=fileURLToPath(new URL('../leadgen-foundation/sources/asr.json',import.meta.url));
const archiveDigest='a9fe3d6babb09860994c5d0916ab6de5adb01569b9528646b5bc8e841f6c6c98';
function need(condition,reason){if(!condition)throw Error('ASR_'+reason);}

function credential(file){
  need(typeof file==='string' && path.isAbsolute(file) && !(fs.lstatSync(file).mode&0o077),'CREDENTIAL_FILE');
  return readLocalFile(file,65536).toString('utf8');
}
function keys(context){
  const credentials=context.credentials,cos=JSON.parse(credential(credentials.cos)),tokens=new Set();
  for(const file of credentials.provider_env_files){
    for(const line of credential(file).split(/\r?\n/)){
      const match=line.match(/^\s*(?:export\s+)?DASHSCOPE_API_KEY\s*=\s*(?:"([^"\r\n]+)"|'([^'\r\n]+)'|([^\s#]+))\s*$/);
      if(match)tokens.add(match[1]??match[2]??match[3]);
    }
  }
  need(tokens.size===1 && typeof cos.TENCENT_VPS_SECRET_ID==='string' && cos.TENCENT_VPS_SECRET_ID
    && typeof cos.TENCENT_VPS_SECRET_KEY==='string' && cos.TENCENT_VPS_SECRET_KEY,'CREDENTIAL_UNAVAILABLE');
  return {apiKey:[...tokens][0],credentials:{SecretId:cos.TENCENT_VPS_SECRET_ID,SecretKey:cos.TENCENT_VPS_SECRET_KEY}};
}
// 只载入已有签名 ASR 归档内的代码、私有 COS 协议与固定 SDK。每次解到新的宿主私有目录。
export async function withAsrRuntime(directory,fn){
  const bytes=readLocalFile(archive,2*1024**2);
  need(digest(bytes)===archiveDigest,'RUNTIME_DIGEST');
  const {schema,files}=JSON.parse(bytes);
  need(schema==='leadgen-host-source/v1','RUNTIME_FORMAT');
  const root=fs.mkdtempSync(path.join(directory,'runtime-'));
  try{
    for(const [filename,item] of Object.entries(files)){
      need(path.posix.normalize(filename)===filename && !filename.startsWith('/') && !filename.split('/').includes('..'),'RUNTIME_PATH');
      const data=Buffer.from(item.source,item.encoding??'utf8');
      need(digest(data)===item.sha256,'RUNTIME_FILE_DIGEST');
      const file=path.join(root,filename);
      fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
      fs.writeFileSync(file,data,{flag:'wx',mode:0o600});
    }
    const load=filename=>import(pathToFileURL(path.join(root,filename)));
    const [protocol,cos,legacy]=await Promise.all([load('asr-protocol.mjs'),load('asr-private-cos.mjs'),load('transcribe-qwen-audio.js')]);
    return await fn({protocol,cos,asr:legacy.default});
  }finally{fs.rmSync(root,{force:true,recursive:true});}
}
export async function transcribeRecording({binding,scope,audioFile,directory,recordProvider,authorize}){
  const {credentials,apiKey}=keys(binding.resource.context);
  return withAsrRuntime(directory,({protocol,cos,asr})=>{
    const source=cos.createPrivateCosSource({config:cos.PRIVATE_COS_CONFIG,scope,deadlineMs:binding.deadline_ms,
      journalPath:path.join(directory,'cos-source.json'),credentials});
    const checkedSource=authorize ? {run:async (audio, options)=>{
      await authorize();
      return source.run(audio,{...options,perform:prepared=>options.perform({
        ...prepared,post:async (...args)=>{await authorize();return prepared.post(...args);},
      })});
    }} : source;
    return protocol.transcribeCompatible(audioFile,{legacyAsr:asr,source:checkedSource,apiKey,audit:recordProvider});
  });
}
