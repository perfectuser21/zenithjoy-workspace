import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, existsSync, chmodSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(new URL('../commander/', import.meta.url));
const read = path => existsSync(path) ? readFileSync(path, 'utf8') : '';

function fixture(contractsValue = {contracts:{}}) {
  const root = mkdtempSync(join(tmpdir(), 'retired-wf-launch-'));
  const home = join(root, 'home'), bin = join(root, 'bin'), runtime = join(root, 'runtime');
  for (const dir of [home, bin, runtime]) mkdirSync(dir);
  for (const file of ['wf-launch.sh', 'wf-v2-io.py', 'wf-agent-lib.py']) copyFileSync(join(source, file), join(runtime, file));
  const contracts = join(root, 'contracts.json');
  writeFileSync(contracts, JSON.stringify(contractsValue));
  const ssh = `#!/bin/sh\nprintf 'ssh\\n' >> "$HOME/external-actions.log"\ncase "$*" in *'nohup /bin/zsh'*) echo PID=4242;; esac\nexit 0\n`;
  const openclaw = `#!/bin/sh\nprintf 'openclaw %s %s\\n' "$1" "$2" >> "$HOME/external-actions.log"\nprintf '{"id":"d76fe21a-eb6e-4aac-a84a-c219c7e2e606"}\\n'\n`;
  const curl = `#!/bin/sh\nprintf 'curl\\n' >> "$HOME/external-actions.log"\nexit 0\n`;
  const pgrep = `#!/bin/sh\nprintf 'pgrep\\n' >> "$HOME/external-actions.log"\nexit 1\n`;
  for (const [name, text] of Object.entries({ssh, openclaw, curl, pgrep})) {
    const path = join(bin, name); writeFileSync(path, text); chmodSync(path, 0o755);
  }
  const env = {HOME:home, PATH:`${bin}:/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin`,
    OPENCLAW:join(bin, 'openclaw'), WF_CONTRACTS_JSON:contracts,
    WF_BRAIN_URL:'http://brain.invalid:5221', WF_START_WAIT:'0', WF_ESCORT_RETRY_SLEEP:'0'};
  return {home, runtime, env};
}

const retired = ['keyword_acquisition', 'benchmark_link_acquisition',
  'douyin_video_discovery', 'douyin_video_processing', 'douyin_comment_scoring', 'douyin_lead_outreach'];
for (const capability of retired) {
  test(`同名 ${capability} 固定为 codex_agent 时保留原生演练分支`, () => {
    const f = fixture({contracts:{[capability]:{execution_profile:'codex_agent'}}});
    const runner = join(f.runtime, 'fake-native-runner');
    writeFileSync(runner, '#!/bin/sh\nexit 0\n'); chmodSync(runner, 0o755);
    const args = [join(f.runtime, 'wf-launch.sh'), capability, 'xian-m4', 'legacy', 'SERIAL1', 'fixture',
      '--run-id', 'fixture-run', '--task-id', '11111111-1111-4111-8111-111111111111',
      '--parent-session', 'agent:work-commander:fixture', '--dry-run'];
    const result = spawnSync('/bin/bash', args, {env:{...f.env, WF_AGENT_RUNNER:runner}, encoding:'utf8', timeout:10000});
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /profile=codex_agent/);
    assert.doesNotMatch(read(join(f.home, 'external-actions.log')), /openclaw|curl/);
  });
  test(`同名 ${capability} 固定为 codex_agent 时可实际启动隔离原生外壳`, () => {
    const f = fixture({contracts:{[capability]:{execution_profile:'codex_agent'}}});
    const runner = join(f.runtime, 'fake-native-runner');
    writeFileSync(runner, '#!/bin/sh\nprintf "WF_RUN_STARTED\\n"\nprintf "native-started\\n" > "$HOME/native-started"\n');
    chmodSync(runner, 0o755);
    const args = [join(f.runtime, 'wf-launch.sh'), capability, 'xian-m4', 'legacy', 'SERIAL1', 'fixture',
      '--run-id', 'fixture-run', '--task-id', '11111111-1111-4111-8111-111111111111',
      '--parent-session', 'agent:work-commander:fixture'];
    const result = spawnSync('/bin/bash', args, {env:{...f.env, WF_AGENT_RUNNER:runner, WF_START_WAIT:'1'}, encoding:'utf8', timeout:10000});
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /profile=codex_agent/);
    assert.equal(read(join(f.home, 'native-started')), 'native-started\n');
    assert.doesNotMatch(read(join(f.home, 'external-actions.log')), /openclaw|curl/);
  });
}

