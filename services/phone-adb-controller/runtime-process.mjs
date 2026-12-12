import { spawn,execFile } from 'node:child_process';
import {beginNativeOperation,nativeOperationIdentityMatches} from './native-operation-receipt.mjs';

// 失败诊断先脱敏后限长；长不完整行不留无前缀的秘密/图片尾巴。
export function safeExecutionDiagnostic(value, env = process.env) {
  let text = String(value ?? '');
  for (const [name, secret] of Object.entries(env)) {
    if (/key|token|secret|password/i.test(name) && typeof secret === 'string' && secret.length >= 4)
      text = text.split(secret).join('[REDACTED]');
  }
  text = text.replace(/data:[^;\s]+;base64,[^\s"']*/gi, '[REDACTED_IMAGE]')
    .replace(/Bearer\s+[^\s"']+/gi, 'Bearer [REDACTED]')
    .replace(/(["']?(?:api[_-]?key|token|password|secret|authorization)["']?\s*[:=]\s*)["']?[^\r\n"']*/gi, '$1[REDACTED]');
  if (text.length <= 8000) return text;
  const prefix = text.slice(0, 7900), boundary = prefix.lastIndexOf('\n');
  return (boundary >= 0 ? prefix.slice(0, boundary + 1) : '') + '[diagnostic truncated]\n';
}

// This capability is process-local and bound to the exact executor invocation.
// A serialized message/code or an error from a later filesystem read is no proof.
const outerReturns=new WeakMap();
const invocationIdentity=(command,args,receipt)=>JSON.stringify({command,args,receipt:receipt??null});
// This proves only the exact parent's process and stdio close, never escaped descendants.
export function executionOuterReturned(result,command,args,receipt){return Boolean(result&&typeof result==='object'&&outerReturns.get(result)===invocationIdentity(command,args,receipt));}
const nativeNotStarted=new WeakMap();
const trustedNotStartedProofs=new WeakSet();
function markNotStarted(error,cause,command,args,child,spawned){
  if(!spawned&&child?.pid===undefined&&cause?.path===command&&cause?.syscall==='spawn '+command)nativeNotStarted.set(error,{command,args});
  return error;
}
export function executionDidNotStart(error,command,args,context){
  const proof=error&&typeof error==='object'?nativeNotStarted.get(error):null;
  return Boolean(proof&&proof.command===command&&proof.args===args&&
    (context===undefined||verifiedNativeNotStartedProof(proof.receipt,context)));
}
export function verifiedNativeNotStartedProof(proof,context){
  return Boolean(proof&&trustedNotStartedProofs.has(proof)&&proof.status==='not_started'&&
    proof.execution_stopped===true&&Array.isArray(proof.processes)&&proof.processes.length===0&&nativeOperationIdentityMatches(proof,context));
}
export function nativeNotStartedProof(error,command,args,context){
  return error?.message==='EXECUTION_START_FAILED'&&executionDidNotStart(error,command,args,context)?nativeNotStarted.get(error).receipt:null;
}
export function applyNativeFailure(error,command,args,opts,state){
    if(opts.receipt){
      const proof=nativeNotStartedProof(error,command,args,opts.receipt);
      const valid=Boolean(proof&&!state.nativeStopUnproven);
      error.executionStopped=valid;error.externalEffect='unknown';error.operationId=opts.receipt.operationId;
      state.nativeStopProof=valid?proof:null;
    }
    if(error.executionStopped===false||(/\b(?:EXECUTION_OUTPUT_LIMIT|EXECUTION_DEADLINE|RECORD_CAPTURE_EXIT_UNVERIFIED)\b/.test(error.message)&&error.executionStopped!==true)){
      state.executionUnknown=true;error.executionStopped=false;
    }
    return error;
}
export function execFileReceipt(command,args,options){
  return new Promise((resolveResult,reject)=>{
    let spawned=false,child;
    child=execFile(command,args,options,(error,stdout,stderr)=>{
      if(error){error.stdout=stdout;error.stderr=stderr;reject(markNotStarted(error,error,command,args,child,spawned));}
      else resolveResult({stdout,stderr});
    });
    child.once('spawn',()=>{spawned=true;});
  });
}

export function execInput(command, args, { input = '', timeoutMs = 180000, env = process.env, receipt } = {}) {
  return new Promise((resolveResult, reject) => {
    let operation;const invocation=invocationIdentity(command,args,receipt);let actualClose=false;
    try{if(receipt)operation=beginNativeOperation(receipt);}catch(error){reject(error);return;}
    // Mac/Linux上每次动作独占进程组，只停止本次动作及其子进程，不碰ADB服务或其他批次。
    const ownGroup = process.platform !== 'win32';
    const child = spawn(command, args, { env, detached: ownGroup, stdio: ['pipe', 'pipe', 'pipe'] });
    const stdoutChunks=[];
    let stdoutBytes=0, stderr = '', settled = false, stoppingError, forceTimer, abandonTimer, stderrTruncated = false, spawned = false,ready=Promise.resolve();
    const timer = setTimeout(() => stop(Error('EXECUTION_DEADLINE')), timeoutMs);
    function signalOwned(signal) {
      if(operation){void ready.then(()=>operation.signalTargets(signal)).then(sent=>{if(sent===0){operation.markUnknown();child.kill(signal);}}).catch(()=>{operation.markUnknown();try{child.kill(signal);}catch{}});return;}
      try { if (ownGroup && child.pid) process.kill(-child.pid, signal); else child.kill(signal); }
      catch (error) { if (error.code !== 'ESRCH') child.kill(signal); }
    }
    function stop(error) {
      if (settled || stoppingError) return;
      stoppingError = error;
      signalOwned('SIGTERM');
      forceTimer = setTimeout(() => signalOwned('SIGKILL'), 1000);
      if(operation)abandonTimer=setTimeout(()=>{operation.markUnknown();child.stdout.destroy();child.stderr.destroy();child.stdin.destroy();child.unref();void finish(stoppingError,{code:null,stderr});},5000);
    }
    async function finish(error, result, waitSignal) {
      if (settled) return; settled = true; clearTimeout(timer); clearTimeout(forceTimer);clearTimeout(abandonTimer);
      // Decode once after all bytes arrive. A UTF-8 character can straddle
      // child.stdout data events; decoding each chunk corrupts signed receipts.
      const stdout=Buffer.concat(stdoutChunks,stdoutBytes).toString('utf8');
      if(result)result.stdout=stdout;
      if(operation){
        try{await ready;const notStarted=executionDidNotStart(error,command,args);
          const final=notStarted?operation.notStarted():await operation.stop(stoppingError?'SIGTERM/SIGKILL':null,result?.code,waitSignal);
          if(notStarted){Object.freeze(final.processes);Object.freeze(final);trustedNotStartedProofs.add(final);nativeNotStarted.get(error).receipt=final;}
          // A normal command return is not a proof that every descendant stopped.
          // Its actual Activity result still needs the existing business contract.
          if(error){error.executionStopped=notStarted;error.externalEffect='unknown';error.operationId=receipt.operationId;}
          else Object.assign(result,{executionStopped:false,externalEffect:'unknown',operationId:receipt.operationId});}
        catch{if(!error)error=Error('NATIVE_OPERATION_RECEIPT_UNKNOWN');error.executionStopped=false;error.externalEffect='unknown';error.operationId=receipt.operationId;}
      }
      if (error) {
        error.stdout = safeExecutionDiagnostic(stdout, env);
        error.stderr = safeExecutionDiagnostic(stderr, env);
        reject(error);
      } else {if(actualClose&&!stoppingError&&result)outerReturns.set(result,invocation);resolveResult(result);}
    }
    child.once('spawn',()=>{spawned=true;if(operation)ready=operation.started(child.pid).catch(()=>{operation.markUnknown();});});
    child.on('error', cause => finish(markNotStarted(Error('EXECUTION_START_FAILED'),cause,command,args,child,spawned)));
    child.stdout.on('data', chunk => {
      if (stoppingError) return;
      stdoutChunks.push(chunk);
      stdoutBytes+=chunk.length;
      if (stdoutBytes > 8 * 1024 * 1024) stop(Error('EXECUTION_OUTPUT_LIMIT'));
    });
    child.stderr.on('data', chunk => {
      if (stderrTruncated) return;
      stderr += chunk;
      if (stderr.length > 16000) {
        const prefix = stderr.slice(0, 15000), boundary = prefix.lastIndexOf('\n');
        stderr = (boundary >= 0 ? prefix.slice(0, boundary + 1) : '') + '[diagnostic truncated]\n';
        stderrTruncated = true;
      }
    });
    // 必须等close：旧动作还活着时不可返回失败并开始操作同一台手机的下一候选。
    child.on('close', (code,signal) => {actualClose=true;void finish(stoppingError, { code, stderr },signal);});
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}
