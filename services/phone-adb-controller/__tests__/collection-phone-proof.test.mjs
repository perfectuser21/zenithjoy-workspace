import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,symlinkSync,existsSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {saveCollectionFailure} from './helpers/collection-recovery-fixture.mjs';

test('失败工件保留XML和回执，拒runtime/凭据路径及任何host软链',async t=>{
 const {tmpdir}=await import('node:os'),d=mkdtempSync(join(tmpdir(),'collection-artifact-safety-')),runtime=join(d,'runtime');mkdirSync(runtime);writeFileSync(join(runtime,'not-uploaded'),'source');mkdirSync(join(d,'.credentials'));writeFileSync(join(d,'.credentials','fake.env'),'fixture-only');writeFileSync(join(d,'.env'),'fixture-only');writeFileSync(join(d,'raw.xml'),'<hierarchy/>');symlinkSync(process.execPath,join(d,'host-node'));
 const destination=saveCollectionFailure({d,runtime,dbCalls:[],stored:new Map(),executionRecords:[]},{error:'fixture'});t.after(()=>{rmSync(d,{recursive:true,force:true});rmSync(destination,{recursive:true,force:true});});
 for(const path of ['runtime','.credentials','.env','host-node'])assert.equal(existsSync(join(destination,'fixture',path)),false,path);assert.equal(readFileSync(join(destination,'fixture/raw.xml'),'utf8'),'<hierarchy/>');assert.equal(existsSync(join(destination,'diagnostic.json')),true);
});
