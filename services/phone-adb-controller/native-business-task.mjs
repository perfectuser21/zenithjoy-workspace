export function requireBusiness(condition, code='BUSINESS_SCOPE_INVALID') {
  if (!condition) throw Error(code);
}
async function ownerGuardReply(guard,timeoutMs) {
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
    guard.write('check\n');
  });
}

export async function verifyOwnerConnection(guard,timeoutMs=7000) {
  requireBusiness(await ownerGuardReply(guard,timeoutMs)==='yes\n','OWNER_REVOKED');
}
