import {activeScope,checkCompany,loadPool,need} from './business-scope.mjs';
export function inputObject(args) {
  need(Array.isArray(args) && args.length<=1 && args.every(s=>typeof s==='string' && Buffer.byteLength(s)<=128*1024),'INPUT');
  const input=args.length?JSON.parse(args[0]):{};
  need(input && Object.getPrototypeOf(input)===Object.prototype,'INPUT');
  return input;
}

export function createDataProvider(kinds,execute,dependencies={},cleanupKinds=[],companyOptions={}){
  const deps={loadPool,...dependencies};
  return async function invokeCapability(request){
    need(kinds.includes(request.kind),'CAPABILITY');
    const input=inputObject(request.args);
    const cleanup=cleanupKinds.includes(request.kind);
    const c=activeScope(request,cleanup,companyOptions),pool=await deps.loadPool(c);
    try{
      await checkCompany(pool,c,companyOptions);
      activeScope(request,cleanup,companyOptions);
      return await execute({...request,pool,input,c},deps);
    }finally{await pool.end();}
  };
}
export async function withFactPool(request,kind,read){
  try{
    need(request.kind===kind,'FACT_KIND');
    const c=activeScope(request,true),pool=await loadPool(c);
    try{await checkCompany(pool,c);return await read(pool);}
    finally{await pool.end();}
  }catch{return {status:'unavailable',source:'business',reason:'BUSINESS_FACT_UNAVAILABLE'};}
}
