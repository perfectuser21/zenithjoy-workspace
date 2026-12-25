import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const repo = new URL('../../../', import.meta.url);
const playwright = createRequire(import.meta.url).resolve('@playwright/test/cli');
const lead = '07032333-line02-lead-human-handoff';
const script = sprint => readFileSync(new URL(`sprints/${sprint}/e2e-verify.ps1`, repo), 'utf8');

for (const [sprint, app, spec] of [
  ['07032332-line02-account-role-unify', 'dashboard', 'line02-account-role-unify.spec.ts'],
  [lead, 'dashboard', 'leads-unified-table.spec.ts'],
  ['07281207-staff-line-health-dashboard', 'staff-hub', 'line-health.spec.ts'],
]) {
  test(`Windows evaluator discovers ${spec}`, () => {
    const filter = script(sprint).match(/npx\.cmd playwright test (\S+)/)?.[1];
    assert.ok(filter, 'expected a Playwright test filter');
    const result = spawnSync(process.execPath, [playwright, 'test', filter, '--list', '--reporter=json'], {
      cwd: new URL(`apps/${app}/`, repo),
      encoding: 'utf8',
    });
    const report = JSON.parse(result.stdout);
    assert.equal(result.status, 0, result.stderr + JSON.stringify(report.errors));
    assert.deepEqual(report.suites.map(suite => suite.file), [spec]);
  });
}

test('Windows lead evaluator waits for a successful API build before npm start', () => {
  const source = script(lead);
  const start = source.indexOf('npm.cmd start');
  assert.ok(start > 0);
  const preparation = source.slice(0, start);
  const install = preparation.indexOf('npm.cmd ci');
  assert.ok(install > 0);
  const build = preparation.indexOf('npm.cmd run build --workspace=apps/api', install);
  assert.ok(build > install, 'missing API build after install');
  const command = preparation.slice(install).replace(/`\r?\n\s*/g, ' ');
  const process = command.match(/(\$\w+) = Start-Process .*npm\.cmd run build --workspace=apps\/api.*-Wait -PassThru/);
  assert.ok(process, 'wait for the API build process');
  assert.ok(command.slice(process.index).includes(`if (${process[1]}.ExitCode -ne 0) { throw`));
});
