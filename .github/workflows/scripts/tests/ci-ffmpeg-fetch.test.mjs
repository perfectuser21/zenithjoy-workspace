// 与现役准备程序使用同一套隔离 APT 和工具故障夹具。
import '../__tests__/phone-workflow-ci-official-apt.test.mjs';
import '../__tests__/smoke-ci-os-preparation.test.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

test('全量 Smoke 仍执行所有可在 CI 运行的脚本', () => {
  const workflow = readFileSync(new URL('../../ci-smoke-glob-runner.yml', import.meta.url), 'utf8');
  assert.match(workflow, /Discover \+ run all CI-capable smoke scripts/);
});

test('实际编码并从文件读回 16×16 视频流', t => {
  const dir = mkdtempSync(join(tmpdir(), 'ci-ffmpeg-real-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const file = join(dir, 'video.mkv');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=16x16:r=1',
    '-frames:v', '1', '-c:v', 'ffv1', file], {timeout: 5000});
  const probe = JSON.parse(execFileSync('ffprobe',
    ['-v', 'error', '-show_streams', '-of', 'json', file], {encoding: 'utf8', timeout: 5000}));
  assert.equal(probe.streams[0].codec_type, 'video');
  assert.equal(probe.streams[0].width, 16);
  assert.equal(probe.streams[0].height, 16);
});
