import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { parse } from 'yaml';

const workflow = parse(readFileSync(new URL('../../.github/workflows/session-health-check.yml', import.meta.url), 'utf8'));
const steps = workflow.jobs['check-sessions'].steps;
const check = steps.find(step => step.name === 'Run health check');
const upload = steps.find(step => step.uses?.startsWith('actions/upload-artifact@'));

test('早退不上传旧报告，失败报告按运行和重试隔离', t => {
  const root = mkdtempSync(join(tmpdir(), 'report-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, 'repo');
  mkdirSync(join(repo, 'scripts/sessions'), { recursive: true });
  const local = join(repo, 'session-health-report.json');
  writeFileSync(local, 'old');
  const source = readFileSync(new URL('./check-health.js', import.meta.url), 'utf8');
  const write = source.split('\n').find(line => line.includes('fs.writeFileSync(') && line.includes('session-health-report.json'));
  assert.ok(write);
  writeFileSync(join(repo, 'scripts/sessions/check-health.js'), `
    const fs = require('node:fs');
    if (process.env.EARLY) process.exit(1);
    const results = [];
    ${write}
    process.exitCode = 1;
  `);

  function run(id, attempt, early) {
    const render = value => value?.replaceAll('${{ runner.temp }}', root)
      .replaceAll('${{ github.run_id }}', id).replaceAll('${{ github.run_attempt }}', attempt);
    const result = spawnSync(process.execPath, ['scripts/sessions/check-health.js'], {
      cwd: repo,
      env: id ? { SESSION_HEALTH_REPORT_PATH: render(check.env.SESSION_HEALTH_REPORT_PATH), EARLY: early } : {},
    });
    assert.equal(result.stderr.toString(), '');
    assert.equal(result.status, 1);
    if (id) return resolve(repo, render(upload.with.path));
  }

  assert.equal(check.run.trim(), 'node scripts/sessions/check-health.js');
  assert.ok(!check['continue-on-error']);
  assert.ok(!upload['continue-on-error']);
  assert.equal(upload.if, 'always()');
  assert.equal(existsSync(run('21', '1', 'yes')), false, '早退时上传路径仍命中旧报告');
  assert.equal(upload.with['if-no-files-found'], 'error');
  const report = run('22', '1');
  assert.equal(report, join(root, 'session-health-22-1.json'));
  assert.equal(readFileSync(report, 'utf8'), '[]');
  assert.equal(existsSync(run('22', '2', 'yes')), false);
  assert.equal(existsSync(run('23', '1', 'yes')), false);
  assert.equal(readFileSync(local, 'utf8'), 'old');
  run();
  assert.equal(readFileSync(local, 'utf8'), '[]');
});
