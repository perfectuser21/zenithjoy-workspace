// Only the resource host writes this directory after the independent Checker has accepted a proposal.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';

export async function verifyWorkflowDelivery({profile,run,runDir,result}) {
  const rejected={verified:false};
  if(profile.cwd!==path.join(runDir,'bundle') || result?.status!=='completed' ||
    result.task_id!==run.task_id || result.run_id!==run.run_id)return rejected;
  const activities=run.contract.activities, deliveries=new Map();
  for(const delivery of result.deliveries??[]){
    if(deliveries.has(delivery.activity_key))return rejected;
    deliveries.set(delivery.activity_key,delivery.outputs);
  }
  const directory=path.join(profile.cwd,'workflow-resources','checks'), evidence=[];
  try {
    if(fs.realpathSync(directory)!==directory || fs.statSync(directory).mode&0o077)return rejected;
    for(const {key} of activities){
      if(!/^[a-zA-Z0-9_-]{1,100}$/.test(key))return rejected;
      const file=path.join(directory,key+'.json');
      const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
      let bytes;
      try {
        const stat=fs.fstatSync(fd);
        if(!stat.isFile() || stat.uid!==process.getuid() || stat.mode&0o077 || stat.nlink!==1 || stat.size>4*1024**2)return rejected;
        bytes=fs.readFileSync(fd);
      } finally {fs.closeSync(fd);}
      const record=JSON.parse(bytes);
      if(record.task_id!==run.task_id || record.run_id!==run.run_id || record.definition_sha256!==run.definition_sha256 ||
        record.activity_key!==key || record.verdict!=='pass')return rejected;
      if(deliveries.has(key) && !isDeepStrictEqual(record.outputs,deliveries.get(key)))return rejected;
      deliveries.delete(key);
      evidence.push({ref:'activity-check:'+key+':sha256:'+createHash('sha256').update(bytes).digest('hex')});
    }
  } catch {return rejected;}
  return evidence.length && !deliveries.size ? {verified:true,evidence} : rejected;
}
