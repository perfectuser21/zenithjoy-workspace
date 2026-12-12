import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
const hash=x=>createHash('sha256').update(x).digest('hex');
const need=(value,code)=>{if(!value)throw Error('ACTIVITY_HOST_PG_'+code);};
const PG_SOURCE=['preflight-pg-dependencies.mjs','preflight-pg-lock.json'];
function regular(file){const s=fs.lstatSync(file);need(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&s.uid===process.getuid()&&!(s.mode&0o022),'FILE');return fs.readFileSync(file);}
function runtime(root){need(typeof root==='string'&&path.isAbsolute(root)&&fs.realpathSync(root)===path.resolve(root),'ROOT');return root;}
async function dependency(root,pins){
 runtime(root);need(pins&&PG_SOURCE.every(n=>/^[a-f0-9]{64}$/.test(pins[n]||'')),'SOURCE');
 // Verify bytes before importing the verifier. The expected hashes are frozen by the owning run.
 for(const name of PG_SOURCE)need(hash(regular(path.join(root,name)))===pins[name],'SOURCE');
 return import(pathToFileURL(path.join(root,PG_SOURCE[0])).href);
}
export async function loadActivityHostPg(context){
 need(context?.verification?.pg,'CONTEXT');
 need(context.source_commit===context.verification.pg.deployment?.source_commit,'EXECUTION_SOURCE');
 const module=await dependency(context.runtime_root,context.verification.runtime_sha256);
 return module.loadPreflightPg({runtimeRoot:context.runtime_root,frozen:context.verification.pg});
}
