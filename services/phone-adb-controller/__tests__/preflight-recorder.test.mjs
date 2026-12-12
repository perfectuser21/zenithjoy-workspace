import test from 'node:test';import assert from 'node:assert/strict';import {spawnSync} from 'node:child_process';import {mkdtempSync,rmSync,readFileSync,readdirSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';
const ledger=new URL('../ledger.mjs',import.meta.url).href;
function directory(t){const d=mkdtempSync(join(tmpdir(),'preflight-recorder-'));t.after(()=>rmSync(d,{recursive:true,force:true}));return d;}
test('parent ledger export preserves the real stage item and legacy CLI updates that same ledger',t=>{
 const dir=directory(t),code=`const m=await import(${JSON.stringify(ledger)});m.setLedgerStage({runDir:${JSON.stringify(dir)},stage:'preflight',status:'completed',n:'1',word:''});`;
 const p=spawnSync(process.execPath,['--input-type=module','-e',code],{encoding:'utf8'});assert.equal(p.status,0,p.stderr);assert.equal(p.stdout,'');
 const doc=JSON.parse(readFileSync(join(dir,'ledger.json')));assert.equal(doc.stages.preflight.status,'completed');assert.equal(doc.stages.preflight.items[0].n,1);assert.equal(doc.stages.preflight.items[0].word,'');
 const legacy=spawnSync(process.execPath,[new URL(ledger).pathname,'set','--run-dir',dir,'--stage','preflight','--status','failed','--n','1','--word',''],{encoding:'utf8'});assert.equal(legacy.status,0,legacy.stderr);
 const updated=JSON.parse(readFileSync(join(dir,'ledger.json')));assert.equal(updated.stages.preflight.status,'failed');assert.equal(updated.stages.preflight.items.length,1);
});
