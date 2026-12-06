import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {loadCapability,requireBinding} from './binding.mjs';

export async function invoke({cwd,inputFile,kind,actionName,args,expectedActivity}) {
  const {identity,context,activity_key:activityKey}=JSON.parse(fs.readFileSync(inputFile,'utf8'));
  requireBinding(expectedActivity===undefined || expectedActivity===activityKey,'activity_identity');
  const {handler,binding}=await loadCapability({cwd,identity,activityKey,kind,context,role:'tools'});
  const result=await handler({kind,actionName,args,binding,activityKey,identity,cwd});
  requireBinding(result!==undefined,'capability_result');
  return {result,registered_tool:{kind,activity_key:activityKey,action_name:actionName}};
}
if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const [kind,actionName,...args]=process.argv.slice(2);
  try {
    const response=await invoke({cwd:process.cwd(),inputFile:process.env.COMMANDER_ACTIVITY_INPUT_FILE,
      expectedActivity:process.env.COMMANDER_ACTIVITY_KEY,kind,actionName,args});
    process.stdout.write(JSON.stringify(response));
  } catch(error) {
    const reason=/^[A-Za-z][A-Za-z0-9_]{0,100}$/.test(error.message)?error.message:'registered_activity_capability_failed';
    process.stdout.write(JSON.stringify({result:{status:'failed',reason}}));process.exitCode=1;
  }
}
