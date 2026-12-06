import fs from 'node:fs';
import {fetchBrainAuthorityGet} from '../brain-authority-get.mjs';
import {privateFile} from './binding.mjs';

const id='[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}';
const authorityRoute=new RegExp('^(?:/tasks/'+id+'|/runs/'+id+'/definition)$','i');

function need(value,reason){
  if (!value) throw Error('BUSINESS_'+reason);
}
// 调用方构造固定路径。二次限定方法、服务及 UUID 路径，绝不接收 Task 里的 URL。
export async function readBrainAuthority(binding,route) {
  need(authorityRoute.test(route),'AUTHORITY_ROUTE');
  const context=binding.resource.context;
  const raw=fs.readFileSync(privateFile(context.credentials.brain),'utf8').split(/\r?\n/)
    .find(line=>/^(CECELIA_INTERNAL_TOKEN|BRAIN_INTERNAL_TOKEN)=/.test(line));
  need(raw,'HANDOFF_CREDENTIAL');
  const token=raw.slice(raw.indexOf('=')+1).replace(/^(['"])(.*)\1$/,'$2');
  const remaining=(binding.cleanup_deadline_ms??binding.deadline_ms)-Date.now();
  need(remaining>0,'HANDOFF_DEADLINE');
  const response=await fetchBrainAuthorityGet('http://127.0.0.1:5221/api/brain'+route,{
    headers:{'X-Internal-Token':token,Authorization:'Bearer '+token},timeoutMs:Math.min(remaining,15000)});
  need(response.ok,'HANDOFF_TASK_READ');
  return response.json();
}
