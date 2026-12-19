import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,cpSync,appendFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve,relative,sep} from 'node:path';
import {createHash} from 'node:crypto';
const source=resolve('services/phone-adb-controller/commander');
const sorted=v=>Array.isArray(v)?v.map(sorted):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,sorted(v[k])])):v;
const hash=v=>createHash('sha256').update(JSON.stringify(sorted(v))).digest('hex');
export function copyCommanderFixture(source,dir){
 cpSync(source,dir,{recursive:true,filter:path=>{
  const parts=relative(source,path).split(sep);
  return !(parts.length===3&&parts[0]==='skills'&&parts[2].startsWith('.skill-'));
 }});
}
export function fixture({candidate=false}={}){
 const home=mkdtempSync(join(tmpdir(),'commander-v2-')); const dir=candidate?join(home,'.local/share/zenithjoy/phone-candidates','a'.repeat(40),'runtime/commander'):join(home,'commander');copyCommanderFixture(source,dir);
 // 仅隔离样本导入回放边界，真实运行入口不认测试环境变量。
 appendFileSync(join(dir,'wf-agent-handoff.py'),`
if os.environ.get('HANDOFF_REPLAY'):
    import runpy
    rpc = runpy.run_path(${JSON.stringify(resolve('services/phone-adb-controller/__tests__/fixtures/handoff-replay.py'))})['replay_rpc']
`);
 const definition={release_id:'release-test',snapshot_sha256:'a'.repeat(64)};
 const env={...process.env,HOME:home,WF_BRAIN_URL:'http://127.0.0.1:1',WF_V2_NO_WORKER:'1'};
 const envelope={protocol:'commander-v2',task_id:'1234abcd-0000-4000-8000-000000000001',run_id:'wfd-test',workflow_key:'report.generic',attempt:1,owner_epoch:1,deadline_at:new Date(Date.now()+600000).toISOString(),cleanup_deadline_at:new Date(Date.now()+660000).toISOString(),input:{text:'中文\n$(touch /tmp/commander-must-not-execute) `id`',empty:[]},definition,contract:{execution_profile:'codex_agent',resources:{},activities:[{key:'report',by:'agent'}]},recovery:{max_attempts:1}};envelope.input_sha256=hash(envelope.input);
 if(candidate)envelope.execution_location={runtime_root:dir};
 const file=join(home,'envelope.json');writeFileSync(file,JSON.stringify(envelope));
 function call(cmd,args=[],input){return spawnSync('bash',[join(dir,cmd),...args],{env,encoding:'utf8',input:input&&JSON.stringify(input)});}
 return {home,dir,definition,env,envelope,file,call};
}
export function start(f){
 const r=spawnSync('python3',[join(f.dir,'wf-v2-io.py'),'manifest',f.dir,JSON.stringify({'release-test':{snapshot_sha256:f.definition.snapshot_sha256,workflow_key:'report.generic'}})],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);
 const launch=f.call('wf-launch.sh',['--envelope',f.file,'--parent-session','agent:work-commander:test']);assert.equal(launch.status,0,launch.stdout+launch.stderr);
 return join(f.home,'wf-agent-runs',f.envelope.run_id);
}
