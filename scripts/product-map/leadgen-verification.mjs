import {isDeepStrictEqual} from 'node:util';

// definition.mjs 计算自身校验值时还会读取 activity.mjs。
export const verificationFiles=Object.freeze([
 'workflow-verification/scripts/local.mjs','workflow-verification/scripts/originals.mjs',
 'activity-authoring/scripts/definition.mjs','activity-authoring/scripts/activity.mjs',
]);

const roles=['order','delivery','readback','review'];
const nonempty=value=>typeof value==='string'&&value.trim().length>0;

// 业务活动由调用方对照合同校验。核验实例只引用其有序前缀，不占业务槽位。
export function validateLeadgenVerification(manifest){
  if(!Object.hasOwn(manifest,'verification'))return [];
  const requireValid=(ok,field)=>{
    if(!ok)throw new Error('WORKFLOW_VERIFICATION_INVALID: '+manifest.workflow_key+' '+field);
  };
  const verification=manifest.verification;
  const instances=verification?.instances;
  requireValid(Array.isArray(instances)&&instances.length>=1&&instances.length<=2&&
    isDeepStrictEqual(verification,{key:'verification',skill:'workflow-verification',
      entry:'workflow-verification/scripts/local.mjs#runActivity',instances}),'verification');
  const keys=manifest.activities.map(a=>a.activity_ref.split('.').at(-1));
  requireValid(keys.length&&new Set(keys).size===keys.length,'activities');
  for(const [index,instance] of instances.entries()){
    const final=index===instances.length-1;
    const key=final?'verify_final':'verify_stage';
    const end=keys.indexOf(instance?.after);
    requireValid(end>=0&&(final?end===keys.length-1:end<keys.length-1),key+'.after');
    const {criteria,evidence}=instance;
    requireValid(nonempty(criteria)&&nonempty(evidence)&&isDeepStrictEqual(instance,{
      key,activity_key:'verification',after:keys[end],scope:keys.slice(0,end+1),criteria,evidence,
      input_mapping:Object.fromEntries(roles.map(role=>[role,'$input.'+key+'_'+role]))
    }),key);
  }
  return instances;
}
