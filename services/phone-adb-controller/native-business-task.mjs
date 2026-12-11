export function requireBusiness(condition, code='BUSINESS_SCOPE_INVALID') {
  if (!condition) throw Error(code);
}
async function ownerGuardReply(guard,request,timeoutMs) {
  requireBusiness(!guard.destroyed,'OWNER_REVOKED');
  return new Promise((resolve,reject)=>{
    let reply='';
    const finish=(error)=>{
      clearTimeout(timer);
      guard.off('close',closed);
      guard.off('error',finish);
      guard.off('data',data);
      if(error)reject(error); else resolve(reply);
    };
    const closed=()=>finish(Error('OWNER_REVOKED'));
    const data=chunk=>{
      reply+=chunk.toString('utf8');
      if(reply.length>128)finish(Error('OWNER_REVOKED'));
      else if(reply.includes('\n'))finish();
    };
    const timer=setTimeout(()=>{guard.destroy();finish(Error('OWNER_CHECK_TIMEOUT'));},timeoutMs);
    guard.once('close',closed);
    guard.once('error',finish);
    guard.on('data',data);
    guard.write(request+'\n');
  });
}

export async function verifyOwnerConnection(guard,timeoutMs=7000) {
  requireBusiness(await ownerGuardReply(guard,'check',timeoutMs)==='yes\n','OWNER_REVOKED');
}

export async function sealNativeAudio(guard,sha256) {
  requireBusiness(/^[a-f0-9]{64}$/.test(sha256),'AUDIO_PROOF_INPUT');
  const match=/^proof ([a-f0-9]{64})\n$/.exec(await ownerGuardReply(guard,'seal-audio '+sha256,7000));
  requireBusiness(match,'AUDIO_PROOF_AUTHORITY');
  return match[1];
}

export async function verifyNativeAudio(guard,sha256,proof) {
  requireBusiness(/^[a-f0-9]{64}$/.test(sha256) && /^[a-f0-9]{64}$/.test(proof),'AUDIO_PROOF_INPUT');
  requireBusiness(await ownerGuardReply(guard,'verify-audio '+sha256+' '+proof,7000)==='yes\n','AUDIO_PROOF_AUTHORITY');
}
