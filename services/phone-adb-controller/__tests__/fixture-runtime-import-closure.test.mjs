import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,realpathSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import {transportFixture} from './candidate-transport-fixture.mjs';
function importEntry(path,home){return spawnSync(process.execPath,['--input-type=module','-e',`await import(${JSON.stringify(pathToFileURL(path).href)});`],{env:{HOME:home,PATH:process.env.PATH},encoding:'utf8',timeout:10000});}
test('candidate transport fixture retains actual collector static import closure before any SSH',t=>{
 const f=transportFixture(t),result=importEntry(join(f.source,'services/phone-adb-controller/deployment-manifest.mjs'),f.home);assert.equal(result.status,0,result.stderr);assert.equal(f.calls().length,0);
});
