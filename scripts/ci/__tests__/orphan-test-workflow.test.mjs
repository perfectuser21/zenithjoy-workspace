import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import YAML from 'yaml';
const workflow=YAML.parse(readFileSync(new URL('../../../.github/workflows/ci-l2-consistency.yml',import.meta.url),'utf8'));
const script=workflow.jobs['orphan-test-check'].steps.find(s=>s.name==='Check all test files are registered in test-registry.yaml').run;
function run(files, registered){
 const root=mkdtempSync(join(tmpdir(),'orphan-check-'));
 try{
  symlinkSync(fileURLToPath(new URL('../../',import.meta.url)),join(root,'scripts'),'dir');
  for(const file of new Set([...files,...registered])){mkdirSync(join(root,file,'..'),{recursive:true});writeFileSync(join(root,file),'');}
  writeFileSync(join(root,'test-registry.yaml'),YAML.stringify({tests:registered.map((path,i)=>({id:`fixture-${i}`,path,type:'unit',ci:'L3',status:'active',product:'fixture'}))}));
  return spawnSync('bash',['-e','-o','pipefail','-c',script],{cwd:root,encoding:'utf8'});
 }finally{rmSync(root,{recursive:true,force:true});}
}
test('dependency source cache is excluded, registered workspace tests still pass',()=>{
 const result=run(['.skills-source/sprints/source.test.ts','apps/real.test.ts'],['apps/real.test.ts']);
 assert.equal(result.status,0,result.stdout+result.stderr);
});
test('a genuine unregistered workspace test remains blocked',()=>{
 const result=run(['apps/orphan.test.ts'],['apps/registered.test.ts']);
 assert.equal(result.status,1);assert.match(result.stdout+result.stderr,/apps\/orphan.test.ts/);
});
test('registry paths must match exactly and a large registry does not trigger pipefail',()=>{
 const registered=['apps/real.test.ts',...Array.from({length:10000},(_,i)=>`apps/unused-${i}.test.ts`)];
 const result=run(['apps/real.test.ts'],registered);
 assert.equal(result.status,0,result.stdout+result.stderr);
 const mismatch=run(['apps/real.test.ts'],['prefix/apps/real.test.ts']);
 assert.equal(mismatch.status,1,mismatch.stdout+mismatch.stderr);
});

test('Linux orphan E2E prepares PostgreSQL before API and stops on native DB failures',()=>{
 const orphan=YAML.parse(readFileSync(new URL('../../../.github/workflows/e2e-orphan-consolidation.yml',import.meta.url),'utf8'));
 const job=orphan.jobs['playwright-orphan-consolidation'];
 const dbIndex=job.steps.findIndex(s=>s.name==='Prepare disposable database');
 const apiIndex=job.steps.findIndex(s=>s.name==='Start apps/api with real Postgres');
 assert.ok(dbIndex>=0 && dbIndex<apiIndex,'独立数据库步骤必须先于 API');
 const db=job.steps[dbIndex];
 assert.equal(job['runs-on'],'ubuntu-24.04');
 const pg=job.services.postgres;
 assert.equal(pg.image,'postgres:16');
 assert.deepEqual(pg.ports,['5432:5432']);
 assert.match(pg.options,/--health-cmd pg_isready/);
 assert.equal(pg.env.POSTGRES_USER,job.env.DATABASE_USER);
 assert.equal(pg.env.POSTGRES_PASSWORD,job.env.DATABASE_PASSWORD);
 assert.equal(pg.env.POSTGRES_DB,job.env.DATABASE_NAME);
 assert.equal(job.env.DATABASE_URL,`postgresql://${pg.env.POSTGRES_USER}:${pg.env.POSTGRES_PASSWORD}@localhost:5432/${pg.env.POSTGRES_DB}`);
 assert.equal(db['continue-on-error'],undefined);
 assert.match(db.run,/psql "\$DATABASE_URL" -v ON_ERROR_STOP=1/);
 const api=job.steps[apiIndex];
 assert.equal(api['continue-on-error'],undefined);
 assert.equal(job.defaults.run.shell,'bash');
 assert.doesNotMatch(api.run,/choco|PG_HOME|PGPASSWORD|createdb|powershell/i);
 assert.match(api.run,/npm run migrate --workspace apps\/api/);
 assert.match(api.run,/npm run build --workspace apps\/api/);
 assert.match(api.run,/npm run dev --workspace apps\/api &/);
 assert.match(api.run,/for [i_] in \$\(seq 1 60\)/);
 assert.match(api.run,/curl -fs http:\/\/localhost:3000\/health\s*$/);
});
