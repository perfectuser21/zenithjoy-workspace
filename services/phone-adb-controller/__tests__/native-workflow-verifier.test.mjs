import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync,writeFileSync,realpathSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {verifyWorkflowDelivery} from '../registered-activity/workflow-verifier.mjs';

test('同一单必须逐项有独立结束回执，交付字段必须与核验输出相等',async t=>{
  const root=mkdtempSync(path.join(realpathSync(os.tmpdir()),'workflow-verifier-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const cwd=path.join(root,'bundle'),dir=path.join(cwd,'workflow-resources','checks');
  mkdirSync(dir,{mode:0o700,recursive:true});
  const activities=[{key:'inventory'},{key:'cleanup'}];
  const run={task_id:'task',run_id:'run',definition_sha256:'a'.repeat(64),contract:{activities}};
  const result={task_id:'task',run_id:'run',status:'completed',deliveries:[{activity_key:'inventory',outputs:{Items:[17]}}]};
  const verify=()=>verifyWorkflowDelivery({profile:{cwd},run,runDir:root,result});
  const save=(key,outputs)=>writeFileSync(path.join(dir,key+'.json'),JSON.stringify({task_id:'task',run_id:'run',
    definition_sha256:run.definition_sha256,activity_key:key,outputs,verdict:'pass'}),{mode:0o600});
  save('inventory',{Items:[17]});
  assert.equal((await verify()).verified,false);
  save('cleanup',{returned:true});
  assert.equal((await verify()).verified,true);
  result.deliveries[0].outputs.Items=[18];
  assert.equal((await verify()).verified,false);
});

test('同一项核验后再次操作须重新核验，旧回执保留',async t=>{
  const {createActivityChecks}=await import('../registered-activity/workflow-activity-check.mjs');
  const root=mkdtempSync(path.join(realpathSync(os.tmpdir()),'activity-check-'));
  t.after(()=>rmSync(root,{force:true,recursive:true}));
  const run={task_id:'task',run_id:'run',definition_sha256:'a'.repeat(64),contract:{activities:[{key:'collect'}]}};
  const profile={skill_runtime:{control_dir:'control'}};
  const verdicts=['pass','pass','fail'];
  const checks=createActivityChecks({profile,run,directory:root,verify:async()=>{},loadChecker:async()=>({
    checkActivity:async()=>({verdict:verdicts.shift(),evidence:['checked']})
  })});
  const activity={activity_key:'collect'}, proposal={...activity,outputs:{count:1},handoff:{}};
  await checks.check('start',activity);
  await checks.check('end',proposal);
  checks.invalidate('collect');
  assert.equal((await checks.check('end',proposal)).verdict,'fail');
  const {readdirSync}=await import('node:fs');
  const archived=readdirSync(path.join(root,'checks'));
  assert.equal(archived.length,1);
  assert.ok(archived[0].startsWith('collect.json.invalidated-'));
});
