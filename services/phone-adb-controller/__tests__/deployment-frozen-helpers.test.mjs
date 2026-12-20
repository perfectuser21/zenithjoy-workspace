import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {copyFileSync,mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {buildWriteSet,parseDeployArrays} from '../deployment-write-set.mjs';
import {digest} from '../runtime-definition.mjs';

const home=fileURLToPath(new URL('../',import.meta.url));
const names=['wf-agent-handoff.py','wf-agent-lib.py'];
const read=path=>names.includes(path.split('/').at(-1))?readFileSync(join(home,'commander',path.split('/').at(-1))):Buffer.from('fixture');
const args={protocol:'phone-package-transaction-v2',groups:parseDeployArrays(readFileSync(join(home,'deploy.sh'),'utf8')),
 sha:'1'.repeat(40),mode:()=>0o644,homes:{mmv:'/tmp/a','xian-m4':'/tmp/b'},read};

test('V2 写集能补齐 wf-v2.py 只读加载，旧 RPC 留在冻结态，禁止安装旧工作区',t=>{
 const out=mkdtempSync(join(tmpdir(),'v2-frozen-'));
 t.after(()=>rmSync(out,{recursive:true,force:true}));
 const set=buildWriteSet(args);
 for(const name of ['wf-v2.py','wf-v2-io.py','wf-v2-phone.py','wf-v2-shell.py'])copyFileSync(join(home,'commander',name),join(out,name));
 for(const name of names)if(set.mmv.some(e=>e.path==='bin-harvest/commander/'+name))copyFileSync(join(home,'commander',name),join(out,name));
 const test=spawnSync('python3',['-I','-B','-c',`
import runpy
api=runpy.run_path("wf-v2.py")
try:api['handoff'].rpc('agent.wait',{})
except ValueError as e:assert str(e).startswith('LEGACY_SESSION_FROZEN:')
else:raise AssertionError('old RPC executable')
`],{cwd:out,encoding:'utf8',env:{HOME:out,PATH:process.env.PATH}});
 assert.equal(test.status,0,test.stderr);
 for(const [host,root] of [['mmv','bin-harvest'],['mmv','.local/share/zenithjoy/leadgen-scripts'],['xian-m4','bin-harvest']]){
  for(const name of names)assert.equal(set[host].find(e=>e.path===root+'/commander/'+name)?.after.sha256,digest(read(name)));
  for(const name of ['AGENTS.md','wf-launch.sh','runtime-manifest.json'])assert(!set[host].some(e=>e.path===root+'/commander/'+name));
 }
});
test('相同文件名不能替换为历史网关助手',()=>{
 for(const name of names)assert.throws(()=>buildWriteSet({...args,read:path=>path.endsWith('/'+name)?Buffer.from('old rpc'):read(path)}),/HELPER/);
});