for (const capability of retired) {
  for (const host of ['xian-m1', 'xian-m4']) {
    for (const [label, extra] of [
      ['普通启动', []],
      ['演练', ['--dry-run']],
      ['来源与允许缺项', ['--sources', 'fixture-a,fixture-b', '--allow-missing']],
    ]) {
      test(`已退役 ${capability} ${host} ${label} 在任何外部动作前拒绝`, () => {
        const f = fixture();
        const result = spawnSync('/bin/bash', [join(f.runtime, 'wf-launch.sh'), capability, host, 'legacy', 'SERIAL1', 'fixture', ...extra],
          {env:f.env, encoding:'utf8', timeout:10000});
        const actions = read(join(f.home, 'external-actions.log'));
        assert.notEqual(result.status, null, result.error?.message || '启动器超时');
        assert.notEqual(result.status, 0, `旧入口仍接受请求：${result.stdout}模拟外部动作：${actions}`);
        assert.match(result.stderr, /退役|retired/i);
        assert.equal(actions, '', '退役门禁必须在 SSH、旧定时任务与 Brain 写入之前');
        assert.equal(existsSync(join(f.home, 'wf-sources')), false, '不得生成输入文件');
        assert.doesNotMatch(result.stdout, /WF_LAUNCHED/);
      });
    }
  }
}

for (const capability of retired) {
  for (const scenario of [
    {name:'合同文件缺失', prepare(f) { f.env.WF_CONTRACTS_JSON = join(f.home, 'missing-contracts.json'); }},
    {name:'合同 JSON 损坏', prepare(f) { writeFileSync(f.env.WF_CONTRACTS_JSON, '{"contracts":'); }},
    {name:'合同根结构无效', prepare(f) { writeFileSync(f.env.WF_CONTRACTS_JSON, JSON.stringify([])); }},
    {name:'合同条目结构无效', prepare(f) { writeFileSync(f.env.WF_CONTRACTS_JSON, JSON.stringify({contracts:{[capability]:null}})); }},
    {name:'合同执行类型无效', prepare(f) { writeFileSync(f.env.WF_CONTRACTS_JSON, JSON.stringify({contracts:{[capability]:{execution_profile:'unknown'}}})); }},
  ]) {
    test(`已退役 ${capability} 的${scenario.name}时不得回退旧入口`, () => {
      const f = fixture();
      scenario.prepare(f);
      const args = [join(f.runtime, 'wf-launch.sh'), capability, 'xian-m4', 'legacy', 'SERIAL1', 'fixture',
        '--sources', 'fixture-a,fixture-b', '--allow-missing'];
      const result = spawnSync('/bin/bash', args, {env:f.env, encoding:'utf8', timeout:10000});
      assert.notEqual(result.status, null, result.error?.message || '启动器超时');
      assert.notEqual(result.status, 0, `损坏合同回退到旧入口：${result.stdout}`);
      assert.match(result.stderr, /退役|retired/i);
      assert.equal(read(join(f.home, 'external-actions.log')), '', '合同不可用时不得执行 SSH、OpenClaw 或 Brain 外部动作');
      assert.equal(existsSync(join(f.home, 'wf-sources')), false, '合同不可用时不得写入来源文件');
      assert.doesNotMatch(result.stdout, /WF_LAUNCHED/);
    });
  }
}
