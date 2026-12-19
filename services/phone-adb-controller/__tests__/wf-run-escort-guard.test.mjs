import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const file=name=>fileURLToPath(new URL('../'+name,import.meta.url));
for(const name of ['wf-run.sh','wf-run-lib.sh','commander/wf-launch.sh']) {
 test(name+' 正常、复核、失败和退出路径都不调用陪跑定时任务',()=>{
  const text=readFileSync(file(name),'utf8');
  assert.doesNotMatch(text,/cron\s+(?:list|add|rm)|escort_(?:watch|launch|add|dismiss|owned|alive)|ESCORT_ID|cmdr-escort[.]txt/);
 });
}
test('没有陪跑进程仍须终止租约心跳并清场、释放、结账，异常继续升级',()=>{
 const s=readFileSync(file('wf-run.sh'),'utf8');
 assert.match(s,/trap 'lease_heartbeat_stop; run_finalize' EXIT INT TERM/);
 assert.match(s,/账本收工自检未通过/);
 assert.match(s,/device_cleanup_in_lock/);
 assert.match(s,/release_run_lock/);
 assert.match(s,/escalation[.]log/);
});
for(const legacy of [[],['--commander','foreign-id'],['--commander','stale-id','--allow-missing']]) {
 test('保留位置参数及来源，不沿用旧任务标识 '+JSON.stringify(legacy),()=>{
  const r=spawnSync('zsh',['-c',`
    source "$1" || exit 91
    shift; wf_parse_args "$@"
    print -r -- "$WF_ARG_CAP|$P|$SERIAL|$BIZ|$N|$PUSH|$WF_TAG|$WF_SOURCES|\${WF_COMMANDER:-}"
  `,'test',file('wf-run-lib.sh'),'fixture','p1',...legacy,'SER1','业务','4','1','--tag','t1','--sources','input'],
  {encoding:'utf8',env:{PATH:process.env.PATH},timeout:4000});
  assert.equal(r.status,0,r.stderr);
  assert.equal(r.stdout.trim(),'fixture|p1|SER1|业务|4|1|t1|input|');
 });
}
