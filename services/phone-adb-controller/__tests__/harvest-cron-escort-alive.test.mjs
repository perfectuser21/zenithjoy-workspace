import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const root=fileURLToPath(new URL('../',import.meta.url));
for (const [name, flag] of [['harvest-cron.sh','HARVEST_CRON_LIB'],['wf-run.sh','WF_RUN_LIB']]) {
 test(name+' 只读加载不得暴露陪跑入口，保留通话忙闲和账号检查',t=>{
  const home=mkdtempSync(join(tmpdir(),'wf-no-escort-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const script=`
    source "$1" || exit 91
    for fn in escort_alive escort_owned escort_add escort_dismiss escort_watch_tick escort_watch_start escort_watch_stop escort_current_id; do
      if typeset -f "$fn" >/dev/null; then print "$fn"; exit 92; fi
    done
    device_call_busy 1 && device_call_busy 2 && ! device_call_busy 0 || exit 93
    printf 'p1\tdy001\n' > "$HOME/accounts"
    account_registered p1 dy001 "$HOME/accounts" && ! account_registered p1 wrong "$HOME/accounts"
  `;
  const r=spawnSync('zsh',['-c',script,'test',join(root,name)],{encoding:'utf8',env:{PATH:process.env.PATH,HOME:home,[flag]:'1'},timeout:4000});
  assert.equal(r.status,0,r.stdout+r.stderr);
 });
}
