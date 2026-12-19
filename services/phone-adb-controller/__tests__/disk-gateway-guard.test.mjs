import test from 'node:test';
import assert from 'node:assert/strict';
import {chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';

const guard = readFileSync(new URL('../disk-gateway-guard.sh', import.meta.url), 'utf8');

for (const [rootUse, dataUse, expected] of [[84,84,[]], [85,86,['rootdisk','datadisk']], [95,50,['rootdisk']], [40,85,['datadisk']]]) {
  test(`磁盘水位 ${rootUse}/${dataUse} 只发磁盘告警，不接触旧网关`, t => {
    const dir = mkdtempSync(join(tmpdir(), 'disk-monitor-'));
    t.after(() => rmSync(dir, {recursive:true, force:true}));
    mkdirSync(join(dir,'data'));
    const script = guard.replaceAll('/root/.credentials/', './absent/').replaceAll('/var/log/', './')
      .replaceAll('/tmp/dgg-', './dgg-').replaceAll('/mnt/openclaw_data', './data');
    const stubs = {
      date: 'case "$1" in +%s) echo 1700000000;; *) echo 2026-12-19;; esac',
      df: 'echo "$*" >> disks; case "$1" in /) echo "$ROOT_USE%";; ./data) echo "$DATA_USE%";; esac',
      docker: 'echo "$*" >> docker-calls; echo exited',
      curl: 'echo "$*" >> notifications',
      sleep: ':',
    };
    for (const [name, body] of Object.entries(stubs)) {
      const file = join(dir,name);
      writeFileSync(file, '#!/bin/sh\n'+body+'\n');
      chmodSync(file,0o700);
    }
    const run = () => spawnSync('/bin/bash', ['-c',script], {cwd:dir,encoding:'utf8',timeout:5000,
      env:{PATH:dir+':/usr/bin:/bin',ROOT_USE:String(rootUse),DATA_USE:String(dataUse),BARK_TOKEN:'fixture'}});
    const first = run(), second = run();
    for (const result of [first, second]) {
      assert.equal(result.status,0,result.stderr);
      assert.equal(result.stderr,'');
    }
    assert.equal(existsSync(join(dir,'docker-calls')),false);
    const read = file => existsSync(join(dir,file)) ? readFileSync(join(dir,file),'utf8') : '';
    assert.match(read('disks'),/^\/ --output=pcent/m);
    assert.match(read('disks'),/^\.\/data --output=pcent/m);
    const alerts = [...read('disk-gateway-guard.log').matchAll(/ALERT\[(.*?)\]/g)].map(m=>m[1]);
    assert.deepEqual(alerts,expected);
    assert.equal(read('notifications').trim().split('\n').filter(Boolean).length,expected.length);
  });
}
